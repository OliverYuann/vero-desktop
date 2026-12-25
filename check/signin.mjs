// Signs a made-up person in inside a real installed Vero app on Windows (WebView2), on the
// public site. Every call to the account database is answered here, so no account is touched.
// node signin.mjs <exe> <label> [list]   "list" also adds the firm to the site's page list, as the fix does.
import puppeteer from "puppeteer-core"; import { spawn, execSync } from "node:child_process"; import fs from "node:fs";
const [exe, label, fix] = process.argv.slice(2); const say = (...a) => console.log(`[${label}]`, ...a); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url"), id = "00000000-0000-4000-8000-0000000000d1", org = "00000000-0000-4000-8000-0000000000f1";
const user = { id, aud: "authenticated", role: "authenticated", email: "someone@example.com", user_metadata: { full_name: "Some One" }, app_metadata: {} };
const token = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: id, role: "authenticated", exp: 4102444800, aud: "authenticated" })}.sig`;
const answer = (u, one) => u.includes("/auth/v1/token") ? { access_token: token, token_type: "bearer", expires_in: 3600, expires_at: 4102444800, refresh_token: "r", user } : u.includes("/auth/v1/user") ? user : u.includes("/organization_members") ? [{ org_id: org }] : u.includes("/profiles") ? (one ? { account_type: "professional", onboarding_completed_at: "2026-01-01T00:00:00Z" } : [{}]) : u.includes("has_firm_access") ? true : one ? {} : [];
const port = 9300 + Math.floor(Math.random() * 90);
const app = spawn(exe, [], { env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`, WEBVIEW2_USER_DATA_FOLDER: `${process.env.TEMP}\\wv-${port}` }, stdio: ["ignore", "pipe", "pipe"] });
let out = ""; app.stderr.on("data", (d) => (out += d)); app.stdout.on("data", (d) => (out += d));
let browser, why; for (let i = 0; i < 40 && !browser; i++) { await wait(750); browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${port}`, defaultViewport: null }).catch((e) => ((why = e), null)); }
if (!browser) { say("no debugging port:", why?.message, "|", await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.text()).catch((e) => e.message)); console.log(out); try { execSync(`taskkill /PID ${app.pid} /T /F`); } catch {} process.exit(1); }
let page; for (let i = 0; i < 40 && !page; i++) { page = (await browser.pages()).find((p) => /verostocks/.test(p.url())); await wait(500); }
if (!page) { say("the app never opened the site"); console.log(out); process.exit(1); }
say("version", await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("desktop_info", {}).then((d) => d.version + " " + d.platform)), "|", await page.evaluate(() => navigator.userAgent.slice(-22)));
let patched = 0; const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
await page.setRequestInterception(true);
page.on("request", async (q) => { const u = q.url(), h = q.headers(); try {
  if (/supabase\.co\//.test(u)) return await (q.method() === "OPTIONS" ? q.respond({ status: 204, headers: cors }) : q.respond({ status: 200, contentType: "application/json", headers: cors, body: JSON.stringify(answer(u, /object\+json/.test(h.accept || ""))) }));
  if (/_vercel\/|google|doubleclick|facebook/.test(u) || (/verostocks\.com\//.test(u) && (q.method() !== "GET" || h.authorization))) return await q.abort();
  if (fix && /\/assets\/.*\.js/.test(u)) { const body = await (await fetch(u)).text(); const re = /(["'`])\/disclaimer\1,(?=(["'`])\/account\2)/; if (re.test(body)) patched++; return await q.respond({ status: 200, contentType: "text/javascript", headers: cors, body: body.replace(re, (m) => `${m}"/firm",`) }); }
  await q.continue(); } catch {} });
await page.goto("https://www.verostocks.com/auth?mode=signin", { waitUntil: "load", timeout: 60000 }); await wait(2500);
if (fix) say("site list changed in", patched, "file(s)");
const urls = []; page.on("framenavigated", (f) => f === page.mainFrame() && urls.push(new URL(f.url()).pathname));
await page.type("input[type=email]", "someone@example.com"); await page.type("#si-password", "not-a-real-password");
for (let n = 1; n <= 3; n++) {
  const form = () => page.evaluate(() => document.querySelector("form button[type=submit]")?.innerText ?? null); if (!(await form())) break; urls.length = 0;
  await page.click("form button[type=submit]"); await wait(4000); const left = await form();
  say(`press ${n}:`, urls.join(" > ") || "(no move)", "| now", new URL(page.url()).pathname, "| sign-in form", left ? `still there, button "${left}"` : "gone");
}
fs.mkdirSync("shots", { recursive: true }); await page.screenshot({ path: `shots/${label}.png` }).catch((e) => say("no picture", e.message.slice(0, 80)));
say("page:", (await page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 140))));
browser.disconnect(); try { execSync(`taskkill /PID ${app.pid} /T /F`, { stdio: "ignore" }); } catch {} process.exit(0);
