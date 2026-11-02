/**
 * Browser-side guards of the preview check (#5307), driven with real Chrome
 * against local HTTP servers only. Skipped when Chrome cannot be launched.
 *   node --test .claude/skills/gogocash-preview-check/scripts/
 *
 * "prod-canary.test" stands in for a production host. Our resolver rule maps
 * it to nothing; the test appends a later rule that would map it to 127.0.0.1,
 * so if our rule were missing the request would reach the local "production"
 * server and the test would see it. The first matching rule wins in Chrome.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import {
  MASK_ATTRIBUTE,
  applyState,
  guardContext,
  guardPage,
  launchBrowser,
  tagPersonalData,
} from "./preview-check-browser.mjs";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "preview-check.mjs");
const CANARY = "S3cr3tCanaryAccessPw";
const PROD = "prod-canary.test";

let chromium = null;
let skip = "Chrome is not available";
try {
  ({ chromium } = require("@playwright/test"));
  const probe = await chromium.launch({ channel: "chrome", headless: true });
  await probe.close();
  skip = false;
} catch {
  skip = "Chrome is not available";
}

/** A local server that records every request and answers with handler(req, body). */
async function startServer(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers });
      handler(req, res, body);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  return { port, seen, close: () => server.close() };
}

function html(res, markup) {
  res.writeHead(200, { "content-type": "text/html" });
  res.end(`<!doctype html><html><head><title>t</title></head><body>${markup}</body></html>`);
}

const newStats = () => ({ blockedWrites: [], blockedProduction: [], allowedPosts: [] });

