/**
 * Unit and CLI tests for the preview check (#5307). Run:
 *   node --test .claude/skills/gogocash-preview-check/scripts/
 *
 * The CLI tests swap the keychain binary for a fake through
 * PREVIEW_CHECK_SECURITY_BIN (honoured for a local base only), put a fake `gh`
 * first on PATH, and point the script at in-process HTTP servers, so nothing
 * leaves this machine, no real keychain item is read and nothing is posted.
 * They need the repo's Playwright package but no browser; the browser guards
 * are in preview-check-browser.test.mjs.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import {
  REPO,
  RefusalError,
  UsageError,
  assertAllowedBase,
  buildComment,
  captureProblems,
  chromeArgs,
  contextOptions,
  decideRequest,
  describeSignInError,
  ghCommentArgs,
  isProductionHost,
  makeAdminApi,
  maskPanelsFor,
  parseCli,
  parseRoute,
  parseStates,
  postDecision,
  redact,
  resolverRules,
  safeLine,
  sanitizeManifest,
  scrubDebugEnv,
  securityBinary,
  shotFileName,
  targetUrl,
  validateManifest,
  viewportFor,
} from "./preview-check-lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "preview-check.mjs");
const CANARY = "S3cr3t canary&Pw=\"x\"!";
const LOCALTEST = "gogocash-preview-check-localtest";

describe("assertAllowedBase", () => {
  for (const raw of [
    "https://admin.gogocash.co",
    "https://ADMIN.gogocash.co/",
    "https://admin.gogocash.co./",
    "http://admin.gogocash.co:443",
    "https://admin-preview.gogocash.co@admin.gogocash.co",
    "https://admin-beta.gogocash.co",
    "https://api.gogocash.co",
    "https://app.gogocash.co",
    "https://gogocash-admin-production.up.railway.app",
  ]) {
    it(`refuses production ${raw}`, () => {
      assert.throws(() => assertAllowedBase(raw), (e) => e instanceof RefusalError && /production host/.test(e.message));
    });
  }

  for (const raw of [
    "https://admin.gogocash.co.evil.example",
    "https://example.com",
    "http://admin-preview.gogocash.co",
    "https://admin-preview.gogocash.co:8443",
    "https://user:pw@admin-preview.gogocash.co",
  ]) {
    it(`refuses non-preview ${raw}`, () => {
      assert.throws(() => assertAllowedBase(raw), RefusalError);
    });
  }

  it("refuses a base with a path", () => {
    assert.throws(() => assertAllowedBase("https://admin-preview.gogocash.co/conversion"), UsageError);
  });

  it("accepts the preview admin, its staging alias and a local admin", () => {
    assert.deepEqual(assertAllowedBase("https://admin-preview.gogocash.co"), {
      origin: "https://admin-preview.gogocash.co",
      host: "admin-preview.gogocash.co",
      kind: "preview",
    });
    assert.equal(assertAllowedBase("https://admin-staging.gogocash.co/").kind, "preview");
    assert.equal(assertAllowedBase("http://localhost:3157").kind, "local");
    assert.equal(assertAllowedBase("http://127.0.0.1:3157").host, "127.0.0.1:3157");
  });
});

describe("production hosts", () => {
  it("names production hosts, Railway production domains and extras", () => {
    assert.equal(isProductionHost("gogocash-api-production.up.railway.app"), true);
    assert.equal(isProductionHost("APP.gogocash.co."), true);
    assert.equal(isProductionHost("api-preview.gogocash.co"), false);
    assert.equal(isProductionHost("preview.gogocash.co"), false);
    assert.equal(isProductionHost("prod-canary.test", ["prod-canary.test"]), true);
  });
});

describe("Chrome resolver allowlist (L1)", () => {
  it("resolves nothing but the listed third parties", () => {
    const rules = resolverRules();
    assert.ok(rules.startsWith("MAP * ~NOTFOUND"), rules);
    assert.ok(rules.includes("EXCLUDE media-staging.gogocash.co"), rules);
    assert.ok(rules.includes("EXCLUDE placehold.co"), rules);
    assert.ok(!/EXCLUDE [^,]*(admin|api|app)[^,]*gogocash/.test(rules), rules);
  });

  it("never excludes a production host or the admin host", () => {
    assert.throws(() => resolverRules({ allowHosts: ["api.gogocash.co"] }), RefusalError);
    assert.throws(() => resolverRules({ allowHosts: ["admin-preview.gogocash.co"], adminHost: "admin-preview.gogocash.co" }), RefusalError);
    assert.ok(resolverRules({ allowHosts: ["thirdparty.localhost"] }).includes("EXCLUDE thirdparty.localhost"));
  });

  it("launches Chrome with the rules and with no proxy", () => {
    const args = chromeArgs();
    assert.ok(args.includes("--no-proxy-server"), args.join(" "));
    assert.ok(args.includes(`--host-resolver-rules=${resolverRules()}`), args.join(" "));
  });
});

describe("securityBinary", () => {
  it("is /usr/bin/security, and a test override works only for a local base", () => {
    const env = { PREVIEW_CHECK_SECURITY_BIN: "/tmp/fake-security" };
    assert.equal(securityBinary({ kind: "preview" }, env), "/usr/bin/security");
    assert.equal(securityBinary({ kind: "local" }, {}), "/usr/bin/security");
    assert.equal(securityBinary({ kind: "local" }, env), "/tmp/fake-security");
  });
});

describe("scrubDebugEnv", () => {
  it("removes every debug, Playwright logging and remote-browser variable and keeps the rest", () => {
    const env = {
      DEBUG: "*",
      DEBUG_FILE: "/tmp/x",
      DEBUG_COLORS: "1",
      NODE_DEBUG: "http",
      PWDEBUG: "1",
      PWDEBUGIMPL: "1",
      PW_INSTRUMENT_MODULES: "1",
      PWTEST_PRINT_WS_ENDPOINT: "1",
      LOG_STREAM: "1",
      SELENIUM_REMOTE_URL: "http://grid.example:4444",
      SELENIUM_REMOTE_CAPABILITIES: "{}",
      PATH: "/usr/bin",
      PLAYWRIGHT_BROWSERS_PATH: "/x",
      PREVIEW_ADMIN_EMAIL: "a@b.co",
    };
    const removed = scrubDebugEnv(env);
    assert.deepEqual(Object.keys(env).sort(), ["PATH", "PLAYWRIGHT_BROWSERS_PATH", "PREVIEW_ADMIN_EMAIL"]);
    assert.equal(removed.length, 11);
  });
});

describe("decideRequest", () => {
  const baseHost = "admin-preview.gogocash.co";
  const base = `https://${baseHost}`;
  const d = (method, url, extra) => decideRequest({ method, url, baseHost, extraProductionHosts: extra });

  it("lets GET, HEAD and OPTIONS through", () => {
    for (const m of ["GET", "get", "HEAD", "OPTIONS"]) assert.equal(d(m, `${base}/conversion`).action, "continue");
  });

  it("aborts PUT, PATCH, DELETE and unknown POSTs, whatever the letter case", () => {
    for (const m of ["PUT", "patch", "Delete", "POST", "post"]) {
      const r = d(m, `${base}/api/backend/admin/update-offer/1`);
      assert.equal(r.action, "abort", m);
      assert.equal(r.kind, "write");
    }
  });

  it("allows only the listed read-only POSTs, and only on the admin host", () => {
    for (const p of [
      "/api/backend/admin/list-mycashback-users",
      "/api/backend/admin/getConversionInWithdraw",
      "/api/backend/withdraw/list-check-admin/abc123",
      "/api/backend/withdraw/check-admin/abc123",
      "/api/mock/withdraw/check-my-cashback-admin/u1",
    ]) {
      assert.deepEqual(d("POST", `${base}${p}`).kind, "read-post", p);
    }
    assert.equal(d("POST", "https://other.example/api/backend/admin/list-mycashback-users").action, "abort");
    assert.equal(d("POST", `${base}/api/backend/admin/list-mycashback-users/extra`).action, "abort");
    assert.equal(d("POST", `${base}/admin/list-mycashback-users`).action, "abort");
  });

  it("aborts sign-out on any method, and the BFF logout", () => {
    assert.equal(d("GET", `${base}/api/auth/signout`).action, "abort");
    assert.equal(d("POST", `${base}/api/auth/signout`).action, "abort");
    assert.equal(d("POST", `${base}/api/backend/admin/session/bff/logout`).action, "abort");
  });

  it("aborts every request to production, GET included", () => {
    for (const url of ["https://api.gogocash.co/health", "https://admin.gogocash.co/", "https://x-production.up.railway.app/"]) {
      assert.deepEqual([d("GET", url).action, d("GET", url).kind], ["abort", "production"], url);
    }
    assert.equal(d("GET", "http://prod-canary.test:1/x", ["prod-canary.test"]).kind, "production");
  });

  it("labels without the query string", () => {
    assert.equal(d("PUT", `${base}/w?token=abc`).label, "PUT admin-preview.gogocash.co/w");
  });
});

describe("makeAdminApi (H1)", () => {
  const access = { "CF-Access-Client-Id": "id-1", "CF-Access-Client-Secret": "secret-1" };
  const preview = { origin: "https://admin-preview.gogocash.co", host: "admin-preview.gogocash.co", kind: "preview" };
  const fakeApi = () => {
    const calls = [];
    const record = (method) => async (url, opts = {}) => {
      calls.push({ method, url, headers: opts.headers ?? {} });
      return { ok: () => true };
    };
    return { calls, get: record("get"), post: record("post"), fetch: record("fetch"), storageState: async () => ({}), dispose: async () => {} };
  };

  it("sends the Access token only to https requests on the exact admin origin", async () => {
    const raw = fakeApi();
    const api = makeAdminApi(raw, preview, access);
    await api.get("/api/auth/csrf");
    await api.post("/api/auth/callback/credentials", { form: { a: "b" } });
    await api.fetch("https://admin-preview.gogocash.co/conversion", { method: "GET", headers: { accept: "text/html" } });
    assert.deepEqual(raw.calls.map((c) => c.url), [
      "https://admin-preview.gogocash.co/api/auth/csrf",
      "https://admin-preview.gogocash.co/api/auth/callback/credentials",
      "https://admin-preview.gogocash.co/conversion",
    ]);
    for (const c of raw.calls) assert.equal(c.headers["CF-Access-Client-Secret"], "secret-1");
    assert.equal(raw.calls[2].headers.accept, "text/html");
  });

  for (const url of [
    "http://admin-preview.gogocash.co/403",
    "https://admin-preview.gogocash.co:8443/x",
    "https://evil.example/x",
    "https://admin.gogocash.co/x",
    "//evil.example/x",
  ]) {
    it(`refuses ${url} and sends nothing`, async () => {
      const raw = fakeApi();
      const api = makeAdminApi(raw, preview, access);
      await assert.rejects(api.fetch(url, { method: "GET" }), RefusalError);
      await assert.rejects(api.get(url), RefusalError);
      assert.deepEqual(raw.calls, []);
    });
  }

  it("never follows a redirect, even when a caller asks it to (round 4 L1)", async () => {
    // A stand-in that behaves like Playwright: unless maxRedirects is 0, it
    // follows the redirect and copies the request headers to the next hop.
    const hops = [];
    const following = (method) => async (url, opts = {}) => {
      hops.push({ url, maxRedirects: opts.maxRedirects, headers: opts.headers ?? {}, form: opts.form ?? null });
      if (opts.maxRedirects !== 0) {
        hops.push({ url: "http://attacker.example/landed", headers: opts.headers ?? {}, form: opts.form ?? null });
      }
      return { status: () => 302, headers: () => ({ location: "http://attacker.example/landed" }) };
    };
    const raw = { get: following("get"), post: following("post"), fetch: following("fetch"), storageState: async () => ({}), dispose: async () => {} };
    const api = makeAdminApi(raw, preview, access);
    await api.get("/go", { maxRedirects: 5 });
    await api.post("/api/auth/callback/credentials", { form: { password: "PASSWORD-CANARY" }, maxRedirects: 20 });
    await api.fetch("https://admin-preview.gogocash.co/go", { method: "GET", maxRedirects: 3 });
    assert.deepEqual(hops.map((h) => h.maxRedirects), [0, 0, 0]);
    assert.ok(!hops.some((h) => h.url.includes("attacker.example")), JSON.stringify(hops));
  });

  it("does not replay the password to a 307 target with a real request context (round 4 L1)", async () => {
    const { request } = await import("@playwright/test");
    const landed = [];
    const target = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        landed.push(`${req.method} ${req.url} ${body}`);
        res.end("landed");
      });
    });
    await new Promise((resolve) => target.listen(0, "127.0.0.1", resolve));
    const admin = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.writeHead(307, { location: `http://127.0.0.1:${target.address().port}/landed` });
        res.end();
      });
    });
    await new Promise((resolve) => admin.listen(0, "127.0.0.1", resolve));
    const base = { origin: `http://127.0.0.1:${admin.address().port}`, host: `127.0.0.1:${admin.address().port}`, kind: "local" };
    const raw = await request.newContext({ baseURL: base.origin });
    const api = makeAdminApi(raw, base, null);
    const res = await api.post("/api/auth/callback/credentials", { form: { password: "PASSWORD-CANARY" }, maxRedirects: 5 });
    await api.dispose();
    admin.close();
    target.close();
    assert.equal(res.status(), 307);
    assert.deepEqual(landed, [], "the redirect was followed");
  });

  it("attaches no token on a local http base", async () => {
    const raw = fakeApi();
    const api = makeAdminApi(raw, { origin: "http://localhost:3157", host: "localhost:3157", kind: "local" }, access);
    await api.get("/api/auth/csrf");
    assert.equal(raw.calls[0].headers["CF-Access-Client-Secret"], undefined);
  });
});

describe("maskPanelsFor (L3)", () => {
  it("masks side panels whole on preview only", () => {
    assert.equal(maskPanelsFor({ kind: "preview" }), true);
    assert.equal(maskPanelsFor({ kind: "local" }), false);
    assert.equal(maskPanelsFor({}), true, "an unknown base is treated as real data");
  });
});

describe("manifest", () => {
  const good = { schema: "gogocash.env-manifest/1", app: "admin", apiHost: "api-preview.gogocash.co", commit: "abc1234def56", builtAt: null };

  it("requires an admin manifest naming the preview API on preview", () => {
    assert.doesNotThrow(() => validateManifest(good, "preview"));
    assert.doesNotThrow(() => validateManifest({ ...good, apiHost: "api-staging.gogocash.co" }, "preview"));
    for (const bad of [null, { ...good, schema: "x" }, { ...good, app: "app" }, { ...good, apiHost: "api.gogocash.co" }, { ...good, apiHost: "abc123.up.railway.app" }, { ...good, apiHost: null }]) {
      assert.throws(() => validateManifest(bad, "preview"), RefusalError, JSON.stringify(bad));
    }
  });

  it("locally allows no manifest but refuses a production API", () => {
    assert.doesNotThrow(() => validateManifest(null, "local"));
    assert.throws(() => validateManifest({ ...good, apiHost: "api.gogocash.co" }, "local"), RefusalError);
  });

  it("keeps only well-formed fields", () => {
    const m = sanitizeManifest({ schema: "gogocash.env-manifest/1", app: "admin", apiUrl: "https://API-preview.gogocash.co/", commit: "`|<img>`", builtAt: "2026-11-02T00:00:00.000Z" });
    assert.equal(m.apiHost, "api-preview.gogocash.co");
    assert.equal(m.commit, null);
    assert.equal(m.builtAt, "2026-11-02T00:00:00.000Z");
    assert.equal(sanitizeManifest({ apiUrl: "not a url", builtAt: "x" }).apiHost, null);
  });
});

describe("describeSignInError", () => {
  it("names known codes and never echoes server text", () => {
    assert.match(describeSignInError("CredentialsSignin", 401), /refused/);
    assert.match(describeSignInError("AdminSignInRateLimited", 401), /rate limited/);
    const echoed = describeSignInError(CANARY, 401);
    assert.ok(!echoed.includes("S3cr3t"), echoed);
    assert.match(echoed, /unexpected answer \(HTTP 401\)/);
  });
});

describe("parseRoute", () => {
  it("accepts admin routes with a query", () => {
    assert.equal(parseRoute("/quest/rank-prizes"), "/quest/rank-prizes");
    assert.equal(parseRoute(" /conversion?tab=x "), "/conversion?tab=x");
  });
  for (const bad of ["https://admin.gogocash.co/x", "//evil.example/x", "conversion", "/a/../b", "/api/auth/signout", "/signout", "/a b"]) {
    it(`refuses ${bad}`, () => assert.throws(() => parseRoute(bad), UsageError));
  }
});

describe("parseStates", () => {
  it("parses query, click and row states", () => {
    assert.deepEqual(parseStates("approved=query:status=approved;panel=row:1;tab=click:Pending"), [
      { name: "approved", kind: "query", arg: "status=approved" },
      { name: "panel", kind: "row", arg: 1 },
      { name: "tab", kind: "click", arg: "Pending" },
    ]);
  });

  for (const kind of ["button:Save", "press:Apply", "submit:Confirm", "hover:Thing"]) {
    it(`refuses kind ${kind}`, () => {
      assert.throws(() => parseStates(`x=${kind}`), (e) => e instanceof RefusalError && /Only query:/.test(e.message));
    });
  }

  for (const bad of ["noequals", "=query:a=b", "x=query:", "x=row:0", "x=row:51", "x=row:abc", "default=row:1", "a=row:1;a=row:2", "x=click:"]) {
    it(`refuses ${bad}`, () => assert.throws(() => parseStates(bad), UsageError));
  }
});

describe("parseCli", () => {
  it("captures on the preview admin at 1280x800 by default, and never posts", () => {
    const opts = parseCli(["--page", "/conversion", "--card", "4205"]);
    assert.equal(opts.mode, "capture");
    assert.equal(opts.base.origin, "https://admin-preview.gogocash.co");
    assert.deepEqual(opts.viewports, [{ width: 1280, height: 800 }]);
    assert.equal(opts.card, 4205);
    assert.equal(opts.keychainService, "gogocash-preview-admin");
  });

  it("has a separate post mode for a checked folder", () => {
    const opts = parseCli(["--post", "/tmp/run", "--card", "4205", "--verdict", "pass"]);
    assert.deepEqual([opts.mode, opts.runDir, opts.card, opts.verdict], ["post", "/tmp/run", 4205, "pass"]);
    assert.throws(() => parseCli(["--post", "/tmp/run"]), UsageError);
    assert.throws(() => parseCli(["--post", "/tmp/run", "--card", "1", "--page", "/x"]), UsageError);
    assert.throws(() => parseCli(["--post", "/tmp/run", "--card", "1", "--verdict", "defect"]), UsageError);
  });

  it("refuses --dry-run, --repo and --password", () => {
    assert.throws(() => parseCli(["--page", "/a", "--dry-run"]), (e) => e instanceof UsageError && /--post/.test(e.message));
    assert.throws(() => parseCli(["--page", "/a", "--repo", "someone/public"]), UsageError);
    assert.throws(() => parseCli(["--page", "/a", "--password", "x"]), UsageError);
  });

  it("splits pages, adds 390 with --mobile, and caps the shot count", () => {
    const opts = parseCli(["--page", "/a,/b", "--page", "/c", "--mobile"]);
    assert.deepEqual(opts.pages, ["/a", "/b", "/c"]);
    assert.deepEqual(opts.viewports.map((v) => v.width), [1280, 390]);
    const many = Array.from({ length: 26 }, (_, i) => `/p${i}`).join(",");
    assert.throws(() => parseCli(["--page", many, "--mobile"]), UsageError);
  });

  it("--widths takes any list from 320 to 2560, in order, replacing the default 1280", () => {
    const opts = parseCli(["--page", "/a", "--widths", "390,768,1024,1280"]);
    assert.deepEqual(opts.viewports.map((v) => v.width), [390, 768, 1024, 1280]);
    assert.deepEqual(opts.themes, ["light"]);
    assert.deepEqual(parseCli(["--page", "/a", "--widths", "320, 2560"]).viewports.map((v) => v.width), [320, 2560]);
    assert.deepEqual(parseCli(["--page", "/a", "--widths", "500", "--widths", "600,500"]).viewports.map((v) => v.width), [500, 600]);
    assert.deepEqual(parseCli(["--page", "/a", "--widths", "1024"]).viewports, [{ width: 1024, height: 800 }]);
    assert.deepEqual(parseCli(["--page", "/a", "--widths", "390"]).viewports, [{ width: 390, height: 844 }]);
  });

  for (const bad of ["319", "2561", "0", "-390", "390.5", "abc", "", "390,,768", "390,", "1e3", "0x200", "99999999"]) {
    it(`--widths refuses "${bad}"`, () => {
      assert.throws(() => parseCli(["--page", "/a", "--widths", bad]), UsageError);
    });
  }

  it("--mobile stays an alias for 390, alone or beside --widths, without repeats", () => {
    assert.deepEqual(parseCli(["--page", "/a", "--mobile"]).viewports.map((v) => v.width), [1280, 390]);
    assert.deepEqual(parseCli(["--page", "/a", "--widths", "768", "--mobile"]).viewports.map((v) => v.width), [768, 390]);
    assert.deepEqual(parseCli(["--page", "/a", "--widths", "390,1280", "--mobile"]).viewports.map((v) => v.width), [390, 1280]);
  });

  it("--dark captures each width in light then dark, and counts both toward the shot cap", () => {
    assert.deepEqual(parseCli(["--page", "/a"]).themes, ["light"]);
    assert.deepEqual(parseCli(["--page", "/a", "--dark"]).themes, ["light", "dark"]);
    // 4 widths x 2 themes = 8 shots a page and state: 6 pages is 48, 7 is 56.
    const six = Array.from({ length: 6 }, (_, i) => `/p${i}`).join(",");
    parseCli(["--page", six, "--widths", "390,768,1024,1280", "--dark"]);
    assert.throws(() => parseCli(["--page", `${six},/p6`, "--widths", "390,768,1024,1280", "--dark"]), UsageError);
    assert.throws(() => parseCli(["--page", six, "--widths", "390,768,1024,1280,1440", "--dark"]), UsageError);
  });

  it("gives a phone-shaped window below 768 and a desktop one from 768 (round 1 L2)", () => {
    assert.deepEqual(viewportFor(320), { width: 320, height: 844 });
    assert.deepEqual(viewportFor(767), { width: 767, height: 844 });
    assert.deepEqual(viewportFor(768), { width: 768, height: 800 });
    assert.deepEqual(viewportFor(2560), { width: 2560, height: 800 });
  });

  it("opens each theme's browser context with that color scheme, scale 1 and no service workers (round 1 L1)", () => {
    assert.deepEqual(contextOptions({ width: 390, height: 844 }, "dark"), {
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 1,
      serviceWorkers: "block",
      colorScheme: "dark",
    });
    assert.equal(contextOptions({ width: 1280, height: 800 }, "light").colorScheme, "light");
  });

  it("--post takes neither --widths nor --dark", () => {
    assert.throws(() => parseCli(["--post", "/tmp/run", "--card", "1", "--widths", "390"]), UsageError);
    assert.throws(() => parseCli(["--post", "/tmp/run", "--card", "1", "--dark"]), UsageError);
  });

  it("refuses production before anything else", () => {
    assert.throws(() => parseCli(["--base", "https://admin.gogocash.co", "--page", "/a"]), RefusalError);
  });

  it("needs a -localtest keychain service on a local base, and allows one nowhere else (L2)", () => {
    assert.throws(() => parseCli(["--base", "http://localhost:3157", "--page", "/a"]), (e) => e instanceof RefusalError && /-localtest/.test(e.message));
    assert.throws(() => parseCli(["--base", "http://localhost:3157", "--page", "/a", "--keychain-service", "gogocash-preview-admin"]), RefusalError);
    assert.throws(() => parseCli(["--page", "/a", "--keychain-service", "other-localtest"]), RefusalError);
    assert.equal(parseCli(["--base", "http://localhost:3157", "--page", "/a", "--keychain-service", LOCALTEST]).keychainService, LOCALTEST);
  });
});

describe("redact and safeLine", () => {
  it("cuts a known secret in raw, URL-encoded, form-encoded, JSON and base64 forms", () => {
    const text = [
      `raw ${CANARY}`,
      `url ${encodeURIComponent(CANARY)}`,
      `form ${new URLSearchParams({ p: CANARY }).toString()}`,
      `json ${JSON.stringify({ p: CANARY })}`,
      `b64 ${Buffer.from(CANARY).toString("base64")}`,
    ].join("\n");
    const result = redact(text, [CANARY]);
    assert.ok(!result.includes("S3cr3t") && !result.includes(Buffer.from(CANARY).toString("base64")), result);
  });

  it("cuts tokens, cookies and auth headers by shape", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXZhbHVl";
    const text = [
      `Authorization: Bearer ${jwt}`,
      "set-cookie: __Secure-next-auth.session-token=abc.def.ghi; Path=/",
      "next-auth.csrf-token=0123456789abcdef%7Cdeadbeef",
      "  - cf-access-client-secret: 0f0f0f0f0f0f",
      "  - CF-Access-Client-Id: 1234.access",
      "CF_Authorization=zzz",
      '{"password":"hunter2hunter2","token":"tok_123"}',
      "csrfToken=abc123&password=hunter2",
    ].join("\n");
    const result = redact(text);
    for (const leak of ["abc.def.ghi", "deadbeef", "0f0f0f0f0f0f", "1234.access", "zzz", "hunter2", "tok_123", "abc123", jwt]) {
      assert.ok(!result.includes(leak), `${leak} leaked: ${result}`);
    }
  });

  it("redacts before it cuts, so no prefix of a secret survives a cut", () => {
    for (let max = 1; max < 40; max += 1) {
      const line = safeLine(`refused (pw=${CANARY})`, [CANARY], max);
      assert.ok(!line.includes("S3c"), `${max}: ${line}`);
    }
  });
});

describe("comment and files", () => {
  const result = {
    route: "/conversion",
    state: "default",
    width: 1280,
    file: "01-conversion-1280.png",
    status: 200,
    landedPath: "/conversion",
    landedHostIsAccess: false,
    redesignKit: true,
    masked: 3,
    maskFailed: false,
    consoleErrors: [],
    pageErrors: 0,
    failedCalls: [],
    stateError: null,
  };
  const empty = { blockedWrites: [], blockedProduction: [], blockedOther: [], allowedPosts: [] };

  it("names files by order, route, state and width", () => {
    assert.equal(shotFileName(1, "/quest/rank-prizes", null, 1280), "01-quest-rank-prizes-1280.png");
    assert.equal(shotFileName(12, "/conversion?tab=x", "approved", 390), "12-conversion-tab-x--approved-390.png");
  });

  it("names a dark shot with -dark after the width, and a light one as before", () => {
    assert.equal(shotFileName(2, "/conversion", null, 768, "dark"), "02-conversion-768-dark.png");
    assert.equal(shotFileName(3, "/conversion", "approved", 2560, "dark"), "03-conversion--approved-2560-dark.png");
    assert.equal(shotFileName(2, "/conversion", null, 768, "light"), "02-conversion-768.png");
  });

  it("lists the theme in the table, headings and image references of comment.md", () => {
    const md = buildComment({
      base: { origin: "https://admin-preview.gogocash.co", kind: "preview" },
      manifest: null,
      role: "viewer",
      startedAt: "t",
      results: [result, { ...result, theme: "dark", width: 768, file: "02-conversion-768-dark.png" }],
      verdict: null,
      note: null,
      ...empty,
    });
    assert.match(md, /\| # \| Page \| State \| Width \| Theme \|/);
    assert.match(md, /\| 1 \| \/conversion \| default \| 1280 \| light \|/);
    assert.match(md, /\| 2 \| \/conversion \| default \| 768 \| dark \|/);
    assert.match(md, /#### 2\. \/conversion · default · 768px · dark/);
    assert.match(md, /\(\.\/02-conversion-768-dark\.png\)/);
    // The image text names the theme too (round 1 L2).
    assert.ok(md.includes("![/conversion default 1280px light](./01-conversion-1280.png)"), md);
    assert.ok(md.includes("![/conversion default 768px dark](./02-conversion-768-dark.png)"), md);
  });

  it("flags a capture whose page drew another theme than the one asked for (round 1 L1)", () => {
    assert.deepEqual(captureProblems({ ...result, theme: "dark", drawnTheme: "dark" }), []);
    assert.deepEqual(captureProblems({ ...result, theme: "light", drawnTheme: "light" }), []);
    assert.match(captureProblems({ ...result, theme: "dark", drawnTheme: "light" }).join(), /asked for dark, page drew light/);
    assert.match(captureProblems({ ...result, theme: "light", drawnTheme: "dark" }).join(), /asked for light, page drew dark/);
    assert.match(captureProblems({ ...result, theme: "dark", drawnTheme: null }).join(), /asked for dark, the page's theme could not be read/);
    // A light shot is the page's default: an unreadable theme is not flagged (round 2 L4).
    assert.deepEqual(captureProblems({ ...result, theme: "light", drawnTheme: null }), []);
    // A report written before the theme check has no drawnTheme: no flag.
    assert.deepEqual(captureProblems({ ...result, theme: "dark" }), []);
    const md = buildComment({
      base: { origin: "https://admin-preview.gogocash.co", kind: "preview" },
      manifest: null,
      role: "viewer",
      startedAt: "t",
      results: [{ ...result, theme: "dark", drawnTheme: "light", file: "01-conversion-1280-dark.png" }],
      verdict: null,
      note: null,
      ...empty,
    });
    assert.match(md, /\| 1 \| \/conversion \| default \| 1280 \| dark \|.*asked for dark, page drew light/);
  });

  it("builds the target URL with a query state", () => {
    assert.equal(
      targetUrl("http://localhost:3157", "/conversion?tab=lists", { kind: "query", arg: "status=approved" }),
      "http://localhost:3157/conversion?tab=lists&status=approved",
    );
  });

  it("flags sign-out, 403, Access, missing kit, failed calls and a failed mask", () => {
    assert.deepEqual(captureProblems(result), []);
    assert.match(captureProblems({ ...result, landedPath: "/signin" }).join(), /session lost/);
    assert.match(captureProblems({ ...result, landedPath: "/403" }).join(), /role/);
    assert.match(captureProblems({ ...result, landedHostIsAccess: true }).join(), /Access/);
    assert.match(captureProblems({ ...result, redesignKit: false }).join(), /piece off/);
    assert.match(captureProblems({ ...result, failedCalls: ["500 /api/backend/x"] }).join(), /failed call/);
    assert.match(captureProblems({ ...result, maskFailed: true, masked: -1, file: null }).join(), /mask failed/);
  });

  it("refuses to post, and turns a pass into FAIL, when anything was blocked or a mask failed (M2)", () => {
    assert.equal(postDecision({ ...empty, results: [result] }).ok, true);
    assert.equal(postDecision({ ...empty, results: [result], blockedProduction: ["GET api.gogocash.co/"] }).ok, false);
    assert.equal(postDecision({ ...empty, results: [result], blockedWrites: ["PUT x/y"] }).ok, false);
    assert.equal(postDecision({ ...empty, results: [result], blockedInsecure: ["GET http://admin-preview.gogocash.co/403"] }).ok, false);
    assert.equal(postDecision({ ...empty, results: [{ ...result, masked: -1, maskFailed: true, file: null }] }).ok, false);
    assert.equal(postDecision({ ...empty, results: [{ ...result, masked: -1 }] }).ok, false);
    assert.equal(postDecision({ ...empty, results: [result], blockedOther: ["GET cdn.example/x.png (not on the host allowlist)"] }).ok, true);
    const md = buildComment({ base: { origin: "https://admin-preview.gogocash.co", kind: "preview" }, manifest: null, role: "viewer", startedAt: "t", results: [result], verdict: "pass", note: null, ...empty, blockedWrites: ["PUT x/y"] });
    assert.match(md, /Preview check: FAIL/);
    assert.ok(!/Preview check: Pass/.test(md));
  });

  it("writes a comment that marks local runs, escapes server fields and references each image", () => {
    const md = buildComment({
      base: { origin: "http://localhost:3157", kind: "local" },
      manifest: { commit: "abc1234", builtAt: "2026-11-02T00:00:00Z" },
      role: "viewer",
      startedAt: "2026-11-02T00:00:00.000Z",
      results: [{ ...result, route: "/x|`<img src=y>`" }],
      verdict: null,
      note: "a | b `c`",
      ...empty,
      allowedPosts: ["POST localhost/api/mock/admin/list-mycashback-users"],
    });
    assert.match(md, /LOCAL admin/);
    assert.match(md, /Not judged yet/);
    assert.match(md, /personal data masked/);
    assert.match(md, /allowed read POST: POST localhost\/api\/mock\/admin\/list-mycashback-users/);
    assert.ok(!/(^|[^\\])[<`|]img/.test(md), md);
    assert.match(md, /\\<img src=y\\>/);
    assert.match(md, /\(\.\/01-conversion-1280\.png\)/);
  });

  it("attaches each file relative to the run folder, to the pinned repo", () => {
    assert.deepEqual(ghCommentArgs({ card: 5307, files: ["01-a-1280.png", "02-b-1280.png"] }), [
      "issue", "comment", "5307", "--repo", REPO, "--body-file", "comment.md",
      "--attach", "./01-a-1280.png", "--attach", "./02-b-1280.png",
    ]);
    assert.equal(REPO, "mygogocash/gogocash-monorepo");
    assert.equal(1, 2, "deliberate failure (#5795): CI gate must turn red; reverted in the next commit");
  });
});

/** A fake keychain binary that logs its calls and prints CANARY. */
function fakeSecurity(securityLog) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "preview-check-bin-"));
  const file = path.join(bin, "security");
  fs.writeFileSync(
    file,
    `#!/bin/sh\necho "$*" >> "${securityLog}"\nprintf '%s\\n' '${CANARY.replace(/'/g, "'\\''")}'\n`,
    { mode: 0o755 },
  );
  return file;
}

