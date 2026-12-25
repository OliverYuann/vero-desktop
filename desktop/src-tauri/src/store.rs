// Small on-disk stores: the offline snapshot cache and the desktop settings.
//
// Plain JSON files, written atomically (temp file + rename) so a crash or a
// power cut mid-write leaves the previous version, never half a file. No
// SQLite: five documents and one settings object do not need a database.
//
//   <app data dir>/cache/<kind>.json   { json, as_of, saved_at }
//   <app config dir>/settings.json     Settings
//
// The cache holds what the signed-in user last saw (watchlist, alerts, …) so
// the boot page and the tray can render it instantly and offline. It is the
// user's own data on the user's own disk, unencrypted, same as a browser's
// IndexedDB would be; `desktop_cache_clear` wipes it (the web side calls that
// on sign-out).

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::validate::CacheKind;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CacheEntry {
    /// The JSON document exactly as the web app supplied it (a string).
    pub json: String,
    /// The web app's own "data as of" label (ISO timestamp).
    pub as_of: String,
    /// When this shell wrote it, ISO-8601 UTC.
    pub saved_at: String,
}

/// B-144: the temp file's bytes are flushed to disk (`sync_all`) BEFORE the
/// rename, and on Unix the directory entry after it. Without the first, a
/// power cut could leave the renamed file empty (the rename reached the disk,
/// the data had not), and settings silently reset to the defaults.
fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("tmp");
    {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    std::fs::rename(&tmp, path)?;
    // Persist the rename itself. Best effort: Windows cannot open a directory
    // this way, and NTFS's rename (MoveFileEx) is already journaled.
    #[cfg(unix)]
    if let Some(dir) = path.parent() {
        if let Ok(d) = std::fs::File::open(dir) {
            let _ = d.sync_all();
        }
    }
    Ok(())
}

pub fn cache_path(data_dir: &Path, kind: CacheKind) -> PathBuf {
    data_dir
        .join("cache")
        .join(format!("{}.json", kind.file_stem()))
}

pub fn cache_put(
    data_dir: &Path,
    kind: CacheKind,
    json: String,
    as_of: String,
) -> Result<(), String> {
    let entry = CacheEntry {
        json,
        as_of,
        saved_at: now_iso(),
    };
    let bytes = serde_json::to_vec(&entry).map_err(|e| e.to_string())?;
    write_atomic(&cache_path(data_dir, kind), &bytes)
        .map_err(|e| format!("cache write failed: {e}"))
}

pub fn cache_get(data_dir: &Path, kind: CacheKind) -> Option<CacheEntry> {
    let bytes = std::fs::read(cache_path(data_dir, kind)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub fn cache_clear(data_dir: &Path) -> Result<(), String> {
    for kind in CacheKind::ALL {
        let p = cache_path(data_dir, kind);
        if p.exists() {
            std::fs::remove_file(&p).map_err(|e| format!("cache clear failed: {e}"))?;
        }
    }
    Ok(())
}

/// Desktop-only preferences. Field names are the IPC contract
/// (`desktop_get_settings` / `desktop_set_settings`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Launch at login (tauri-plugin-autostart). OFF by default.
    pub launch_at_login: bool,
    /// Global shortcut that shows Vero and opens the command palette.
    /// Empty string = none.
    pub global_hotkey: String,
    /// Native notifications from `desktop_notify`.
    pub notifications: bool,
    /// Tray / menu-bar icon. When off, closing the main window quits
    /// (Windows/Linux) — otherwise the app would be running invisibly.
    pub tray: bool,
}

/// The global shortcut a NEW install starts with (B-068, bug sweep 2026-11-22).
///
/// It used to be Alt+Space, which is the window menu on Windows (and on GNOME
/// and many other Linux window managers), so Vero took that menu away from
/// every other app while it ran — and on macOS Option+Space types a
/// non-breaking space. Ctrl+Shift+Space (Cmd+Shift+Space on macOS) is not a
/// system shortcut on Windows, macOS or the common Linux desktops.
///
/// Existing users keep whatever `settings.json` holds: `#[serde(default)]`
/// only fills a MISSING field from here, so a saved hotkey (including a saved
/// Alt+Space) is never rewritten. Takes effect with the next desktop build.
pub const DEFAULT_HOTKEY: &str = "CmdOrCtrl+Shift+Space";

impl Default for Settings {
    fn default() -> Self {
        Self {
            launch_at_login: false,
            global_hotkey: DEFAULT_HOTKEY.into(),
            notifications: true,
            tray: true,
        }
    }
}

pub fn settings_path(config_dir: &Path) -> PathBuf {
    config_dir.join("settings.json")
}

pub fn load_settings(config_dir: &Path) -> Settings {
    let path = settings_path(config_dir);
    let Ok(bytes) = std::fs::read(&path) else {
        return Settings::default(); // first run: no file yet
    };
    match serde_json::from_slice(&bytes) {
        Ok(s) => s,
        Err(e) => {
            // B-144: say so instead of resetting silently.
            eprintln!(
                "[vero] settings file unreadable ({e}); using defaults: {}",
                path.display()
            );
            Settings::default()
        }
    }
}

pub fn save_settings(config_dir: &Path, s: &Settings) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(s).map_err(|e| e.to_string())?;
    write_atomic(&settings_path(config_dir), &bytes)
        .map_err(|e| format!("settings write failed: {e}"))
}

