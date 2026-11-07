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
  applyTheme,
  capture,
  guardContext,
  guardPage,
  launchBrowser,
  tagPersonalData,
} from "./preview-check-browser.mjs";
import { captureProblems, makeAdminApi } from "./preview-check-lib.mjs";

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
    for (const path of ["/sub-over-http", "/nav-over-http", "/other-port"]) {
      assert.ok(insecure.includes(path), `${path} not counted: ${insecure}`);
    }
    // Chrome 157 turns a typed http:// address on this host into https itself,
    // before any request leaves it (round 1 L3: --disable-features=HttpsUpgrades
    // does not change that). Either the guard counted it, or it reached Node over
    // https only; the loop above has already refused any http call to Node.
    assert.ok(
      insecure.includes("/direct") || asked.includes(`${PREVIEW.origin}/direct`),
      `/direct was neither counted nor upgraded: ${insecure} | ${asked.join()}`,
    );
  });

  it("blocks and counts a direct http:// address on an admin host Chrome does not upgrade (round 1 L3)", async () => {
    // The same guard as above, on a host with no https upgrade, so Chrome
    // really sends the http request and the guard must stop it.
    const base = { origin: "https://admin.example.test", host: "admin.example.test", kind: "preview" };
    const raw = recordingApi({});
    const stats = newStats();
    const context = await browser.newContext();
    await guardContext(context, { base, api: makeAdminApi(raw, base, ACCESS), stats });
    const page = await context.newPage();
    await page.goto("http://admin.example.test/direct").catch(() => {});
    await context.close();
    assert.deepEqual(raw.calls.map((c) => c.url), [], "Node was asked for the http address");
    assert.ok(stats.blockedInsecure.join("\n").includes("http://admin.example.test/direct"), stats.blockedInsecure.join());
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

  it("capture() masks side panels, the member header and its breadcrumb on preview by itself, and not on a local base (round 4 L2, round 2 M1)", async () => {
    const markup = `<header><nav aria-label="Breadcrumb"><span><span>Users</span></span><span><span aria-current="page">Somchai Jaidee</span></span></nav></header>
      <main class="ggc-x"><div role="dialog"><h2>Withdrawal of Somchai Jaidee</h2></div>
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
    assert.equal(onPreview.masked, 3, `preview masked ${onPreview.masked}: the panel, the member header and the breadcrumb must be masked`);
    assert.equal(onLocal.masked, 0, `local masked ${onLocal.masked}: mock panels stay visible`);
  });

  /**
   * The kit DataTable (apps/admin/src/redesign/ui/DataTable.tsx) draws a table
   * from 768px and stacked cards below it (#5707 S11). A card's heading is the
   * row's stacked title, such as MembersTable's "Membership of <member name>";
   * the Member column goes under the card's closed More details, and View into
   * the card's "Actions for ..." group. A plain list (the nav) comes first.
   */
  const STACKED_PAGE = `
    <script>window.__clicks = [];</script>
    <nav><ul role="list"><li><a href="#">Members</a></li></ul></nav>
    <main class="ggc-page" id="out"></main>
    <script>
      const TABLE = '<table role="table" aria-label="Members on a paid tier"><thead role="rowgroup"><tr role="row">'
        + '<th role="columnheader">Member</th><th role="columnheader">Tier</th><th role="columnheader">View</th></tr></thead>'
        + '<tbody role="rowgroup"><tr role="row" data-row-key="u1"><td role="cell" id="tname">Somchai Jaidee</td><td role="cell" id="ttier">Gold</td>'
        + '<td role="cell"><button aria-label="View Somchai Jaidee" onclick="__clicks.push(\\'view-u1\\')">View</button></td></tr></tbody></table>';
      const CARDS = '<ul role="list" aria-label="Members on a paid tier" data-list-frame="">'
        + '<li data-row-key="u1"><div><h3 data-row-anchor tabindex="-1" id="cardhead">Membership of Somchai Jaidee</h3>'
        + '<div data-column-key="status"><span id="cardstatus">Active</span></div></div>'
        + '<dl><div data-column-key="tier"><dt>Tier</dt><dd id="cardtier">Gold</dd></div></dl>'
        + '<details><summary>More details<span class="sr-only"> for Membership of Somchai Jaidee</span></summary>'
        + '<div><dl><div data-column-key="member"><dt>Member</dt><dd id="cardmember">Somchai Jaidee</dd></div></dl></div></details>'
        + '<div role="group" aria-label="Actions for Membership of Somchai Jaidee" data-column-key="view">'
        + '<button aria-label="View Somchai Jaidee" onclick="__clicks.push(\\'view-u1\\')">View</button></div></li>'
        + '<li data-row-key="u2"><div><h2 data-row-anchor tabindex="-1" id="cardhead2">Admin Napat Wong</h2></div>'
        + '<div role="group" aria-label="Actions for Admin Napat Wong"><button onclick="__clicks.push(\\'delete-u2\\')">Delete</button></div></li>'
        + '</ul>';
      document.getElementById("out").innerHTML = innerWidth < 768 ? CARDS : TABLE;
    </script>`;
  const stackedPage = async (width) => {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await page.setContent(STACKED_PAGE);
    return page;
  };

  it("masks a stacked card's heading below 768px on preview, as the Member column is masked from 768px (round 1 M1)", async () => {
    const tagAt = async (width, maskPanels) => {
      const page = await stackedPage(width);
      await page.evaluate(tagPersonalData, { attribute: MASK_ATTRIBUTE, maskPanels });
      const marked = await markedIds(page);
      await page.close();
      return marked;
    };
    const phone = await tagAt(390, true);
    for (const id of ["cardhead", "cardhead2", "cardmember"]) assert.ok(phone.includes(id), `${id} not masked at 390: ${phone}`);
    for (const id of ["cardstatus", "cardtier"]) assert.ok(!phone.includes(id), `${id} masked at 390: ${phone}`);
    const desktop = await tagAt(1280, true);
    assert.ok(desktop.includes("tname"), `the Member column is not masked at 1280: ${desktop}`);
    assert.ok(!desktop.includes("ttier"), `the Tier column is masked at 1280: ${desktop}`);
    // Mock data is fake: a local base leaves card headings visible, as it leaves side panels.
    const local = await tagAt(390, false);
    assert.ok(!local.includes("cardhead"), `a local base masked the card heading: ${local}`);
    assert.ok(local.includes("cardmember"), `a local base left the Member fact unmasked: ${local}`);
  });

  it("masks person columns and facts headed Friend, By, Who, Admin, '<verb> by' or IP, IP addresses, and a qualified copy-user-ID cell (round 1 M1 and round 2 L1 siblings)", async () => {
    const page = await browser.newPage();
    await page.setContent(`
      <table><thead><tr><th>Friend</th><th>By</th><th>Who</th><th>Admin</th><th>Winners</th><th>Status</th><th>Given by</th><th>IP</th><th>Friends</th></tr></thead>
        <tbody><tr><td id="friend">Kanya Dee</td><td id="by">Napat Wong</td><td id="who">Anan Sukjai</td><td id="admincol">Somchai Jaidee</td>
        <td id="winners">12 winners</td><td id="status2">Active</td><td id="givenby">Napat Wong</td><td id="ipcol">Not recorded</td><td id="friends">Kanya Dee</td></tr></tbody></table>
      <dl><div><dt>Friend</dt><dd id="factfriend">Kanya Dee</dd></div><div><dt>Sort by</dt><dd id="sortby">Newest</dd></div>
        <div><dt>IP address</dt><dd id="factip">Not recorded</dd></div><div><dt>Sent by</dt><dd id="sentby">Anan Sukjai</dd></div>
        <div><dt>Search by</dt><dd id="searchby">Order ID</dd></div><div><dt>Matched by</dt><dd id="matchedby">Email</dd></div>
        <div><dt>Marked paid by</dt><dd id="markedpaidby">Napat Wong</dd></div>
        <div><dt>Order by</dt><dd id="orderby">Date</dd></div><div><dt>Ordered by</dt><dd id="orderedby">Date</dd></div>
        <div><dt>Sorted by</dt><dd id="sortedby">Date</dd></div><div><dt>Group by</dt><dd id="groupby">Shop</dd></div>
        <div><dt>Grouped by</dt><dd id="groupedby">Shop</dd></div><div><dt>Filter by</dt><dd id="filterby">Status</dd></div>
        <div><dt>Filtered by</dt><dd id="filteredby">Status</dd></div><div><dt>Find by</dt><dd id="findby">Order ID</dd></div>
        <div><dt>Match by</dt><dd id="matchby">Email</dd></div></dl>
      <p><span><span id="friendid">665f1c2e9b1e8a00a1b2c3d4</span><button aria-label="Copy friend user ID">copy</button></span></p>
      <p id="ipv4">Signed in from 203.0.113.45</p>
      <p id="ipv6">Signed in from 2001:db8::8a2e:370:7334</p>
      <p id="ipv6full">Signed in from 2001:0db8:85a3:0000:0000:8a2e:0370:7334</p>
      <p id="clock">Signed in at 10:30:45</p>
      <p id="version">Build 2.4.1 of 26.10.2026, 999.1.1.1</p>
      <p id="v4long">Code 1.2.3.4567</p>
      <p id="v6group">Ratio 12345:ab::1</p>
      <p id="v6triple">Ratio ff:::1</p>
    `);
    await page.evaluate(tagPersonalData, { attribute: MASK_ATTRIBUTE, maskPanels: false });
    const marked = await markedIds(page);
    await page.close();
    // Round 2 L1: "Given by" names an admin, and IP is a member's sign-in address.
    // Round 3 L1: "Friends" and "Marked paid by" (two words before "by") name people too.
    for (const id of ["friend", "by", "who", "admincol", "factfriend", "friendid", "givenby", "ipcol", "factip", "sentby", "ipv4", "ipv6", "ipv6full", "friends", "markedpaidby"]) {
      assert.ok(marked.includes(id), `${id} not masked: ${marked}`);
    }
    // Round 3 L1: every "how a list is ordered" label, and text that only looks like an address.
    for (const id of ["winners", "status2", "sortby", "searchby", "matchedby", "clock", "version", "orderby", "orderedby", "sortedby", "groupby", "groupedby", "filterby", "filteredby", "findby", "matchby", "v4long", "v6group", "v6triple"]) {
      assert.ok(!marked.includes(id), `${id} masked: ${marked}`);
    }
  });

  /**
   * The member pages (MemberRoute on /withdraw/[id]): the hub, and one page
   * per ?section=. The member's name, or their user ID when they have no
   * name, is in four places: the hub header (hub only), the frame's breadcrumb
   * (FrameBreadcrumb in FrameTopBar.tsx), and on a section page the back link
   * to the hub and the member chip "<name> · <username>" beside the title
   * (DrillHeader in MemberDrill.tsx). A section page has no hub header.
   */
  const MEMBER_ID = "66f1c2a9e4b07d3a1c5e8f20";
  const breadcrumb = (trail) =>
    `<header><div><nav aria-label="Breadcrumb">${trail
      .map(
        (crumb, i) =>
          `<span>${i > 0 ? '<svg aria-hidden="true" width="14" height="14"><path d="M1 1h2"/></svg>' : ""}` +
          `<span id="crumb${i}"${i === trail.length - 1 ? ' aria-current="page"' : ""}>${crumb}</span></span>`,
      )
      .join("")}</nav></div></header>`;
  const backLink = (href, label) =>
    `<a id="back" href="${href}"><svg aria-hidden="true" width="16" height="16"><path d="M1 1h2"/></svg>${label}</a>`;
  /**
   * DrillHeader as the kit draws it: the back link, then one row of the title
   * (h1), the member chip (an aria-hidden initials circle, then the chip's
   * text), a spacer and the page's action, whose icon is aria-hidden too.
   */
  const drillHeader = ({ hub, label, title, initials, text }) =>
    `${backLink(hub, label)}
      <div class="row"><h1 id="title">${title}</h1>
        <span id="chip"><span aria-hidden="true" id="chipinitials">${initials}</span>${text}</span>
        <span class="flex-auto"></span>
        <a id="action" href="${hub}${hub.includes("?") ? "&" : "?"}section=profile-edit"><svg aria-hidden="true" width="16" height="16"><path d="M1 1h2"/></svg>Edit</a></div>`;
  /**
   * What memberChip (memberModel.ts) draws: initials are the first two
   * characters of a one-word heading, upper-cased, and the heading is the full
   * name, else the username, else the user ID. The LINE display name is stored
   * as the username (apps/app/src/auth/lineLogin.ts).
   */
  const CHIPS = {
    named: { heading: "Somchai Jaidee", initials: "SJ", text: "Somchai Jaidee · somchai.p" },
    nousername: { heading: MEMBER_ID, initials: "66", text: MEMBER_ID },
    thaivowel: { heading: "น้ำ", initials: "น้", text: "น้ำ" },
    thaitone: { heading: "ปุ๊ก", initials: "ปุ", text: "ปุ๊ก" },
    digit: { heading: "9somchai", initials: "9S", text: "9somchai" },
    underscore: { heading: "_tom.k", initials: "_T", text: "_tom.k" },
    minipay: { heading: "MiniPay 0x1a2b3c4d", initials: "M0", text: "MiniPay 0x1a2b3c4d" },
    emoji: { heading: "😀nok", initials: "😀", text: "😀nok" },
  };
  const sectionPage = (path, { heading, initials, text }, extra = "") =>
    breadcrumb(["Users", "GoGoCash users", heading, "Login and tracking history"]) +
    `<main class="ggc-x">${drillHeader({ hub: path, label: heading, title: "Login and tracking history", initials, text })}
      <a id="sectionlink" href="${path}?section=wallet">Wallet</a>${extra}</main>`;
  const MEMBER_PAGES = {
    [`/withdraw/${MEMBER_ID}?from=users`]:
      breadcrumb(["Users", "GoGoCash users", "Somchai Jaidee"]) +
      `<main class="ggc-x">${backLink("/users", "GoGoCash users")}
        <section aria-label="Member"><h1>Somchai Jaidee</h1></section>
        <a id="sectionlink" href="/withdraw/${MEMBER_ID}?from=users&section=login">Login history</a></main>`,
    [`/withdraw/${MEMBER_ID}?from=users&section=login`]:
      breadcrumb(["Users", "GoGoCash users", "Somchai Jaidee", "Login history"]) +
      `<main class="ggc-x">${drillHeader({ hub: `/withdraw/${MEMBER_ID}?from=users`, label: "Somchai Jaidee", title: "Login and tracking history", initials: "SJ", text: "Somchai Jaidee · somchai_j" })}
        <a id="sectionlink" href="/withdraw/${MEMBER_ID}?from=users&section=wallet">Wallet</a>
        <a id="elsewhere" href="https://example.com/withdraw/${MEMBER_ID}">Elsewhere</a></main>`,
    // A member with no name: their user ID in the breadcrumb, back link and chip.
    [`/withdraw/${MEMBER_ID}?section=wallet`]:
      breadcrumb(["Users", "GoGoCash users", MEMBER_ID, "Wallet"]) +
      `<main class="ggc-x">${drillHeader({ hub: `/withdraw/${MEMBER_ID}`, label: MEMBER_ID, title: "Wallet", initials: "66", text: MEMBER_ID })}</main>`,
    "/withdraw?view=pending":
      breadcrumb(["Money", "Payouts", "Withdraw", "Pending"]) +
      `<main class="ggc-x">${backLink("/dashboard", "Dashboard")}<h1 id="title">Withdraw requests</h1></main>`,
    "/coupon/withdraw-fee":
      breadcrumb(["Money", "Coupons", "Withdraw fee"]) +
      `<main class="ggc-x">${backLink("/coupon/withdraw-fee", "Coupons")}<h1 id="title">Withdraw fee</h1></main>`,
  };
  for (const [key, chip] of Object.entries(CHIPS)) {
    MEMBER_PAGES[`/withdraw/${MEMBER_ID}?section=login&chip=${key}`] = sectionPage(`/withdraw/${MEMBER_ID}`, chip);
  }
  // A section page whose header is not drawn as DrillHeader (no chip): found
  // by its address alone, under a base path, behind a trailing slash, or one
  // level deeper.
  const bareSection = (hub, here) =>
    breadcrumb(["Users", "GoGoCash users", MEMBER_ID, "Wallet"]) +
    `<main class="ggc-x">${backLink(hub, MEMBER_ID)}<h1 id="title">Wallet</h1>
      <a id="sectionlink" href="${here}?section=activity">Activity</a></main>`;
  MEMBER_PAGES[`/withdraw/${MEMBER_ID}?section=bare`] = bareSection(`/withdraw/${MEMBER_ID}`, `/withdraw/${MEMBER_ID}`);
  MEMBER_PAGES[`/admin/withdraw/${MEMBER_ID}?section=wallet`] = bareSection(`/admin/withdraw/${MEMBER_ID}`, `/admin/withdraw/${MEMBER_ID}`);
  MEMBER_PAGES[`/withdraw/${MEMBER_ID}/?section=wallet`] = bareSection(`/withdraw/${MEMBER_ID}/`, `/withdraw/${MEMBER_ID}`);
  MEMBER_PAGES[`/withdraw/${MEMBER_ID}/receipt`] = bareSection(`/withdraw/${MEMBER_ID}`, `/withdraw/${MEMBER_ID}`);
  // The member route moved: no /withdraw/ in the address, but the page draws
  // DrillHeader, so it is still a member page.
  MEMBER_PAGES[`/members/${MEMBER_ID}?section=login`] = sectionPage(`/members/${MEMBER_ID}`, CHIPS.thaivowel);
  MEMBER_PAGES[`/members/${MEMBER_ID}/?section=login`] = sectionPage(`/members/${MEMBER_ID}`, CHIPS.emoji);
  const tagMemberPage = async (address, width, maskPanels) => {
    // Chrome resolves nothing here, so each page is answered by the route itself.
    const base = localBase(9);
    const context = await browser.newContext({ viewport: { width, height: 800 } });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      const markup = MEMBER_PAGES[`${url.pathname}${url.search}`] ?? "<p>none</p>";
      return route.fulfill({ status: 200, contentType: "text/html", body: `<!doctype html><html><body>${markup}</body></html>` });
    });
    const page = await context.newPage();
    await page.goto(`${base.origin}${address}`);
    await page.evaluate(tagPersonalData, { attribute: MASK_ATTRIBUTE, maskPanels });
    const marked = await markedIds(page);
    await context.close();
    return marked;
  };

  it("masks the member's name in the breadcrumb and in a section page's back link on preview, at 390 and 1280 (round 2 M1)", async () => {
    for (const width of [390, 1280]) {
      const hub = await tagMemberPage(`/withdraw/${MEMBER_ID}?from=users`, width, true);
      for (const id of ["crumb0", "crumb1", "crumb2"]) assert.ok(hub.includes(id), `hub ${id} not masked at ${width}: ${hub}`);
      // The hub's back link names the list it came from, not the member.
      for (const id of ["back", "sectionlink"]) assert.ok(!hub.includes(id), `hub ${id} masked at ${width}: ${hub}`);

      const section = await tagMemberPage(`/withdraw/${MEMBER_ID}?from=users&section=login`, width, true);
      for (const id of ["crumb2", "crumb3", "back", "chip"]) assert.ok(section.includes(id), `login ${id} not masked at ${width}: ${section}`);
      // Round 3 L1: a link to the same path on another origin is not the hub.
      for (const id of ["title", "sectionlink", "action", "elsewhere"]) assert.ok(!section.includes(id), `login ${id} masked at ${width}: ${section}`);

      // A member with no name shows their user ID in the breadcrumb, the back link and the chip.
      const noName = await tagMemberPage(`/withdraw/${MEMBER_ID}?section=wallet`, width, true);
      for (const id of ["crumb2", "back", "chip"]) assert.ok(noName.includes(id), `wallet ${id} not masked at ${width}: ${noName}`);
      assert.ok(!noName.includes("title"), `wallet title masked at ${width}: ${noName}`);

      // Any other page keeps its breadcrumb and back link visible.
      for (const address of ["/withdraw?view=pending", "/coupon/withdraw-fee"]) {
        const other = await tagMemberPage(address, width, true);
        for (const id of ["crumb0", "crumb2", "back", "title"]) assert.ok(!other.includes(id), `${address} ${id} masked at ${width}: ${other}`);
      }
    }
    // Mock data is fake: a local base leaves the breadcrumb and back link visible.
    const local = await tagMemberPage(`/withdraw/${MEMBER_ID}?from=users&section=login`, 390, false);
    for (const id of ["crumb2", "back"]) assert.ok(!local.includes(id), `local ${id} masked: ${local}`);
  });

  it("masks the DrillHeader member chip whole on preview whatever its initials: no username, Thai, digit, underscore, MiniPay, emoji (round 3 M1)", async () => {
    for (const width of [390, 1280]) {
      for (const key of Object.keys(CHIPS)) {
        const marked = await tagMemberPage(`/withdraw/${MEMBER_ID}?section=login&chip=${key}`, width, true);
        // All four places that draw the member: breadcrumb, back link, chip (the hub header is pinned above).
        for (const id of ["crumb2", "crumb3", "back", "chip", "chipinitials"]) {
          assert.ok(marked.includes(id), `${key}: ${id} not masked at ${width}: ${marked}`);
        }
        for (const id of ["title", "action", "sectionlink"]) {
          assert.ok(!marked.includes(id), `${key}: ${id} masked at ${width}: ${marked}`);
        }
      }
    }
  });

  it("finds a member page under a base path, behind a trailing slash, one level deeper, or by its DrillHeader on a moved route, failing closed (round 3 L3)", async () => {
    for (const width of [390, 1280]) {
      for (const address of [
        `/withdraw/${MEMBER_ID}?section=bare`,
        `/admin/withdraw/${MEMBER_ID}?section=wallet`,
        `/withdraw/${MEMBER_ID}/?section=wallet`,
        `/withdraw/${MEMBER_ID}/receipt`,
      ]) {
        const marked = await tagMemberPage(address, width, true);
        for (const id of ["crumb0", "crumb2", "back"]) assert.ok(marked.includes(id), `${address}: ${id} not masked at ${width}: ${marked}`);
        for (const id of ["title", "sectionlink"]) assert.ok(!marked.includes(id), `${address}: ${id} masked at ${width}: ${marked}`);
      }
      for (const address of [`/members/${MEMBER_ID}?section=login`, `/members/${MEMBER_ID}/?section=login`]) {
        const moved = await tagMemberPage(address, width, true);
        for (const id of ["crumb2", "back", "chip"]) assert.ok(moved.includes(id), `${address}: ${id} not masked at ${width}: ${moved}`);
        for (const id of ["title", "action", "sectionlink"]) assert.ok(!moved.includes(id), `${address}: ${id} masked at ${width}: ${moved}`);
      }
    }
  });

  it("masks a name chip on every base whatever initials the admin can draw: digits, Thai marks, _, ., -, ? (round 3 M1)", async () => {
    const page = await browser.newPage();
    const chip = (id, initials, text) => `<p><span id="${id}"><span aria-hidden="true">${initials}</span>${text}</span></p>`;
    await page.setContent(`
      ${chip("cdigits", "66", MEMBER_ID)}
      ${chip("cthai", "น้", "น้ำ")}
      ${chip("crepeat", "ๆ", "ๆๆ")}
      ${chip("cunder", "_T", "_tom.k")}
      ${chip("cdot", ".T", ".tom")}
      ${chip("cdash", "-A", "-anan")}
      ${chip("cnone", "?", "the member")}
      <a id="next" href="#"><span aria-hidden="true">→</span>Next page</a>
      <span id="flag"><span aria-hidden="true">🇹🇭</span>Thailand</span>
      <span id="sorted"><span aria-hidden="true">▲</span>Newest first</span>
      <span id="noowntext"><span aria-hidden="true">AB</span><span>Label</span></span>
    `);
    await page.evaluate(tagPersonalData, { attribute: MASK_ATTRIBUTE, maskPanels: false });
    const marked = await markedIds(page);
    await page.close();
    for (const id of ["cdigits", "cthai", "crepeat", "cunder", "cdot", "cdash", "cnone"]) {
      assert.ok(marked.includes(id), `${id} not masked: ${marked}`);
    }
    for (const id of ["next", "flag", "sorted", "noowntext"]) assert.ok(!marked.includes(id), `${id} masked: ${marked}`);
  });

  it("row:<n> presses the View of stacked card n below 768px, and of table row n from 768px (round 1 M2)", async () => {
    const phone = await stackedPage(390);
    await applyState(phone, { name: "panel", kind: "row", arg: 1 });
    await assert.rejects(applyState(phone, { name: "q", kind: "row", arg: 2 }), /no View or Open control/);
    await assert.rejects(applyState(phone, { name: "r", kind: "row", arg: 3 }), /no data row 3/);
    const phoneClicks = await phone.evaluate(() => window.__clicks);
    await phone.close();
    assert.deepEqual(phoneClicks, ["view-u1"]);
    const desktop = await stackedPage(1280);
    await applyState(desktop, { name: "panel", kind: "row", arg: 1 });
    const desktopClicks = await desktop.evaluate(() => window.__clicks);
    await desktop.close();
    assert.deepEqual(desktopClicks, ["view-u1"]);
  });

  it("applyTheme saves the dark choice on the admin origin only, and nothing for light (round 1 L2)", async () => {
    // Chrome resolves nothing here, so each page is answered by the route itself.
    const base = localBase(9);
    const savedTheme = async (theme, origin) => {
      const context = await browser.newContext();
      await context.route("**/*", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<p>x</p>" }));
      await applyTheme(context, base, theme);
      const page = await context.newPage();
      await page.goto(`${origin}/`);
      const value = await page.evaluate(() => localStorage.getItem("theme"));
      await context.close();
      return value;
    };
    assert.equal(await savedTheme("dark", base.origin), "dark");
    assert.equal(await savedTheme("dark", "http://127.0.0.1:10"), null, "the dark choice was saved on another port");
    assert.equal(await savedTheme("dark", "http://other.localhost:9"), null, "the dark choice was saved on another host");
    assert.equal(await savedTheme("light", base.origin), null, "a light capture saved a theme");
  });

  it("records the theme as unread, never as light, when the page's theme cannot be read (round 2 L4)", async () => {
    // The page breaks classList in its own world. The mask runs in the page
    // too but never reads classList, and the screenshot runs in Playwright's
    // own world, so the shot is still taken.
    const markup = `<main class="ggc-x"><p>Hello</p></main>
      <script>Object.defineProperty(Element.prototype, "classList", { get() { throw new Error("unreadable"); } });</script>`;
    const base = localBase(9);
    const context = await browser.newContext();
    await context.route("**/*", (route) => route.fulfill({ status: 200, contentType: "text/html", body: markup }));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pc-theme-"));
    const shot = path.join(tmp, "shot.png");
    const result = await capture({
      context,
      base,
      url: `${base.origin}/`,
      routeLabel: "/",
      state: null,
      viewport: { width: 1280, height: 800 },
      theme: "dark",
      path: shot,
      secrets: [],
    });
    await context.close();
    const written = fs.existsSync(shot);
    fs.rmSync(tmp, { recursive: true, force: true });
    assert.equal(result.maskFailed, false);
    assert.equal(written, true);
    assert.equal(result.drawnTheme, null);
    assert.match(captureProblems({ ...result, file: "shot.png" }).join(), /asked for dark, the page's theme could not be read/);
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
      if (req.url.startsWith("/system-themed")) {
        // Ignores the saved choice: only the browser's color scheme can make it dark.
        return html(
          res,
          `<script>if(matchMedia('(prefers-color-scheme:dark)').matches)document.documentElement.classList.add('dark');</script>
           <main class="ggc-page"><h1>System themed</h1></main>`,
        );
      }
      if (req.url.startsWith("/never-dark")) {
        // A page that never draws dark, whatever it is asked.
        return html(res, `<main class="ggc-page"><h1>Never dark</h1></main>`);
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
    // Each result records the theme the page drew, and it matches the one asked for (round 1 L1).
    assert.deepEqual(report.results.map((x) => x.drawnTheme), ["light", "dark", "light", "dark"]);
    assert.ok(!/asked for/.test(comment), comment);
    // No write: the only non-read requests are the sign-in and sign-out of the run itself.
    const writes = admin.seen.filter((x) => !["GET", "HEAD", "OPTIONS"].includes(x.method)).map((x) => `${x.method} ${x.url}`);
    assert.deepEqual(
      writes.sort(),
      ["POST /api/auth/callback/credentials", "POST /api/auth/signout", "POST /api/backend/admin/session/bff/logout"].sort(),
    );
    assert.deepEqual(report.blockedWrites, []);
    assert.equal(fs.existsSync(ghLog), false, "a capture run called gh");
  });

  it("asks for dark through the color scheme too, and flags a dark shot the page drew light (round 1 L1)", async () => {
    const out = path.join(tmp, "drawn");
    const r = await run("/system-themed,/never-dark", out, [], ["--widths", "1024", "--dark"]);
    assert.equal(r.code, 0, r.all);
    const report = JSON.parse(fs.readFileSync(path.join(out, "report.json"), "utf8"));
    assert.deepEqual(report.results.map((x) => [x.route, x.theme, x.drawnTheme]), [
      ["/system-themed", "light", "light"],
      ["/never-dark", "light", "light"],
      ["/system-themed", "dark", "dark"],
      ["/never-dark", "dark", "light"],
    ]);
    const comment = fs.readFileSync(path.join(out, "comment.md"), "utf8");
    assert.equal((comment.match(/asked for dark, page drew light/g) ?? []).length, 1, comment);
    assert.match(comment, /\| 4 \| \/never-dark \| default \| 1024 \| dark \|.*asked for dark, page drew light/);
    assert.match(r.all, /\/never-dark \[default\] 1024px dark .*FLAGS: .*asked for dark, page drew light/);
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