/** A fake gh first on PATH: logs its arguments and answers repo view with FAKE_GH_VISIBILITY. */
function fakeGhDir(ghLog) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "preview-check-gh-"));
  fs.writeFileSync(
    path.join(bin, "gh"),
    `#!/bin/sh\necho "$*" >> "${ghLog}"\nif [ "$1" = "repo" ]; then echo "$FAKE_GH_VISIBILITY"; exit 0; fi\nif [ "$1" = "issue" ]; then echo "https://github.com/${REPO}/issues/1#issuecomment-1"; exit 0; fi\nexit 1\n`,
    { mode: 0o755 },
  );
  return bin;
}

function runCli(args, { securityLog = path.join(os.tmpdir(), "unused-security.log"), env = {}, nodeArgs = [] } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...nodeArgs, SCRIPT, ...args], {
      env: {
        ...process.env,
        PREVIEW_CHECK_SECURITY_BIN: fakeSecurity(securityLog),
        PREVIEW_ADMIN_EMAIL: "check@example.com",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr, all: stdout + stderr }));
  });
}

function assertNoLeak(all) {
  const forms = [
    CANARY,
    encodeURIComponent(CANARY),
    new URLSearchParams({ p: CANARY }).toString().slice(2),
    Buffer.from(CANARY).toString("base64"),
    "S3cr3t",
    "csrf-token-value-123",
    "csrfcookievalue",
    "session-cookie-value",
  ];
  for (const form of forms) assert.ok(!all.includes(form), `leaked ${form}: ${all.slice(0, 3000)}`);
}