/// Web-app flags the shell honours natively (rework F-006). Reported by the
/// main window's web bridge (`desktop_set_web_flags`) and kept on disk so a
/// cold start BY a `vero://stock/…` link already knows the answer. Its own
/// file, so the settings IPC contract is untouched.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct WebFlags {
    /// `vero://stock/NVDA` opens the company pop-out window (flag `popout_v2`)
    /// instead of the company page in the main window.
    pub popout_v2: bool,
}

pub fn web_flags_path(config_dir: &Path) -> PathBuf {
    config_dir.join("web-flags.json")
}

pub fn load_web_flags(config_dir: &Path) -> WebFlags {
    std::fs::read(web_flags_path(config_dir))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn save_web_flags(config_dir: &Path, f: &WebFlags) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(f).map_err(|e| e.to_string())?;
    write_atomic(&web_flags_path(config_dir), &bytes)
        .map_err(|e| format!("web flags write failed: {e}"))
}

/// ISO-8601 UTC timestamp without pulling in a date crate.
pub fn now_iso() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    iso_from_unix(secs)
}

fn iso_from_unix(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    // Civil-from-days (Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if mo <= 2 { y + 1 } else { y };
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{m:02}:{s:02}Z")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso_dates() {
        assert_eq!(iso_from_unix(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso_from_unix(1_790_000_000), "2026-09-21T14:13:20Z");
        assert_eq!(iso_from_unix(951_782_400), "2000-02-29T00:00:00Z");
    }

    #[test]
    fn cache_round_trip_and_clear() {
        let dir = std::env::temp_dir().join(format!("vero-cache-test-{}", std::process::id()));
        cache_put(
            &dir,
            CacheKind::Watchlist,
            r#"{"items":[]}"#.into(),
            "2026-10-02T15:00:00Z".into(),
        )
        .unwrap();
        let got = cache_get(&dir, CacheKind::Watchlist).unwrap();
        assert_eq!(got.json, r#"{"items":[]}"#);
        assert_eq!(got.as_of, "2026-10-02T15:00:00Z");
        assert!(cache_get(&dir, CacheKind::Alerts).is_none());
        cache_clear(&dir).unwrap();
        assert!(cache_get(&dir, CacheKind::Watchlist).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn atomic_write_replaces_and_leaves_no_temp_file() {
        let dir = std::env::temp_dir().join(format!("vero-atomic-test-{}", std::process::id()));
        let path = dir.join("settings.json");
        write_atomic(&path, b"{\"a\":1}").unwrap();
        write_atomic(&path, b"{\"a\":2}").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"{\"a\":2}");
        assert!(!path.with_extension("tmp").exists());
        // An unreadable settings file falls back to the defaults (B-144 logs it).
        std::fs::write(&path, b"").unwrap();
        assert_eq!(load_settings(&dir).global_hotkey, DEFAULT_HOTKEY);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn web_flags_default_off_and_round_trip() {
        let dir = std::env::temp_dir().join(format!("vero-flags-test-{}", std::process::id()));
        assert!(!load_web_flags(&dir).popout_v2, "a missing file means off");
        save_web_flags(&dir, &WebFlags { popout_v2: true }).unwrap();
        assert!(load_web_flags(&dir).popout_v2);
        let f: WebFlags = serde_json::from_str("{}").unwrap();
        assert!(!f.popout_v2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_default_and_partial_files() {
        let s: Settings = serde_json::from_str(r#"{"tray":false}"#).unwrap();
        assert!(!s.tray);
        assert!(!s.launch_at_login, "launch at login must default OFF");
        assert_eq!(s.global_hotkey, DEFAULT_HOTKEY);
    }

    #[test]
    fn default_hotkey_is_not_a_system_shortcut() {
        // B-068: Alt+Space is the Windows / Linux window menu.
        assert_ne!(Settings::default().global_hotkey, "Alt+Space");
        assert_eq!(Settings::default().global_hotkey, "CmdOrCtrl+Shift+Space");
        // It must parse as a real shortcut, or it would never register.
        let parsed: Result<tauri_plugin_global_shortcut::Shortcut, _> = DEFAULT_HOTKEY.parse();
        assert!(parsed.is_ok(), "default hotkey must parse: {parsed:?}");
    }

    #[test]
    fn saved_hotkey_is_kept_including_the_old_default() {
        // Existing users keep what they have: a saved value is never replaced.
        for saved in ["Alt+Space", "Ctrl+Alt+V", ""] {
            let json = format!(r#"{{"global_hotkey":"{saved}","tray":true}}"#);
            let s: Settings = serde_json::from_str(&json).unwrap();
            assert_eq!(s.global_hotkey, saved);
        }
    }
}
