/**
 * Browser-side guards of the preview check (#5307), driven with real Chrome
 * against local HTTP servers only. Skipped when Chrome cannot be launched.
 *   node --test .claude/skills/gogocash-preview-check/scripts/
 *
 * Stand-ins: "prod.localhost" plays a production host and "other.localhost"
 * an unlisted third party. Chrome resolves every *.localhost name to loopback
 * on its own, so if our resolver flag were missing these requests would reach
 * the local servers and the tests would see them. "thirdparty.localhost" plays
 * an allowed third party (an EXCLUDE entry, like media-staging.gogocash.co).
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
  capture,
  guardContext,
  guardPage,
  launchBrowser,
  tagPersonalData,
} from "./preview-check-browser.mjs";
import { makeAdminApi } from "./preview-check-lib.mjs";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "preview-check.mjs");
const CANARY = "S3cr3tCanaryAccessPw";
const PROD = "prod.localhost";
const ALLOWED = "thirdparty.localhost";

let chromium = null;
let request = null;
let skip = "Chrome is not available";
try {
  ({ chromium, request } = require("@playwright/test"));
  const probe = await chromium.launch({ channel: "chrome", headless: true });
  await probe.close();
  skip = false;
} catch {
  skip = "Chrome is not available";
}

/** A local server that records every request (and WebSocket upgrade) and answers with handler(req, res, body). */
async function startServer(handler) {
  const seen = [];
  const upgrades = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers });
      handler(req, res, body);
    });
  });
  server.on("upgrade", (req, socket) => {
    upgrades.push(req.url);
    socket.destroy();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  return {
    port,
    seen,
    upgrades,
    close: () => {
      server.closeAllConnections?.();
      server.close();
    },
  };
}

function html(res, markup, headers = {}) {
  res.writeHead(200, { "content-type": "text/html", ...headers });
  res.end(`<!doctype html><html><head><title>t</title></head><body>${markup}</body></html>`);
}

const newStats = () => ({ blockedWrites: [], blockedProduction: [], blockedInsecure: [], blockedOther: [], allowedPosts: [] });
const localBase = (port) => ({ origin: `http://127.0.0.1:${port}`, host: `127.0.0.1:${port}`, kind: "local" });

/** The Node-side context that holds every credential: the session cookie and the Access token. */
async function nodeContext(base, { session = "S1", token = CANARY } = {}) {
  return request.newContext({
    baseURL: base.origin,
    extraHTTPHeaders: token ? { "CF-Access-Client-Id": "id-canary-123", "CF-Access-Client-Secret": token } : undefined,
    storageState: session
      ? { cookies: [{ name: "next-auth.session-token", value: session, domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }], origins: [] }
      : undefined,
  });
}

describe("browser guards", { skip }, () => {
  let browser;
  before(async () => {
    browser = await launchBrowser(chromium, { allowHosts: [ALLOWED] });
  });
  after(async () => {
    await browser?.close();
  });

  it("keeps every credential in Node: the page renders signed in, Chrome holds no cookie, and escapes never reach the admin (M1)", async () => {
    const other = await startServer((req, res) => html(res, "other"));
    const admin = await startServer((req, res) => {
      const authed = /next-auth\.session-token=S1/.test(req.headers.cookie ?? "");
      if (req.url === "/") {
        return html(
          res,
          `<p id="who">${authed ? "SIGNED-IN" : "ANON"}</p><script>
            addEventListener("pagehide", () => {
              navigator.sendBeacon("/api/backend/admin/write-beacon", "x");
              fetch("/api/backend/admin/write-keepalive", { method: "POST", body: "{}", keepalive: true });
            });
            try { new SharedWorker("/shared.js"); } catch (e) {}
            try { new WebSocket("ws://" + location.host + "/ws"); } catch (e) {}
            setTimeout(() => (document.title = "ready"), 800);
          </script>`,
          { "set-cookie": "CF_Authorization=jwt-canary; Path=/; HttpOnly" },
        );
      }
      if (req.url === "/shared.js") {
        res.writeHead(200, { "content-type": "text/javascript" });
        return res.end('fetch("/api/backend/admin/write-shared",{method:"POST",body:"{}"}).catch(()=>{})');
      }
      if (req.url === "/same") {
        res.writeHead(302, { location: "/landing" });
        return res.end();
      }
      if (req.url === "/landing") return html(res, `<p id="who">${authed ? "LANDED-SIGNED-IN" : "LANDED-ANON"}</p>`);
      if (req.url === "/cross") {
        res.writeHead(302, { location: `http://${ALLOWED}:${other.port}/x` });
        return res.end();
      }
      res.writeHead(200, { "content-type": "application/json" });
      return res.end("{}");
    });
    const base = localBase(admin.port);
    const api = await nodeContext(base);
    const stats = newStats();
    const context = await browser.newContext({ serviceWorkers: "block" });
    await guardContext(context, { base, api, stats });

    const page = await context.newPage();
    await page.goto(`${base.origin}/`);
    await page.waitForFunction(() => document.title === "ready", null, { timeout: 5000 }).catch(() => {});
    const who = await page.textContent("#who");
    await page.close({ runBeforeUnload: false });
    await new Promise((r) => setTimeout(r, 800));

    const hop = await context.newPage();
    await hop.goto(`${base.origin}/same`).catch(() => {});
    await hop.waitForURL(/\/landing$/, { timeout: 5000 }).catch(() => {});
    const landed = await hop.textContent("#who").catch(() => null);
    await hop.goto(`${base.origin}/cross`).catch(() => {});
    await hop.waitForURL(new RegExp(`${ALLOWED}`), { timeout: 5000 }).catch(() => {});
    const cookiesInChrome = await context.cookies();
    await context.close();
    await api.dispose();
    admin.close();
    other.close();

    assert.equal(who, "SIGNED-IN");
    assert.equal(landed, "LANDED-SIGNED-IN", "a same-host redirect hop skipped Node");
    assert.deepEqual(cookiesInChrome.map((c) => c.name), [], "Chrome holds a cookie");
    const writes = admin.seen.filter((r) => /write-/.test(r.url)).map((r) => `${r.method} ${r.url}`);
    assert.deepEqual(writes, [], "an escaped write reached the admin");
    assert.deepEqual(admin.upgrades, [], "a WebSocket reached the admin");
    for (const r of admin.seen) assert.match(r.headers.cookie ?? "", /next-auth\.session-token=S1/, `${r.url} came from Chrome, not Node`);
    assert.ok(other.seen.some((r) => r.url === "/x"), "the cross-host redirect never arrived");
    for (const r of other.seen) {
      assert.equal(r.headers["cf-access-client-secret"], undefined, `${r.url} got the token`);
      assert.equal(r.headers.cookie, undefined, `${r.url} got a cookie`);
    }
  });

  /**
   * A recording stand-in for the Node request context: no network. It answers
   * from `routes` and records every URL and header it is asked to fetch.
   */
  const recordingApi = (routes) => {
    const calls = [];
    const response = (status, headers, body = "") => ({ status: () => status, headers: () => headers, body: async () => Buffer.from(body) });
    const answer = async (url, opts = {}) => {
      calls.push({ method: String(opts.method ?? "GET").toUpperCase(), url, token: opts.headers?.["CF-Access-Client-Secret"] ?? null });
      const u = new URL(url);
      const route = routes[`${u.protocol}${u.pathname}`] ?? routes[u.pathname];
      return route ? response(...route) : response(200, { "content-type": "text/html" }, "<p>x</p>");
    };
    return { calls, fetch: answer, get: answer, post: answer, storageState: async () => ({}), dispose: async () => {} };
  };
  const PREVIEW = { origin: "https://admin-preview.gogocash.co", host: "admin-preview.gogocash.co", kind: "preview" };
  const ACCESS = { "CF-Access-Client-Id": "id-canary", "CF-Access-Client-Secret": CANARY };

  it("never fetches the admin host over http or another port, and counts it (H1)", async () => {
    const raw = recordingApi({
      "https:/": [200, { "content-type": "text/html" }, `<p>home</p><script>fetch("/sub").catch(() => {}); setTimeout(() => (document.title = "ready"), 500);</script>`],
      "/sub": [302, { location: "http://admin-preview.gogocash.co/sub-over-http" }],
      "/nav": [302, { location: "http://admin-preview.gogocash.co/nav-over-http" }],
      "/port": [302, { location: "https://admin-preview.gogocash.co:8443/other-port" }],
    });
    const stats = newStats();
    const context = await browser.newContext();
    await guardContext(context, { base: PREVIEW, api: makeAdminApi(raw, PREVIEW, ACCESS), stats });
    const page = await context.newPage();
    await page.goto(`${PREVIEW.origin}/`);
    await page.waitForFunction(() => document.title === "ready", null, { timeout: 5000 }).catch(() => {});
    await page.goto(`${PREVIEW.origin}/nav`).catch(() => {});
    await page.goto(`${PREVIEW.origin}/port`).catch(() => {});
    await page.goto("http://admin-preview.gogocash.co/direct").catch(() => {});
    await page.waitForTimeout(300);
    await context.close();

    const asked = raw.calls.map((c) => c.url);
    assert.ok(asked.includes(`${PREVIEW.origin}/`), asked.join());
    for (const c of raw.calls) {
      assert.ok(c.url.startsWith(`${PREVIEW.origin}/`), `Node was asked for ${c.url}`);
      assert.equal(c.token, CANARY, `${c.url} went without the token`);
    }
    const insecure = stats.blockedInsecure.join("\n");
    for (const path of ["/sub-over-http", "/nav-over-http", "/other-port", "/direct"]) {
      assert.ok(insecure.includes(path), `${path} not counted: ${insecure}`);
    }
  });

  it("hands a cross-host sub-request redirect to Chrome and checks every same-host redirect (L3)", async () => {
    const raw = recordingApi({
      "https:/": [
        200,
        { "content-type": "text/html" },
        `<p>home</p><script>(async () => {
          await fetch("/sub-cross").catch(() => {});
          await fetch("/sub-signout").catch(() => {});
          await fetch("/api/backend/admin/list-mycashback-users", { method: "POST", body: "{}" }).catch(() => {});
          document.title = "done";
        })();</script>`,
      ],
      "/sub-cross": [302, { location: "https://cdn.other.example/x.png" }],
      "/sub-signout": [307, { location: "/api/auth/signout" }],
      "/api/backend/admin/list-mycashback-users": [307, { location: "/api/backend/admin/update-offer/1" }],
    });
    const stats = newStats();
    const context = await browser.newContext();
    await guardContext(context, { base: PREVIEW, api: makeAdminApi(raw, PREVIEW, ACCESS), stats });
    const page = await context.newPage();
    await page.goto(`${PREVIEW.origin}/`);
    await page.waitForFunction(() => document.title === "done", null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(300);
    await context.close();

    const asked = raw.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`);
    assert.ok(!raw.calls.some((c) => c.url.includes("other.example")), `Node followed a cross-host redirect: ${asked}`);
    assert.ok(!asked.includes("GET /api/auth/signout"), `Node followed a redirect into sign-out: ${asked}`);
    assert.ok(!asked.includes("POST /api/backend/admin/update-offer/1"), `Node followed a redirect into a write: ${asked}`);
    assert.ok(stats.blockedOther.some((l) => l.startsWith("GET cdn.other.example/x.png")), `the cross-host hop was not handed to Chrome: ${stats.blockedOther}`);
    assert.ok(stats.blockedWrites.includes("GET admin-preview.gogocash.co/api/auth/signout (redirect)"), stats.blockedWrites.join());
    assert.ok(stats.blockedWrites.includes("POST admin-preview.gogocash.co/api/backend/admin/update-offer/1 (redirect)"), stats.blockedWrites.join());
  });

  it("blocks production and unlisted hosts in Chrome's resolver, trailing dots and redirect hops included (L1)", async () => {
    const prod = await startServer((req, res) => html(res, "production"));
    const other = await startServer((req, res) => html(res, "unlisted"));
    const allowed = await startServer((req, res) => {
      if (req.url === "/bounce") {
        res.writeHead(302, { location: `http://${PROD}:${prod.port}/hop` });
        return res.end();
      }
      if (req.url === "/bounce-dot") {
        res.writeHead(302, { location: `http://${PROD}.:${prod.port}/hop-dot` });
        return res.end();
      }
      return html(res, "allowed");
    });
    const admin = await startServer((req, res) => html(res, `<img src="http://${PROD}:${prod.port}/direct.png">`));
    const base = localBase(admin.port);
    const api = await nodeContext(base);
    const stats = newStats();
    const context = await browser.newContext();
    await guardContext(context, { base, api, stats, extraProductionHosts: [PROD] });
    const page = await context.newPage();
    await page.goto(`${base.origin}/`, { waitUntil: "networkidle" });
    await page.goto(`http://${ALLOWED}:${allowed.port}/bounce`).catch(() => {});
    await page.goto(`http://${ALLOWED}:${allowed.port}/bounce-dot`).catch(() => {});
    await page.goto(`http://other.localhost:${other.port}/o`).catch(() => {});
    await page.waitForTimeout(300);
    await context.close();
    await api.dispose();
    for (const s of [prod, other, allowed, admin]) s.close();

    assert.deepEqual(prod.seen.map((r) => r.url), [], "a production request got through");
    assert.deepEqual(other.seen.map((r) => r.url), [], "an unlisted host got through");
    assert.ok(allowed.seen.some((r) => r.url === "/bounce"), "the allowed host was not reached");
    assert.ok(stats.blockedProduction.includes(`GET ${PROD}/direct.png`), stats.blockedProduction.join());
    assert.ok(stats.blockedProduction.includes(`GET ${PROD}/hop (resolver)`), stats.blockedProduction.join());
    assert.ok(stats.blockedProduction.includes(`GET ${PROD}/hop-dot (resolver)`), stats.blockedProduction.join());
    assert.ok(stats.blockedOther.some((l) => l.startsWith("GET other.localhost/o")), stats.blockedOther.join());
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
    const base = localBase(admin.port);
    const api = await nodeContext(base);
    const stats = newStats();
    const context = await browser.newContext();
    await guardContext(context, { base, api, stats });
    const page = await context.newPage();
    await page.goto(`${base.origin}/`);
    await page.waitForFunction(() => document.title === "done");
    await context.close();
    await api.dispose();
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
    const base = localBase(admin.port);
    const api = await nodeContext(base);
    const context = await browser.newContext();
    await guardContext(context, { base, api, stats: newStats() });
    const page = await context.newPage();
    guardPage(page);
    await page.goto(`${base.origin}/`);
    await page.waitForResponse((r) => r.url().endsWith("/cancelled") || r.url().endsWith("/confirmed"));
    await context.close();
    await api.dispose();
    admin.close();
    const urls = admin.seen.map((r) => r.url);
    assert.ok(urls.includes("/cancelled"), urls.join());
    assert.ok(!urls.includes("/confirmed"), urls.join());
  });

  const MASK_FIXTURE = `
    <table role="table">
      <thead role="rowgroup"><tr role="row"><th role="columnheader">When</th><th role="columnheader">Shop</th><th role="columnheader">Member</th><th role="columnheader">Order</th></tr></thead>
      <tbody role="rowgroup"><tr role="row">
        <td role="cell" id="when">26/10/2026 22:08</td><td role="cell" id="shop">Banana IT TH</td>
        <td role="cell" id="member"><span>alice_smith_1</span><span>u1</span></td><td role="cell" id="order">1,250.00 THB</td>
      </tr></tbody>
    </table>
    <dl><dt>Name</dt><dd id="name">Alice Smith</dd><dt>Ordered</dt><dd id="ordered">26/10/2026</dd><dt>Shop name</dt><dd id="shopname">Banana</dd></dl>
    <section><h3>Pay to</h3><div>
      <div class="grid"><span>Bank name</span><span id="bankname">Kasikorn Bank</span></div>
      <div class="grid"><span>Account number</span><span id="acct">123-4-56789-0</span><button>copy</button></div>
      <div class="grid"><span>Account name (TH)</span><span id="th">สมชาย ใจดี</span><button>copy</button></div>
      <div class="grid"><span>Account name (EN)</span><span id="en">Somchai Jaidee</span><button>copy</button></div>
    </div></section>
    <table><thead><tr><th>Shop</th><th>สมาชิก</th><th>Created by</th><th>Shop owner</th><th>Status</th></tr></thead>
      <tbody><tr><td id="shop2">Banana</td><td id="thcol">สมหญิง รักดี</td><td id="createdby">Napat Wong</td><td id="owner">Anan Sukjai</td><td id="status">Approved</td></tr></tbody></table>
    <table><thead><tr><th>Name</th><th>Email</th></tr></thead>
      <tbody><tr><th scope="row" id="rowheader">Kanya Dee</th><td id="rhemail">kanya@example.com</td></tr></tbody></table>
    <select id="sel"><option selected>member.person@example.com</option></select>
    <img id="avatar" alt="photo of Somchai Jaidee" width="20" height="20">
    <p id="line">LINE: @somchai.j</p>
    <p id="email">Contact alice@example.com</p>
    <p id="phone">Call +66 81 234 5678</p>
    <p id="account">Account 1234567890123</p>
    <p id="money">Total 83,120 conversions</p>
    <span><span id="copywrap"><button aria-label="Copy user ID of bob">copy</button></span></span>
    <div role="dialog" id="panel"><h2 id="paneltitle">Withdrawal of Somchai Jaidee</h2><p id="panelnote">Requested 26/10/2026</p></div>
    <nav><a href="#"><svg width="1" height="1"></svg><span id="navusers">MyCashback users</span></a></nav>
    <section aria-label="Member" id="hub"><div><span aria-hidden="true" id="hubinitials">SJ</span>
      <div><div><h1 id="hubname">Somchai Jaidee</h1></div><p id="hubsub">somchai_j · joined 2024</p></div></div></section>
    <p>Reviewer <span data-pii id="piifield">Napat W.</span></p>
    <div id="drillhead"><h1 id="drilltitle">Wallet</h1>
      <span id="chip"><span aria-hidden="true">สจ</span>สมชาย ใจดี · somchai_j</span><span></span></div>
  `;
  const markedIds = (page) =>
    page.evaluate((attr) => {
      const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
      return ids.filter((id) => {
        const el = document.getElementById(id);
        return Boolean(el.closest(`[${attr}]`) || el.querySelector(`[${attr}]`));
      });
    }, MASK_ATTRIBUTE);

  it("masks personal data in tables, pairs, Thai headers, selects, avatars and labelled text, and leaves the rest (M2)", async () => {
    const page = await browser.newPage();
    await page.setContent(MASK_FIXTURE);
    const count = await page.evaluate(tagPersonalData, { attribute: MASK_ATTRIBUTE, maskPanels: false });
    const marked = await markedIds(page);
    await page.close();
    for (const id of ["member", "name", "acct", "th", "en", "thcol", "createdby", "owner", "rowheader", "rhemail", "sel", "avatar", "line", "email", "phone", "account", "copywrap", "chip", "piifield"]) {
      assert.ok(marked.includes(id), `${id} not masked: ${marked}`);
    }
    for (const id of ["when", "shop", "order", "ordered", "shopname", "shop2", "status", "money", "paneltitle", "navusers", "drilltitle"]) {
      assert.ok(!marked.includes(id), `${id} masked: ${marked}`);
    }
    assert.ok(count >= 15, `count ${count}`);
  });

  it("masks every open side panel when asked (preview)", async () => {
    const page = await browser.newPage();
    await page.setContent(MASK_FIXTURE);
    await page.evaluate(tagPersonalData, { attribute: MASK_ATTRIBUTE, maskPanels: true });
    const marked = await markedIds(page);
    await page.close();
    for (const id of ["panel", "paneltitle", "panelnote", "hub", "hubname", "hubsub", "hubinitials", "chip"]) {
      assert.ok(marked.includes(id), `${id} not masked: ${marked}`);
    }
    assert.ok(!marked.includes("drilltitle"), `the page title was masked: ${marked}`);
  });

  it("capture() masks side panels and the member header on preview by itself, and not on a local base (round 4 L2)", async () => {
    const markup = `<main class="ggc-x"><div role="dialog"><h2>Withdrawal of Somchai Jaidee</h2></div>
      <section aria-label="Member"><h1>Somchai Jaidee</h1></section></main>`;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pc-panels-"));
    const run = async (base) => {
      const raw = recordingApi({
        "https:/": [200, { "content-type": "text/html" }, markup],
        "http:/": [200, { "content-type": "text/html" }, markup],
      });
      const context = await browser.newContext();
      await guardContext(context, { base, api: makeAdminApi(raw, base, null), stats: newStats() });
      const result = await capture({
        context,
        base,
        url: `${base.origin}/`,
        routeLabel: "/",
        state: null,
        viewport: { width: 1280, height: 800 },
        path: path.join(tmp, `${base.kind}.png`),
        secrets: [],
      });
      await context.close();
      return result;
    };
    const onPreview = await run(PREVIEW);
    const onLocal = await run({ origin: "http://127.0.0.1:9", host: "127.0.0.1:9", kind: "local" });
    fs.rmSync(tmp, { recursive: true, force: true });
    assert.equal(onPreview.maskFailed, false);
    assert.ok(onPreview.masked >= 2, `preview masked ${onPreview.masked}: the panel and the member header must be masked`);
    assert.equal(onLocal.masked, 0, `local masked ${onLocal.masked}: mock panels stay visible`);
  });

  it("takes no screenshot when the mask cannot be applied (M2 fail closed)", async () => {
    const admin = await startServer((req, res) =>
      html(res, `<main class="ggc-x"><p>alice.member@example.com +66 81 234 5678</p></main>
        <script>Document.prototype.createTreeWalker = function () { throw new Error("x"); };</script>`),
    );
    const base = localBase(admin.port);
    const api = await nodeContext(base);
    const context = await browser.newContext();
    await guardContext(context, { base, api, stats: newStats() });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pc-mask-"));
    const shot = path.join(tmp, "shot.png");
    const result = await capture({ context, base, url: `${base.origin}/`, routeLabel: "/", state: null, viewport: { width: 1280, height: 800 }, path: shot, secrets: [] });
    await context.close();
    await api.dispose();
    admin.close();
    const written = fs.existsSync(shot);
    fs.rmSync(tmp, { recursive: true, force: true });
    assert.equal(written, false, "an unmasked screenshot was written");
    assert.equal(result.maskFailed, true);
    assert.ok(result.masked < 0);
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
  let ghLog;
  let ghBin;
  let viewer;
  before(async () => {
    viewer = await chromium.launch({ channel: "chrome", headless: true });
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "preview-check-e2e-"));
    fakeSecurity = path.join(tmp, "security");
    fs.writeFileSync(fakeSecurity, `#!/bin/sh\nprintf '%s\\n' '${CANARY}'\n`, { mode: 0o755 });
    ghLog = path.join(tmp, "gh.log");
    ghBin = path.join(tmp, "ghbin");
    fs.mkdirSync(ghBin);
    fs.writeFileSync(path.join(ghBin, "gh"), `#!/bin/sh\necho "$*" >> "${ghLog}"\nexit 1\n`, { mode: 0o755 });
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
           <tbody role="rowgroup"><tr role="row"><td role="cell">Banana</td><td role="cell" style="padding:20px">alice@example.com</td></tr></tbody></table></main>
           <script>
             addEventListener("load", () => { if (confirm("Really?")) fetch("/confirmed"); });
             fetch("/report-cookie?c=" + encodeURIComponent(document.cookie));
           </script>`,
        );
      }
      if (req.url.startsWith("/report-theme")) {
        res.statusCode = 204;
        return res.end();
      }
      if (req.url.startsWith("/themed")) {
        // Mirrors the admin's inline theme script: the saved choice decides.
        return html(
          res,
          `<script>(function(){var t=null;try{t=localStorage.getItem('theme');}catch(e){}
             var d=t==='dark'||(!t&&matchMedia('(prefers-color-scheme:dark)').matches);
             if(d)document.documentElement.classList.add('dark');
             fetch('/report-theme?w='+innerWidth+'&saved='+encodeURIComponent(t||'none')+'&dark='+d);})();</script>
           <style>html{background:#fff}html.dark{background:#121614}</style>
           <main class="ggc-page"><h1>Themed</h1></main>`,
        );
      }
      if (req.url.startsWith("/writes")) {
        return html(res, `<main class="ggc-page">w</main><script>fetch("/api/backend/admin/update-offer/1", { method: "PUT", body: "{}" });</script>`);
      }
      if (req.url.startsWith("/hang")) return undefined;
      res.statusCode = 404;
      res.end("nf");
    });
  });
  after(async () => {
    await viewer?.close();
    admin?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const run = (page, out, nodeArgs = [], cliArgs = []) =>
    new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        [...nodeArgs, SCRIPT, "--base", `http://127.0.0.1:${admin.port}`, "--page", page, "--card", "4205", "--keychain-service", "gogocash-preview-check-localtest", "--out", out, ...cliArgs],
        {
          env: {
            ...process.env,
            PATH: `${ghBin}:${process.env.PATH}`,
            PREVIEW_CHECK_SECURITY_BIN: fakeSecurity,
            PREVIEW_ADMIN_EMAIL: "viewer@example.com",
            DEBUG: "*",
            DEBUG_FILE: path.join(tmp, "debug.log"),
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let all = "";
      child.stdout.on("data", (d) => (all += d));
      child.stderr.on("data", (d) => (all += d));
      child.on("close", (code) => resolve({ code, all }));
    });

  it("captures a masked screenshot, cancels dialogs, signs out, posts nothing, and prints no secret", async () => {
    const out = path.join(tmp, "ok");
    const r = await run("/conversion", out);
    assert.equal(r.code, 0, r.all);
    for (const leak of [CANARY, "csrf-e2e-token", "e2e-session-cookie"]) assert.ok(!r.all.includes(leak), `leaked ${leak}`);
    assert.equal(fs.existsSync(path.join(tmp, "debug.log")), false, "DEBUG_FILE was written");
    assert.equal(fs.existsSync(ghLog), false, "a capture run called gh");
    assert.match(r.all, /--post /);
    assert.ok(fs.existsSync(path.join(out, "01-conversion-1280.png")));
    const report = JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf8"));
    assert.equal(report.tool, "gogocash-preview-check");
    assert.ok(report.results[0].masked >= 1, `masked ${report.results[0].masked}`);
    // The mask is really painted: the PNG holds a block of the mask colour.
    const page = await viewer.newPage();
    const png = fs.readFileSync(path.join(out, "01-conversion-1280.png")).toString("base64");
    const maskPixels = await page.evaluate(async (src) => {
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
    await page.close();
    assert.ok(maskPixels > 200, `mask pixels ${maskPixels}`);
    const urls = admin.seen.map((s) => `${s.method} ${s.url}`);
    assert.ok(!urls.includes("GET /confirmed"), "a dialog was accepted");
    // The session lives in Node only: the page's own cookie jar is empty.
    const cookieReport = admin.seen.find((s) => s.url.startsWith("/report-cookie"));
    assert.ok(cookieReport, "the page never reported its cookies");
    assert.equal(new URL(cookieReport.url, "http://x").searchParams.get("c"), "", `Chrome holds cookies: ${cookieReport.url}`);
    assert.ok(urls.includes("POST /api/backend/admin/session/bff/logout"), urls.join());
    assert.ok(urls.includes("POST /api/auth/signout"), urls.join());
  });

  it("--widths and --dark capture each width in both themes, with names, report and comment that say so, and send no write", async () => {
    admin.seen.length = 0;
    const out = path.join(tmp, "themed");
    const r = await run("/themed", out, [], ["--widths", "390,768", "--dark"]);
    assert.equal(r.code, 0, r.all);
    const names = ["01-themed-390.png", "02-themed-390-dark.png", "03-themed-768.png", "04-themed-768-dark.png"];
    for (const name of names) assert.ok(fs.existsSync(path.join(out, name)), `missing ${name}: ${fs.readdirSync(out)}`);
    assert.equal(fs.readdirSync(out).filter((f) => f.endsWith(".png")).length, 4);
    const report = JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf8"));
    assert.deepEqual(report.results.map((x) => [x.file, x.width, x.theme]), [
      [names[0], 390, "light"],
      [names[1], 390, "dark"],
      [names[2], 768, "light"],
      [names[3], 768, "dark"],
    ]);
    const comment = fs.readFileSync(path.join(out, "comment.md"), "utf8");
    for (const name of names) assert.ok(comment.includes(`(./${name})`), `comment.md lacks ${name}`);
    assert.match(comment, /\| Theme \|/);
    assert.match(comment, /768px · dark/);
    // The page drew the saved dark choice only in the dark captures.
    const reports = admin.seen.filter((x) => x.url.startsWith("/report-theme")).map((x) => new URL(x.url, "http://x").searchParams);
    assert.deepEqual(reports.map((q) => [q.get("w"), q.get("saved"), q.get("dark")]), [
      ["390", "none", "false"],
      ["390", "dark", "true"],
      ["768", "none", "false"],
      ["768", "dark", "true"],
    ]);
    assert.notEqual(report.results[0].sha256, report.results[1].sha256, "dark looks the same as light");
    // No write: the only non-read requests are the sign-in and sign-out of the run itself.
    const writes = admin.seen.filter((x) => !["GET", "HEAD", "OPTIONS"].includes(x.method)).map((x) => `${x.method} ${x.url}`);
    assert.deepEqual(
      writes.sort(),
      ["POST /api/auth/callback/credentials", "POST /api/auth/signout", "POST /api/backend/admin/session/bff/logout"].sort(),
    );
    assert.deepEqual(report.blockedWrites, []);
    assert.equal(fs.existsSync(ghLog), false, "a capture run called gh");
  });

  it("fails when the page tries to write, and marks the folder FAIL", async () => {
    const out = path.join(tmp, "writes");
    const r = await run("/writes", out);
    assert.equal(r.code, 1, r.all);
    assert.match(r.all, /FAIL: 1 write request\(s\) were blocked/);
    assert.match(fs.readFileSync(path.join(out, "comment.md"), "utf8"), /Preview check: FAIL/);
    assert.ok(!admin.seen.some((s) => s.method === "PUT"), "the PUT reached the server");
  });

  it("signs out and redacts when it crashes after sign-in (I6)", async () => {
    admin.seen.length = 0;
    const out = path.join(tmp, "crash");
    const token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjcmFzaCJ9.Y3Jhc2gtc2lnbmF0dXJl";
    const r = await run("/hang", out, ["--import", `data:text/javascript,setTimeout(()=>{throw new Error("crash Bearer ${token}")},4000)`]);
    assert.equal(r.code, 1, r.all);
    assert.ok(!r.all.includes(token) && !r.all.includes("Y3Jhc2gtc2lnbmF0dXJl"), r.all);
    const urls = admin.seen.map((s) => `${s.method} ${s.url}`);
    assert.ok(urls.includes("POST /api/auth/callback/credentials"), urls.join());
    assert.ok(urls.includes("POST /api/backend/admin/session/bff/logout"), `no sign-out after the crash: ${urls.join()}`);
  });
});