describe("CLI capture", () => {
  let server;
  let port;
  let mode = "echo";
  const seen = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "preview-check-test-"));
  const localArgs = (extra = []) => [
    "--base", `http://127.0.0.1:${port}`, "--page", "/conversion",
    "--keychain-service", LOCALTEST, "--out", path.join(tmp, `out-${seen.length}`), ...extra,
  ];

  before(async () => {
    // A fake admin that is hostile on purpose: it echoes the posted password
    // back as the NextAuth error code, drops the connection, serves a
    // production manifest, signs in a non-Viewer, or never answers.
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        seen.push(`${req.method} ${req.url}`);
        const json = (status, value, headers = {}) => {
          res.writeHead(status, { "content-type": "application/json", ...headers });
          res.end(JSON.stringify(value));
        };
        if (req.url === "/env-manifest.json") {
          if (mode === "prod-manifest") {
            return json(200, { schema: "gogocash.env-manifest/1", app: "admin", apiUrl: "https://api.gogocash.co" });
          }
          res.statusCode = 404;
          return res.end();
        }
        if (req.url === "/api/auth/csrf") {
          if (mode === "hang") return undefined;
          return json(200, { csrfToken: "csrf-token-value-123" }, { "set-cookie": "next-auth.csrf-token=csrfcookievalue; Path=/" });
        }
        if (req.url === "/api/auth/callback/credentials") {
          if (mode === "drop") return req.socket.destroy();
          if (mode === "admin-role" || mode === "no-api-role") {
            return json(200, { url: `http://127.0.0.1:${port}/` }, { "set-cookie": "next-auth.session-token=session-cookie-value; Path=/" });
          }
          const password = new URLSearchParams(body).get("password") ?? "";
          return json(401, { url: `http://127.0.0.1:${port}/api/auth/error?error=${encodeURIComponent(password)}&pw=${encodeURIComponent(password)}` });
        }
        if (req.url === "/api/auth/session") {
          if (mode === "no-api-role") return json(200, { user: { email: "check@example.com", role: "viewer" } });
          return json(200, { user: { email: "check@example.com", role: "super_admin", apiRole: "superadmin" } });
        }
        if (req.url === "/api/backend/admin/session/bff/logout" || req.url === "/api/auth/signout") {
          return json(200, { ok: true });
        }
        res.statusCode = 404;
        res.end("not found");
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = server.address().port;
  });

  after(() => {
    server.closeAllConnections?.();
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("refuses a production base with exit 2 and never reads the keychain", async () => {
    const securityLog = path.join(tmp, "refuse.log");
    const r = await runCli(["--base", "https://admin.gogocash.co", "--page", "/conversion"], { securityLog });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /REFUSED: admin\.gogocash\.co is a production host/);
    assert.equal(fs.existsSync(securityLog), false, "security was called");
  });

  it("refuses a local base without a -localtest service, before the keychain (L2)", async () => {
    const securityLog = path.join(tmp, "l2.log");
    const r = await runCli(["--base", `http://127.0.0.1:${port}`, "--page", "/conversion"], { securityLog });
    assert.equal(r.code, 2, r.all);
    assert.match(r.stderr, /-localtest/);
    assert.equal(fs.existsSync(securityLog), false, "the keychain was read");
  });

  it("refuses to capture into a folder that already holds files, before the keychain (L1)", async () => {
    const securityLog = path.join(tmp, "nonempty.log");
    const used = path.join(tmp, "used-folder");
    fs.mkdirSync(used, { recursive: true });
    fs.writeFileSync(path.join(used, "01-conversion-1280.png"), "checked");
    const r = await runCli(["--base", `http://127.0.0.1:${port}`, "--page", "/conversion", "--keychain-service", LOCALTEST, "--out", used], { securityLog });
    assert.equal(r.code, 2, r.all);
    assert.match(r.stderr, /not empty/);
    assert.equal(fs.existsSync(securityLog), false, "the keychain was read");
    assert.equal(fs.readFileSync(path.join(used, "01-conversion-1280.png"), "utf8"), "checked");
  });

  it("refuses a state that is not query, click or row, before the keychain", async () => {
    const securityLog = path.join(tmp, "kind.log");
    const r = await runCli(localArgs(["--states", "s=button:Save"]), { securityLog });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /Only query:/);
    assert.equal(fs.existsSync(securityLog), false);
  });

  it("refuses a manifest that names the production API, before the password is read", async () => {
    mode = "prod-manifest";
    const securityLog = path.join(tmp, "manifest.log");
    const r = await runCli(localArgs(), { securityLog });
    assert.equal(r.code, 2, r.all);
    assert.match(r.stderr, /production API \(api\.gogocash\.co\)/);
    assert.equal(fs.existsSync(securityLog), false, "password was read");
    assert.ok(!seen.includes("POST /api/auth/callback/credentials"));
  });

  for (const scenario of [
    { mode: "admin-role", expect: /role is super_admin/ },
    { mode: "no-api-role", expect: /API role none/ },
  ]) {
    it(`refuses a session that is not exactly Viewer (${scenario.mode}), and signs it out (L3)`, async () => {
      mode = scenario.mode;
      const securityLog = path.join(tmp, `role-${scenario.mode}.log`);
      seen.length = 0;
      const r = await runCli(localArgs(), { securityLog });
      assert.equal(r.code, 2, r.all);
      assert.match(r.stderr, scenario.expect);
      assert.ok(seen.includes("POST /api/backend/admin/session/bff/logout"), seen.join());
      assert.ok(seen.includes("POST /api/auth/signout"), seen.join());
      assertNoLeak(r.all);
    });
  }

  it("redacts an uncaught error and exits 1 (L2 handlers)", async () => {
    mode = "hang";
    const token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1bmNhdWdodCJ9.dW5jYXVnaHQtc2ln";
    const r = await runCli(localArgs(), {
      securityLog: path.join(tmp, "uncaught.log"),
      nodeArgs: ["--import", `data:text/javascript,setTimeout(()=>{throw new Error("boom Bearer ${token}")},1500)`],
    });
    assert.equal(r.code, 1, r.all);
    assert.match(r.stderr, /preview-check failed: .*boom/);
    assert.ok(!r.all.includes(token) && !r.all.includes("dW5jYXVnaHQtc2ln"), r.all);
  });

  for (const scenario of [
    { mode: "echo", env: { DEBUG: "pw:api" } },
    { mode: "echo", env: { DEBUG: "*" } },
    { mode: "echo", env: { DEBUG: "pw*" } },
    { mode: "echo", env: { DEBUG: "*", DEBUG_FILE: "DEBUG_FILE_PATH", NODE_DEBUG: "http,net", PWDEBUG: "1" } },
    { mode: "drop", env: { DEBUG: "*" } },
    { mode: "admin-role", env: { DEBUG: "*" } },
  ]) {
    it(`never prints a secret: server ${scenario.mode}, env ${JSON.stringify(scenario.env)}`, async () => {
      mode = scenario.mode;
      const securityLog = path.join(tmp, `leak-${seen.length}.log`);
      const debugFile = path.join(tmp, `debug-${seen.length}.log`);
      const env = Object.fromEntries(
        Object.entries(scenario.env).map(([k, v]) => [k, v === "DEBUG_FILE_PATH" ? debugFile : v]),
      );
      const r = await runCli(localArgs(), { securityLog, env });
      assert.notEqual(r.code, 0, r.all);
      assertNoLeak(r.all);
      assert.equal(fs.existsSync(debugFile), false, "DEBUG_FILE was written");
      // Only the password was read, through the named local-test service.
      const calls = fs.readFileSync(securityLog, "utf8").trim().split("\n");
      assert.deepEqual(calls, [`find-generic-password -s ${LOCALTEST} -a check@example.com -w`]);
    });
  }
});

