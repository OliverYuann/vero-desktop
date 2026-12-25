// OS keychain storage for the Supabase session (`desktop_secure_*`).
//
// macOS Keychain, Windows Credential Manager, Linux Secret Service (GNOME
// Keyring / KWallet), via the `keyring` crate. The web app's Supabase client
// uses this as its `storage` adapter inside the shell, so the refresh token
// never sits in the webview's localStorage.
//
// CHUNKING. Windows Credential Manager caps a credential blob at 2,560 bytes
// (CRED_MAX_CREDENTIAL_BLOB_SIZE), and a Supabase session JSON — access JWT +
// refresh token + user object — is routinely larger. So every value is stored
// as a small header entry plus N chunk entries:
//
//     <key>        "vero-chunks:v1:<n>"
//     <key>#0..n   ≤ 1,000 chars each (≤ 2,000 bytes as UTF-16)
//
// Same layout on every platform so behaviour does not diverge. Values are
// capped at 16 KB before chunking (`validate::SECURE_VALUE_MAX`), so n ≤ 17.

use keyring::{Entry, Error};

const SERVICE: &str = "com.verostocks.desktop";
const HEADER_PREFIX: &str = "vero-chunks:v1:";
/// v2 header: `vero-chunks:v2:<n>:<fnv1a-64 of the whole value, hex>`.
/// B-143: the header is written last, but a crash between chunk writes left
/// the OLD header over a mix of new and old chunks, and `get` returned that
/// splice as one string. The checksum ties the header to one chunk set; a
/// mismatch reads as absent, so the user signs in again cleanly.
const HEADER_PREFIX_V2: &str = "vero-chunks:v2:";
const CHUNK_CHARS: usize = 1000;
const MAX_CHUNKS: usize = 64;

/// The few keychain operations `get` / `set` / `remove` need, so the chunking
/// and torn-write rules can be tested without an OS keychain.
trait Kv {
    fn read(&self, user: &str) -> Result<Option<String>, String>;
    fn write(&mut self, user: &str, value: &str) -> Result<(), String>;
    fn delete(&mut self, user: &str) -> Result<(), String>;
}

/// The OS keychain via the `keyring` crate.
struct Keychain;

impl Kv for Keychain {
    fn read(&self, user: &str) -> Result<Option<String>, String> {
        match entry(user)?.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(Error::NoEntry) => Ok(None),
            Err(e) => Err(map_err(e)),
        }
    }
    fn write(&mut self, user: &str, value: &str) -> Result<(), String> {
        entry(user)?.set_password(value).map_err(map_err)
    }
    fn delete(&mut self, user: &str) -> Result<(), String> {
        match entry(user)?.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(e) => Err(map_err(e)),
        }
    }
}

fn entry(user: &str) -> Result<Entry, String> {
    Entry::new(SERVICE, user).map_err(map_err)
}

fn map_err(e: Error) -> String {
    match e {
        Error::NoStorageAccess(_) | Error::PlatformFailure(_) => {
            format!("keychain unavailable: {e}")
        }
        other => format!("keychain error: {other}"),
    }
}

fn chunk_user(key: &str, i: usize) -> String {
    format!("{key}#{i}")
}