describe("browser guards", { skip }, () => {
  let browser;
  before(async () => {
    browser = await launchBrowser(chromium, {
      extraProductionHosts: [PROD],
      extraResolverRules: [`MAP ${PROD} 127.0.0.1`],
    });
  });
  after(async () => {
    await browser?.close();
  });

  it("sends the Access token only to the admin host, never through a redirect", async () => {
    const other = await startServer((req, res) => html(res, "other"));
    const admin = await startServer((req, res) => {
      if (req.url === "/go") {
        res.writeHead(302, { location: `http://localhost:${other.port}/landing` });
        return res.end();
      }
      return html(res, `<img src="http://localhost:${other.port}/img.png"><script>fetch("http://localhost:${other.port}/xhr").catch(() => {})</script>`);
    });
    const base = { origin: `http://127.0.0.1:${admin.port}`, host: `127.0.0.1:${admin.port}`, kind: "local" };
    const context = await browser.newContext();
    await guardContext(context, {
      base,
      accessHeaders: { "CF-Access-Client-Id": "id-canary-123", "CF-Access-Client-Secret": CANARY },
      stats: newStats(),
      extraProductionHosts: [PROD],
    });
    const page = await context.newPage();
    await page.goto(`${base.origin}/`, { waitUntil: "networkidle" });
    await page.goto(`${base.origin}/go`, { waitUntil: "networkidle" });
    await context.close();
    admin.close();
    other.close();

    assert.ok(admin.seen.some((r) => r.headers["cf-access-client-secret"] === CANARY), "the admin host got no token");
    // The redirect hop is the leak the review found (route.continue headers
    // follow redirects). The <img> and fetch() to the other host are blocked
    // by Chrome's local-network rules for a fulfilled page unless the token
    // logic is wrong and fetches them from Node, which this also catches.
    assert.ok(other.seen.some((r) => r.url === "/landing"), `the redirect hop never arrived: ${other.seen.map((r) => r.url)}`);
    for (const r of other.seen) {
      assert.equal(r.headers["cf-access-client-secret"], undefined, `${r.url} got the secret`);
      assert.equal(r.headers["cf-access-client-id"], undefined, `${r.url} got the id`);
    }
  });

  it("blocks production directly and on a redirect hop", async () => {
    const prod = await startServer((req, res) => html(res, "production"));
    const admin = await startServer((req, res) => {
      if (req.url === "/go-prod") {
        res.writeHead(302, { location: `http://${PROD}:${prod.port}/hop` });
        return res.end();
      }
      return html(res, `<img src="http://${PROD}:${prod.port}/direct.png">`);
    });
    const base = { origin: `http://127.0.0.1:${admin.port}`, host: `127.0.0.1:${admin.port}`, kind: "local" };
    const stats = newStats();
    const context = await browser.newContext();
    await guardContext(context, { base, stats, extraProductionHosts: [PROD] });
    const page = await context.newPage();
    await page.goto(`${base.origin}/`, { waitUntil: "networkidle" });
    await page.goto(`${base.origin}/go-prod`).catch(() => {});
    await page.waitForTimeout(300);
    await context.close();
    admin.close();
    prod.close();

    assert.deepEqual(prod.seen.map((r) => r.url), [], "a production request got through");
    assert.ok(stats.blockedProduction.includes(`GET ${PROD}/direct.png`), stats.blockedProduction.join());
    assert.ok(stats.blockedProduction.includes(`GET ${PROD}/hop (resolver)`), stats.blockedProduction.join());
  });

  it("lets out only GET, HEAD, OPTIONS and the listed read-only POSTs", async () => {
    const admin = await startServer((req, res) => {
      if (req.url === "/") {
        return html(
          res,
          `<script>
            (async () => {
              const calls = [["PUT", "/w-put"], ["patch", "/w-patch"], ["DELETE", "/w-delete"], ["POST", "/w-post"],
                ["POST", "/api/auth/signout"], ["GET", "/api/auth/signout"], ["POST", "/api/backend/admin/session/bff/logout"],
                ["POST", "/api/backend/admin/list-mycashback-users"], ["GET", "/read"]];
              for (const [method, url] of calls) {
                try { await fetch(url, { method, body: method === "GET" ? undefined : "{}" }); } catch {}
              }
              document.title = "done";
            })();
          </script>`,
        );
      }
      res.writeHead(200, { "content-type": "application/json" });
      return res.end("{}");
    });
    const base = { origin: `http://127.0.0.1:${admin.port}`, host: `127.0.0.1:${admin.port}`, kind: "local" };
    const stats = newStats();
    const context = await browser.newContext();
    await guardContext(context, { base, stats, extraProductionHosts: [PROD] });
    const page = await context.newPage();
    await page.goto(`${base.origin}/`);
    await page.waitForFunction(() => document.title === "done");
    await context.close();
    admin.close();

    const reached = admin.seen.map((r) => `${r.method} ${r.url}`).filter((r) => !r.endsWith("/favicon.ico"));
    assert.deepEqual(reached, ["GET /", "POST /api/backend/admin/list-mycashback-users", "GET /read"]);
    assert.equal(stats.blockedWrites.length, 7, stats.blockedWrites.join());
    assert.ok(stats.blockedWrites.includes(`PATCH 127.0.0.1/w-patch`));
    assert.deepEqual(stats.allowedPosts, ["POST 127.0.0.1/api/backend/admin/list-mycashback-users"]);
  });

  it("cancels every dialog", async () => {
    const admin = await startServer((req, res) => {
      if (req.url === "/") {
        return html(res, `<script>addEventListener("load", () => { if (confirm("Delete everything?")) fetch("/confirmed"); else fetch("/cancelled"); });</script>`);
      }
      res.end("{}");
    });
    const base = { origin: `http://127.0.0.1:${admin.port}`, host: `127.0.0.1:${admin.port}`, kind: "local" };
    const context = await browser.newContext();
    await guardContext(context, { base, stats: newStats() });
    const page = await context.newPage();
    guardPage(page);
    await page.goto(`${base.origin}/`);
    await page.waitForResponse((r) => r.url().endsWith("/cancelled") || r.url().endsWith("/confirmed"));
    await context.close();
    admin.close();
    const urls = admin.seen.map((r) => r.url);
    assert.ok(urls.includes("/cancelled"), urls.join());
    assert.ok(!urls.includes("/confirmed"), urls.join());
  });

  it("marks personal data for masking and leaves the rest", async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <table role="table">
        <thead role="rowgroup"><tr role="row"><th role="columnheader">When</th><th role="columnheader">Shop</th><th role="columnheader">Member</th><th role="columnheader">Order</th></tr></thead>
        <tbody role="rowgroup"><tr role="row">
          <td role="cell" id="when">26/10/2026 22:08</td><td role="cell" id="shop">Banana IT TH</td>
          <td role="cell" id="member"><span>alice_smith_1</span><span>u1</span></td><td role="cell" id="order">1,250.00 THB</td>
        </tr></tbody>
      </table>
      <dl><dt>Name</dt><dd id="name">Alice Smith</dd><dt>Ordered</dt><dd id="ordered">26/10/2026</dd><dt>Shop name</dt><dd id="shopname">Banana</dd></dl>
      <p id="email">Contact alice@example.com</p>
      <p id="phone">Call +66 81 234 5678</p>
      <p id="account">Account 1234567890123</p>
      <p id="money">Total 83,120 conversions</p>
      <span><span id="copywrap"><button aria-label="Copy user ID of bob">copy</button></span></span>
    `);
    const count = await page.evaluate(tagPersonalData, MASK_ATTRIBUTE);
    const marked = await page.evaluate((attr) => [...document.querySelectorAll(`[${attr}]`)].map((el) => el.id || el.tagName), MASK_ATTRIBUTE);
    await page.close();
    for (const id of ["member", "name", "email", "phone", "account"]) assert.ok(marked.includes(id), `${id} not masked: ${marked}`);
    for (const id of ["when", "shop", "order", "ordered", "shopname", "money"]) assert.ok(!marked.includes(id), `${id} masked: ${marked}`);
    assert.ok(count >= 6, `count ${count}`);
  });

  it("presses only tabs and links for click:, only View or Open for row:", async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <script>window.__clicks = [];</script>
      <div role="tablist"><button role="tab" onclick="__clicks.push('tab-approved')">Approved</button></div>
      <button onclick="__clicks.push('save')">Save</button>
      <table><thead><tr><th>Shop</th><th></th></tr></thead><tbody>
        <tr><td>A</td><td><button onclick="__clicks.push('delete-1')">Delete</button><button aria-label="View conversion 1" onclick="__clicks.push('view-1')">View</button></td></tr>
        <tr onclick="__clicks.push('row-2')"><td>B</td><td><button onclick="__clicks.push('delete-2')">Delete</button></td></tr>
      </tbody></table>
    `);
    await applyState(page, { name: "a", kind: "click", arg: "Approved" });
    await assert.rejects(applyState(page, { name: "s", kind: "click", arg: "Save" }), /no tab or link named "Save"/);
    await applyState(page, { name: "p", kind: "row", arg: 1 });
    await assert.rejects(applyState(page, { name: "q", kind: "row", arg: 2 }), /no View or Open control/);
    const clicks = await page.evaluate(() => window.__clicks);
    await page.close();
    assert.deepEqual(clicks, ["tab-approved", "view-1"]);
  });
});

