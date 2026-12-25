// A page that tests, from inside the installed app, which moves its window allows.
// node probe.mjs <port> : prints one line per finding, then "done" or "stuck at <step>".
import http from "node:http"; import { exec } from "node:child_process";
const PORT = Number(process.argv[2] || 8123), say = (s) => console.log(s);
let step = 0, app = false, timer, seen = {};
// Each step: what the page does, and the address that arrives if the window allows it.
const STEPS = [
  { name: "full load of /dashboard", js: "location.assign('/dashboard?s=0')", want: "/dashboard" },
  { name: "move inside the page to /firm", js: "history.pushState({}, '', '/firm/today'); report('inside', location.pathname)", inside: true },
  { name: "full load of /firm", js: "location.assign('/firm?s=2')", want: "/firm" },
  { name: "full load of /workspace/join", js: "location.assign('/workspace/join?token=abc')", want: "/workspace/join" },
  { name: "reload while on /firm/today", js: "history.pushState({}, '', '/firm/today?s=4'); location.reload()", want: "/firm/today" },
  ...(process.env.KEYCMD ? [{ name: "the refresh key (F5) on /firm/today", js: "history.pushState({}, '', '/firm/today?s=key'); report('key', 'F5')", want: "/firm/today" }] : []),
  { name: "link that opens /firm/ask in a new window", js: "window.open('/firm/ask?s=5', '_blank', 'noopener')", want: "/firm/ask" },
  { name: "round by /auth to /firm", js: "location.replace('/auth?redirect=%2Ffirm')", want: "/auth" },
  { name: "app page marked for the browser", js: "location.assign('/firm/connectors?in=browser')", want: "/firm/connectors", refuse: true },
  { name: "website page /pricing", js: "location.assign('/pricing')", want: "/pricing", refuse: true },
];
const page = () => `<!doctype html><meta charset=utf-8><title>Vero check</title><body>step ${step}<script>
const app = "__TAURI_INTERNALS__" in window;
const report = (k, v) => fetch("/__r", { method: "POST", body: JSON.stringify({ k, v: String(v), app }) });
(async () => {
  await report("page", location.pathname + location.search);
  if (!app) return;
  if (!sessionStorage.nav) { sessionStorage.nav = 1; report("Navigation API", "navigation" in window); report("shell rules", window.__VERO_DESKTOP_NAV__ ?? "none (1.1.x)"); report("engine", navigator.userAgent); }
  if (window.navigation) navigation.addEventListener("navigate", (e) => e.destination.sameDocument || report("navigate event", e.navigationType + " cancelable=" + e.cancelable));
  const go = async () => { const r = await (await fetch("/__next")).text(); if (r) setTimeout(() => { try { eval(r); } catch (e) { report("error", e); } }, 250); };
  window.go = go; go();
})();
</script>`;
const next = () => { clearTimeout(timer); if (step >= STEPS.length) { say("done"); setTimeout(() => process.exit(0), 300); return ""; } const s = STEPS[step]; timer = setTimeout(() => { say(`${s.refuse ? "ok      " : "REFUSED "} ${s.name}`); step++; waiting?.(); }, 6000); return s.js; };
let waiting = null; const advance = (ok) => { const s = STEPS[step]; say(`${s.refuse ? "OPENED IN APP" : "ok      "} ${s.name}`); step++; };
http.createServer((q, r) => {
  const u = new URL(q.url, "http://x");
  if (u.pathname === "/__r") { let b = ""; q.on("data", (c) => (b += c)); return q.on("end", () => { r.end(); const m = JSON.parse(b); if (!m.app) return say(`  (default browser) ${m.k} ${m.v}`); app = true; if (m.k !== "page") say(`  [app] ${m.k}: ${m.v}`); const s = STEPS[step]; if (!s) return; if (m.k === "key") exec(process.env.KEYCMD, (e) => e && say("  key press failed: " + e.message.slice(0, 200))); if (m.k === "inside") return advance(); if (m.k === "page" && !s.inside && m.v.split("?")[0] === s.want && seen.asked === step) advance(); }); }
  if (u.pathname === "/__next") { const js = next(); seen.asked = step; r.end(js + (js ? `; setTimeout(go, ${STEPS[step].inside ? 600 : 7000})` : "")); return; }
  if (q.method === "HEAD") return r.end();
  r.setHeader("content-type", "text/html"); r.end(page());
}).listen(PORT, "127.0.0.1", () => say("probe on " + PORT));
setTimeout(() => { say(app ? `stuck at ${STEPS[step]?.name}` : "the app never loaded the page"); process.exit(1); }, Number(process.env.LIMIT || 110) * 1000);