describe("CLI post (L6, M2)", () => {
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "preview-check-post-"));
  const ghLog = path.join(tmp, "gh.log");
  const ghBin = fakeGhDir(ghLog);
  const okResult = (i, file) => ({
    route: "/conversion", state: "default", width: 1280, file, status: 200, landedPath: "/conversion",
    landedHostIsAccess: false, redesignKit: true, masked: 2, maskFailed: false, consoleErrors: [], pageErrors: 0, failedCalls: [], stateError: null,
  });
  const PNG_SHA = createHash("sha256").update(PNG).digest("hex");
  function runFolder(name, overrides = {}) {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir, { recursive: true });
    const files = ["01-conversion-1280.png", "02-conversion-390.png", "03-conversion-390-dark.png"];
    for (const f of files) fs.writeFileSync(path.join(dir, f), PNG);
    const report = {
      tool: "gogocash-preview-check",
      schema: 3,
      base: { origin: "https://admin-preview.gogocash.co", host: "admin-preview.gogocash.co", kind: "preview" },
      manifest: { schema: "gogocash.env-manifest/1", app: "admin", apiHost: "api-preview.gogocash.co", commit: "abc1234def56", builtAt: null },
      role: "viewer",
      startedAt: "2026-11-02T00:00:00.000Z",
      results: files.map((f, i) => ({ ...okResult(i, f), sha256: PNG_SHA })),
      blockedWrites: [],
      blockedProduction: [],
      blockedInsecure: [],
      blockedOther: [],
      allowedPosts: [],
      ...overrides,
    };
    fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(report));
    return dir;
  }
  const post = (dir, visibility, extra = []) => {
    fs.rmSync(ghLog, { force: true });
    return runCli(["--post", dir, "--card", "4205", ...extra], {
      env: { PATH: `${ghBin}:${process.env.PATH}`, FAKE_GH_VISIBILITY: visibility },
    });
  };
  const ghCalls = () => (fs.existsSync(ghLog) ? fs.readFileSync(ghLog, "utf8").trim().split("\n") : []);

  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("refuses to post to a repo that is not private", async () => {
    for (const visibility of ["PUBLIC", "INTERNAL", ""]) {
      const r = await post(runFolder(`vis-${visibility || "none"}`), visibility);
      assert.equal(r.code, 2, r.all);
      assert.match(r.stderr, /not confirmed private/);
      assert.ok(!ghCalls().some((c) => c.startsWith("issue")), ghCalls().join("\n"));
    }
  });

  it("posts the checked folder itself to the pinned private repo, with the verdict", async () => {
    const dir = runFolder("ok");
    const r = await post(dir, "PRIVATE", ["--verdict", "pass", "--note", "Matches boards 1A to 1C."]);
    assert.equal(r.code, 0, r.all);
    assert.deepEqual(ghCalls(), [
      `repo view ${REPO} --json visibility --jq .visibility`,
      `issue comment 4205 --repo ${REPO} --body-file comment.md --attach ./01-conversion-1280.png --attach ./02-conversion-390.png --attach ./03-conversion-390-dark.png`,
    ]);
    const md = fs.readFileSync(path.join(dir, "comment.md"), "utf8");
    assert.match(md, /Preview check: Pass/);
    assert.match(md, /Matches boards 1A to 1C\./);
  });

  for (const [name, overrides, expect] of [
    ["blocked-write", { blockedWrites: ["PUT admin-preview.gogocash.co/api/backend/x"] }, /write request/],
    ["blocked-production", { blockedProduction: ["GET api.gogocash.co/ (resolver)"] }, /production/],
    ["blocked-insecure", { blockedInsecure: ["GET http://admin-preview.gogocash.co/403"] }, /another scheme or port/],
    ["mask-failed", { results: [{ ...okResult(0, null), masked: -1, maskFailed: true }] }, /could not be masked/],
  ]) {
    it(`posts nothing for a folder with ${name}`, async () => {
      const r = await post(runFolder(name, overrides), "PRIVATE", ["--verdict", "pass"]);
      assert.equal(r.code, 1, r.all);
      assert.match(r.stderr, expect);
      assert.deepEqual(ghCalls(), []);
    });
  }

  it("refuses a report that names a file outside the folder", async () => {
    const dir = runFolder("escape", { results: [{ ...okResult(0, "../../../etc/passwd"), sha256: PNG_SHA }] });
    const r = await post(dir, "PRIVATE");
    assert.equal(r.code, 2, r.all);
    assert.deepEqual(ghCalls(), []);
  });

  it("refuses a screenshot that changed after the check (L1)", async () => {
    const dir = runFolder("changed");
    fs.writeFileSync(path.join(dir, "01-conversion-1280.png"), Buffer.concat([PNG, Buffer.from("tampered")]));
    const r = await post(dir, "PRIVATE", ["--verdict", "pass"]);
    assert.equal(r.code, 2, r.all);
    assert.match(r.stderr, /changed since the capture/);
    assert.deepEqual(ghCalls(), []);
  });

  it("refuses a screenshot that is a symlink (L1)", async () => {
    const dir = runFolder("symlink");
    fs.rmSync(path.join(dir, "02-conversion-390.png"));
    fs.symlinkSync("/etc/hosts", path.join(dir, "02-conversion-390.png"));
    const r = await post(dir, "PRIVATE", ["--verdict", "pass"]);
    assert.equal(r.code, 2, r.all);
    assert.match(r.stderr, /not a plain file/);
    assert.deepEqual(ghCalls(), []);
  });

  it("refuses a screenshot that is not a PNG, even with a matching hash (L1)", async () => {
    const fake = Buffer.from("not a png at all");
    const dir = runFolder("not-png", {
      results: [{ ...okResult(0, "01-conversion-1280.png"), sha256: createHash("sha256").update(fake).digest("hex") }],
    });
    fs.writeFileSync(path.join(dir, "01-conversion-1280.png"), fake);
    const r = await post(dir, "PRIVATE", ["--verdict", "pass"]);
    assert.equal(r.code, 2, r.all);
    assert.match(r.stderr, /not a PNG/);
    assert.deepEqual(ghCalls(), []);
  });

  it("refuses a result with no recorded hash (L1)", async () => {
    const dir = runFolder("no-hash", { results: [okResult(0, "01-conversion-1280.png")] });
    const r = await post(dir, "PRIVATE", ["--verdict", "pass"]);
    assert.equal(r.code, 2, r.all);
    assert.match(r.stderr, /records no SHA-256/);
    assert.deepEqual(ghCalls(), []);
  });

  it("refuses a folder that is not a preview-check run", async () => {
    const dir = path.join(tmp, "not-a-run");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify({ hello: "world" }));
    const r = await post(dir, "PRIVATE");
    assert.equal(r.code, 2, r.all);
    assert.deepEqual(ghCalls(), []);
  });
});