describe("CLI end to end with Chrome", { skip }, () => {
  let admin;
  let tmp;
  let fakeSecurity;
  let chromiumBrowser;
  before(async () => {
    chromiumBrowser = await chromium.launch({ channel: "chrome", headless: true });
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "preview-check-e2e-"));
    fakeSecurity = path.join(tmp, "security");
    fs.writeFileSync(fakeSecurity, `#!/bin/sh\nprintf '%s\\n' '${CANARY}'\n`, { mode: 0o755 });
    admin = await startServer((req, res, body) => {
      const json = (value, headers = {}) => {
        res.writeHead(200, { "content-type": "application/json", ...headers });
        res.end(JSON.stringify(value));
      };
      if (req.url === "/env-manifest.json") {
        res.statusCode = 404;
        return res.end();
      }
      if (req.url === "/api/auth/csrf") return json({ csrfToken: "csrf-e2e-token" });
      if (req.url === "/api/auth/callback/credentials") {
        const ok = new URLSearchParams(body).get("password") === CANARY;
        return ok
          ? json({ url: `http://127.0.0.1:${admin.port}/` }, { "set-cookie": "next-auth.session-token=e2e-session-cookie; Path=/" })
          : json({ url: "/api/auth/error?error=CredentialsSignin" });
      }
      if (req.url === "/api/auth/session") return json({ user: { email: "viewer@example.com", role: "viewer", apiRole: "viewer" } });
      if (req.url === "/api/backend/admin/session/bff/logout" || req.url === "/api/auth/signout") return json({ ok: true });
      if (req.url.startsWith("/conversion")) {
        return html(
          res,
          `<main class="ggc-page"><h1>Conversion lists</h1>
           <table role="table"><thead role="rowgroup"><tr role="row"><th role="columnheader">Shop</th><th role="columnheader">Member</th></tr></thead>
           <tbody role="rowgroup"><tr role="row"><td role="cell">Banana</td><td role="cell">alice@example.com</td></tr></tbody></table></main>
           <script>addEventListener("load", () => { if (confirm("Really?")) fetch("/confirmed"); });</script>`,
        );
      }
      if (req.url.startsWith("/writes")) {
        return html(res, `<main class="ggc-page">w</main><script>fetch("/api/backend/admin/update-offer/1", { method: "PUT", body: "{}" });</script>`);
      }
      res.statusCode = 404;
      res.end("nf");
    });
  });
  after(async () => {
    await chromiumBrowser?.close();
    admin?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const run = (page, out) =>
    new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        [SCRIPT, "--base", `http://127.0.0.1:${admin.port}`, "--page", page, "--dry-run", "--keychain-service", "gogocash-preview-check-localtest", "--out", out],
        {
          env: { ...process.env, PREVIEW_CHECK_SECURITY_BIN: fakeSecurity, PREVIEW_ADMIN_EMAIL: "viewer@example.com", DEBUG: "*", DEBUG_FILE: path.join(tmp, "debug.log") },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let all = "";
      child.stdout.on("data", (d) => (all += d));
      child.stderr.on("data", (d) => (all += d));
      child.on("close", (code) => resolve({ code, all }));
    });

  it("captures a masked screenshot, cancels dialogs, signs out, and prints no secret", async () => {
    const out = path.join(tmp, "ok");
    const r = await run("/conversion", out);
    assert.equal(r.code, 0, r.all);
    for (const leak of [CANARY, "csrf-e2e-token", "e2e-session-cookie"]) assert.ok(!r.all.includes(leak), `leaked ${leak}`);
    assert.equal(fs.existsSync(path.join(tmp, "debug.log")), false, "DEBUG_FILE was written");
    assert.ok(fs.existsSync(path.join(out, "01-conversion-1280.png")));
    const report = JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf8"));
    assert.ok(report.results[0].masked >= 1, `masked ${report.results[0].masked}`);
    // The mask is really painted: the PNG holds a block of the mask colour.
    const viewer = await chromiumBrowser.newPage();
    const png = fs.readFileSync(path.join(out, "01-conversion-1280.png")).toString("base64");
    const maskPixels = await viewer.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, img.width, img.height).data;
      let n = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (Math.abs(data[i] - 0xc0) < 8 && Math.abs(data[i + 1] - 0x26) < 8 && Math.abs(data[i + 2] - 0xd3) < 8) n += 1;
      }
      return n;
    }, `data:image/png;base64,${png}`);
    await viewer.close();
    assert.ok(maskPixels > 200, `mask pixels ${maskPixels}`);
    const urls = admin.seen.map((s) => `${s.method} ${s.url}`);
    assert.ok(!urls.includes("GET /confirmed"), "a dialog was accepted");
    assert.ok(urls.includes("POST /api/backend/admin/session/bff/logout"), urls.join());
    assert.ok(urls.includes("POST /api/auth/signout"), urls.join());
  });

  it("fails and posts nothing when the page tries to write", async () => {
    const out = path.join(tmp, "writes");
    const r = await run("/writes", out);
    assert.equal(r.code, 1, r.all);
    assert.match(r.all, /FAIL: 1 write request\(s\) were blocked\. Nothing posted\./);
    assert.match(fs.readFileSync(path.join(out, "comment.md"), "utf8"), /Preview check: FAIL/);
    assert.ok(!admin.seen.some((s) => s.method === "PUT"), "the PUT reached the server");
  });
});
