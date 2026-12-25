// Signs a made-up person in inside a real installed Vero app on Windows (WebView2), on the
// public site. Every call to the account database is answered here, so no account is touched.
// node signin.mjs <exe> <label> [list]   "list" also adds the firm to the site's page list, as the fix does.
import { chromium } from "playwright-core"; import { spawn, execSync } from "node:child_process"; import fs from "node:fs";
const [exe, label, fix] = process.argv.slice(2); const say = (...a) => console.log(`[${label}]`, ...a); const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url"), id = "00000000-0000-4000-8000-0000000000d1", org = "00000000-0000-4000-8000-0000000000f1";
const user = { id, aud: "authenticated", role: "authenticated", email: "someone@example.com", user_metadata: { full_name: "Some One" }, app_metadata: {} };
const token = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: id, role: "authenticated", exp: 4102444800, aud: "authenticated" })}.sig`;
const answer = (u, one) => u.includes("/auth/v1/token") ? { access_token: token, token_type: "bearer", expires_in: 3600, expires_at: 4102444800, refresh_token: "r", user } : u.includes("/auth/v1/user") ? user : u.includes("/organization_members") ? [{ org_id: org }] : u.includes("/profiles") ? (one ? { account_type: "professional", onboarding_completed_at: "2026-01-01T00:00:00Z" } : [{}]) : u.includes("has_firm_access") ? true : one ? {} : [];
const port = 9300 + Math.floor(Math.random() * 90);
const app = spawn(exe, [], { env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`, WEBVIEW2_USER_DATA_FOLDER: `${process.env.TEMP}\\wv-${port}` }, stdio: ["ignore", "pipe", "pipe"] });
let out = ""; app.stderr.on("data", (d) => (out += d)); app.stdout.on("data", (d) => (out += d));
let browser; for (let i = 0; i < 40 && !browser; i++) { await wait(750); browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null); }
if (!browser) { say("no debugging port"); console.log(out); process.exit(1); }
const ctx = browser.contexts()[0]; let page; for (let i = 0; i < 40 && !page; i++) { page = ctx.pages().find((p) => /verostocks/.test(p.url())); await wait(500); }
if (!page) { say("the app never opened the site", ctx.pages().map((p) => p.url()).join()); console.log(out); process.exit(1); }
say("version", await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("desktop_info", {}).then((d) => d.version + " " + d.platform)), "|", await page.evaluate(() => navigator.userAgent.slice(-22)));
let patched = 0;
await ctx.route(/supabase\.co\//, (r) => { const q = r.request(); if (q.method() === "OPTIONS") return r.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" } }); return r.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(answer(q.url(), /object\+json/.test(q.headers().accept || ""))) }); });
await ctx.route(/verostocks\.com\//, (r) => (r.request().method() !== "GET" || r.request().headers().authorization ? r.abort() : r.continue()));
await ctx.route(/_vercel\/|google|doubleclick|facebook/, (r) => r.abort());
if (fix) await ctx.route(/\/assets\/.*\.js/, async (r) => { const res = await r.fetch(); const body = await res.text(); const re = /(["'`])\/disclaimer\1,(?=(["'`])\/account\2)/; if (!re.test(body)) return r.fulfill({ response: res, body }); patched++; return r.fulfill({ response: res, body: body.replace(re, (m) => `${m}"/firm",`) }); });
await page.goto("https://www.verostocks.com/auth?mode=signin", { waitUntil: "load" }); await wait(2500);
if (fix) say("site list changed in", patched, "file(s)");
const urls = []; page.on("framenavigated", (f) => f === page.mainFrame() && urls.push(new URL(f.url()).pathname));
await page.fill("input[type=email]", "someone@example.com"); await page.fill("#si-password", "not-a-real-password");
for (let n = 1; n <= 3; n++) {
  const b = page.locator("form button[type=submit]"); if (!(await b.count())) break; urls.length = 0;
  await b.click(); await wait(4000);
  say(`press ${n}:`, urls.join(" > ") || "(no move)", "| now", new URL(page.url()).pathname, "| sign-in form", (await b.count()) ? `still there, button "${await b.innerText()}"` : "gone");
}
fs.mkdirSync("shots", { recursive: true }); await page.screenshot({ path: `shots/${label}.png` }).catch((e) => say("no picture", e.message.slice(0, 80)));
say("page:", (await page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 140))));
await browser.close().catch(() => {}); try { execSync(`taskkill /PID ${app.pid} /T /F`, { stdio: "ignore" }); } catch {} process.exit(0);