/// FNV-1a, 64-bit. Not a security check (the keychain is the trust
/// boundary); it only has to tell one chunk set from a spliced one.
fn fnv1a64(s: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.as_bytes() {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    h
}

/// Chunk count and, for a v2 header, the checksum of the whole value.
struct Header {
    n: usize,
    sum: Option<u64>,
}

fn parse_header(h: &str) -> Option<Header> {
    if let Some(rest) = h.strip_prefix(HEADER_PREFIX_V2) {
        let (n, sum) = rest.split_once(':')?;
        let n: usize = n.parse().ok().filter(|n| *n <= MAX_CHUNKS)?;
        let sum = u64::from_str_radix(sum, 16).ok()?;
        return Some(Header { n, sum: Some(sum) });
    }
    // v1 (no checksum): still read, rewritten as v2 on the next `set`.
    let n: usize = h
        .strip_prefix(HEADER_PREFIX)?
        .parse()
        .ok()
        .filter(|n| *n <= MAX_CHUNKS)?;
    Some(Header { n, sum: None })
}

fn header(kv: &impl Kv, key: &str) -> Result<Option<Header>, String> {
    Ok(kv.read(key)?.as_deref().and_then(parse_header))
}

fn get_in(kv: &impl Kv, key: &str) -> Result<Option<String>, String> {
    let Some(h) = header(kv, key)? else {
        return Ok(None);
    };
    let mut out = String::new();
    for i in 0..h.n {
        match kv.read(&chunk_user(key, i))? {
            Some(part) => out.push_str(&part),
            // A torn write (crash between chunks): treat as absent so the
            // client re-authenticates instead of parsing half a session.
            None => return Ok(None),
        }
    }
    // B-143: old header over a mix of old and new chunks (same or fewer
    // chunks than before) — the same: absent, never a spliced session.
    if h.sum.is_some_and(|sum| sum != fnv1a64(&out)) {
        return Ok(None);
    }
    Ok(Some(out))
}

fn set_in(kv: &mut impl Kv, key: &str, value: &str) -> Result<(), String> {
    let old = header(kv, key)?.map(|h| h.n).unwrap_or(0);
    let chars: Vec<char> = value.chars().collect();
    let chunks: Vec<String> = if chars.is_empty() {
        vec![String::new()]
    } else {
        chars
            .chunks(CHUNK_CHARS)
            .map(|c| c.iter().collect())
            .collect()
    };
    for (i, part) in chunks.iter().enumerate() {
        kv.write(&chunk_user(key, i), part)?;
    }
    // Header last: until it lands, the old header's checksum rejects the mix.
    kv.write(
        key,
        &format!("{HEADER_PREFIX_V2}{}:{:016x}", chunks.len(), fnv1a64(value)),
    )?;
    for i in chunks.len()..old {
        kv.delete(&chunk_user(key, i))?;
    }
    Ok(())
}

fn remove_in(kv: &mut impl Kv, key: &str) -> Result<(), String> {
    let n = header(kv, key)?.map(|h| h.n).unwrap_or(0);
    kv.delete(key)?;
    for i in 0..n {
        kv.delete(&chunk_user(key, i))?;
    }
    Ok(())
}

pub fn get(key: &str) -> Result<Option<String>, String> {
    get_in(&Keychain, key)
}

pub fn set(key: &str, value: &str) -> Result<(), String> {
    set_in(&mut Keychain, key, value)
}

pub fn remove(key: &str) -> Result<(), String> {
    remove_in(&mut Keychain, key)
}

/// Is a keychain backend actually reachable? Reads a key that never exists:
/// `NoEntry` means the backend answered. Never prompts on macOS (a missing
/// item needs no authorisation). Linux without a Secret Service daemon — a
/// bare window manager, a container — reports unavailable here, and the web
/// side then keeps its default storage rather than losing the session.
pub fn probe() -> bool {
    match Entry::new(SERVICE, "vero-probe").and_then(|e| e.get_password()) {
        Ok(_) | Err(Error::NoEntry) => true,
        Err(e) => {
            eprintln!("[vero] keychain unavailable, securestore off: {e}");
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    /// In-memory keychain that can be told to fail after N more writes,
    /// to stand in for a crash mid-`set`.
    #[derive(Default)]
    struct Mem {
        map: HashMap<String, String>,
        writes_left: Option<usize>,
    }

    impl Kv for Mem {
        fn read(&self, user: &str) -> Result<Option<String>, String> {
            Ok(self.map.get(user).cloned())
        }
        fn write(&mut self, user: &str, value: &str) -> Result<(), String> {
            if let Some(n) = self.writes_left.as_mut() {
                if *n == 0 {
                    return Err("crash".into());
                }
                *n -= 1;
            }
            self.map.insert(user.into(), value.into());
            Ok(())
        }
        fn delete(&mut self, user: &str) -> Result<(), String> {
            self.map.remove(user);
            Ok(())
        }
    }

    fn value(c: char, len: usize) -> String {
        std::iter::repeat(c).take(len).collect()
    }

    #[test]
    fn round_trips_across_chunks_and_shrinks_cleanly() {
        let mut kv = Mem::default();
        let big = value('a', 3500);
        set_in(&mut kv, "s", &big).unwrap();
        assert_eq!(get_in(&kv, "s").unwrap().as_deref(), Some(big.as_str()));
        set_in(&mut kv, "s", "short").unwrap();
        assert_eq!(get_in(&kv, "s").unwrap().as_deref(), Some("short"));
        assert!(!kv.map.contains_key("s#1"), "surplus chunks are deleted");
        set_in(&mut kv, "s", "").unwrap();
        assert_eq!(get_in(&kv, "s").unwrap().as_deref(), Some(""));
        remove_in(&mut kv, "s").unwrap();
        assert!(kv.map.is_empty());
        assert_eq!(get_in(&kv, "s").unwrap(), None);
    }

    #[test]
    fn a_crash_mid_write_reads_as_absent_never_a_splice() {
        // Same chunk count: old header over chunk 0 new + chunks 1..3 old.
        let mut kv = Mem::default();
        set_in(&mut kv, "s", &value('a', 3500)).unwrap();
        kv.writes_left = Some(1);
        assert!(set_in(&mut kv, "s", &value('b', 3500)).is_err());
        assert_eq!(get_in(&kv, "s").unwrap(), None);

        // Fewer chunks than before: two new chunks written, header not.
        let mut kv = Mem::default();
        set_in(&mut kv, "s", &value('a', 3500)).unwrap();
        kv.writes_left = Some(2);
        assert!(set_in(&mut kv, "s", &value('b', 1500)).is_err());
        assert_eq!(get_in(&kv, "s").unwrap(), None);
    }

    #[test]
    fn a_crash_after_the_header_keeps_the_new_value() {
        let mut kv = Mem::default();
        set_in(&mut kv, "s", &value('a', 3500)).unwrap();
        let new = value('b', 1500);
        // Both chunks and the header land; only the surplus deletes are lost.
        kv.writes_left = Some(3);
        set_in(&mut kv, "s", &new).unwrap();
        kv.map.insert("s#3".into(), value('a', 500)); // a surplus left behind
        assert_eq!(get_in(&kv, "s").unwrap().as_deref(), Some(new.as_str()));
    }

    #[test]
    fn v1_headers_still_read_and_are_rewritten_as_v2() {
        let mut kv = Mem::default();
        kv.map.insert("s".into(), "vero-chunks:v1:2".into());
        kv.map.insert("s#0".into(), "ab".into());
        kv.map.insert("s#1".into(), "cd".into());
        assert_eq!(get_in(&kv, "s").unwrap().as_deref(), Some("abcd"));
        set_in(&mut kv, "s", "abcd").unwrap();
        assert!(kv.map["s"].starts_with(HEADER_PREFIX_V2));
        assert_eq!(get_in(&kv, "s").unwrap().as_deref(), Some("abcd"));
    }

    #[test]
    fn malformed_headers_read_as_absent() {
        for h in [
            "",
            "vero-chunks:v2:2",
            "vero-chunks:v2:x:00",
            "vero-chunks:v2:99:00",
            "junk",
        ] {
            let mut kv = Mem::default();
            kv.map.insert("s".into(), h.into());
            assert_eq!(get_in(&kv, "s").unwrap(), None, "{h:?}");
        }
    }
}
