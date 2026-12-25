// Signs a made-up person in inside a real installed Vero app, on the public site as anyone gets it.
// The app opens this small server, which passes the site's pages through and adds a script that
// answers every call to the account database itself. No account is touched and nothing is sent.
// node live.mjs <port> <label> [list]   "list" adds the firm to the site's page list, as the fix does.
import http from "node:http";
const [port, label, fix] = process.argv.slice(2), SITE = process.env.SITE || "https://www.verostocks.com", UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const say = (...a) => console.log(`[${label}]`, ...a); let patched = 0, seen = false;
const inPage = () => {
  const report = (k, v) => real("/__r", { method: "POST", body: JSON.stringify({ k, v }) }).catch(() => {}); const real = window.fetch.bind(window);
  if (!("__TAURI_INTERNALS__" in window)) return report("default browser was asked to open", location.pathname);
  const id = "00000000-0000-4000-8000-0000000000d1", org = "00000000-0000-4000-8000-0000000000f1", b = (o) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  const user = { id, aud: "authenticated", role: "authenticated", email: "someone@example.com", user_metadata: { full_name: "Some One" }, app_metadata: {} };
  const done = { id, account_type: "professional", onboarding_completed_at: "2026-01-01T00:00:00Z" }, token = [b({ alg: "HS256", typ: "JWT" }), b({ sub: id, role: "authenticated", exp: 4102444800, aud: "authenticated" }), "sig"].join(".");
  const answer = (u, one) => u.includes("/auth/v1/token") ? { access_token: token, token_type: "bearer", expires_in: 3600, expires_at: 4102444800, refresh_token: "r", user } : u.includes("/auth/v1/user") ? user : u.includes("/organization_members") ? [{ org_id: org }] : u.includes("/profiles") ? (one ? done : [done]) : u.includes("has_firm_access") ? true : one ? {} : [];
  window.fetch = (i, o) => { const q = new Request(i, o), u = q.url; if (/supabase\.co\/|:54322\//.test(u)) return Promise.resolve(new Response(JSON.stringify(answer(u, /object\+json/.test(q.headers.get("accept") || ""))), { status: 200, headers: { "content-type": "application/json" } })); if (!u.startsWith("http") || /\.localhost\b/.test(u)) return real(i, o); return q.method === "GET" && !q.headers.get("authorization") ? real(i, o) : Promise.resolve(new Response("{}", { status: 503 })); };
  window.WebSocket = class extends EventTarget { constructor() { super(); this.readyState = 3; } send() {} close() {} };
  localStorage.setItem("vero-consent", JSON.stringify({ v: 1, analytics: false, advertising: false, at: Date.now() }));
  if (!sessionStorage.n) { sessionStorage.n = 0; const T = window.__TAURI_INTERNALS__; T.invoke("desktop_info", {}).then((d) => report("app", `${d.version} on ${d.platform} | ${navigator.userAgent.slice(-60)}`), (e) => report("app", String(e))); }
  let last = ""; setInterval(() => { if (location.pathname !== last) report("page", (last = location.pathname)); }, 15);
  const form = () => [...document.querySelectorAll("form button[type=submit]")].find((x) => x.offsetParent);
  const type = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); };
  const press = () => { const e = document.querySelector("input[type=email]"), p = document.querySelector("#si-password"); if (!form() || !e || !p) return false; type(e, "someone@example.com"); type(p, "not-a-real-password"); report("pressed Sign in", ++sessionStorage.n); setTimeout(() => form()?.click(), 150); return true; };
  const look = () => { const f = form(); report("now", `${location.pathname} | sign-in form ${f ? `still there, button "${f.innerText}"${f.disabled ? " (off)" : ""}` : "gone"} | ${document.body.innerText.replace(/\s+/g, " ").slice(0, 110)}`); if (f && sessionStorage.n < 3) press(), setTimeout(look, 5000); else setTimeout(() => report("done", ""), 200); };
  addEventListener("load", () => { if (+sessionStorage.n) return setTimeout(look, 4000); let t = 0; const go = setInterval(() => { if (t++ > 60) { clearInterval(go); look(); } else if (t > 6 && press()) { clearInterval(go); setTimeout(look, 6000); } }, 400); });
};
http.createServer(async (q, r) => {
  if (q.url === "/__r") { let b = ""; q.on("data", (c) => (b += c)); return q.on("end", () => { r.end(); const m = JSON.parse(b); seen = true; if (m.k === "done") { say("site list changed in", patched, "file(s)"); return setTimeout(() => process.exit(0), 300); } say(m.k + ":", m.v); }); }
  if (q.method === "HEAD") return r.end(); if (q.method !== "GET" || q.headers.authorization) return r.writeHead(503).end();
  try {
    const a = await fetch(SITE + q.url, { headers: { "user-agent": UA, accept: q.headers.accept || "*/*" }, redirect: "follow" }), type = a.headers.get("content-type") || ""; let body = Buffer.from(await a.arrayBuffer());
    if (/text\/html/.test(type)) { if (!a.ok) say("the site answered", a.status, q.url); body = body.toString().replace(/<head[^>]*>/, (m) => `${m}<script>(${inPage})()</script>`); }
    if (fix && /javascript/.test(type)) { const s = body.toString(), t = s.replace(/(["'`])\/disclaimer\1,(?=(["'`])\/account\2)/, (m) => `${m}"/firm",`); if (t !== s) { patched++; body = t; } }
    r.writeHead(a.status, { "content-type": type, "cache-control": "no-store" }).end(body);
  } catch (e) { say("could not read", q.url, e.message); r.writeHead(502).end(); }
}).listen(port, "127.0.0.1", () => say("ready"));
setTimeout(() => { say(seen ? "stopped: no end after 100 s" : "the app never opened the page"); process.exit(1); }, 100000);
