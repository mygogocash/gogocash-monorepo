/**
 * Unit and CLI tests for the preview check (#5307). Run:
 *   node --test .claude/skills/gogocash-preview-check/scripts/
 *
 * The CLI tests swap the keychain binary for a fake through
 * PREVIEW_CHECK_SECURITY_BIN (honoured for a local base only) and point the
 * script at in-process HTTP servers, so nothing leaves this machine and no real
 * keychain item is read. They need the repo's Playwright package but no
 * browser; the browser guards are in preview-check-browser.test.mjs.
 */
import { spawn } from "node:child_process";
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
  decideRequest,
  describeSignInError,
  ghCommentArgs,
  hostResolverRules,
  isProductionHost,
  parseCli,
  parseRoute,
  parseStates,
  postDecision,
  redact,
  safeLine,
  sanitizeManifest,
  scrubDebugEnv,
  securityBinary,
  shotFileName,
  targetUrl,
  validateManifest,
} from "./preview-check-lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "preview-check.mjs");
const CANARY = "S3cr3t canary&Pw=\"x\"!";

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

  it("maps every production host to nothing in Chrome's resolver", () => {
    const rules = hostResolverRules(["prod-canary.test"]);
    for (const host of ["admin.gogocash.co", "api.gogocash.co", "app.gogocash.co", "gogocash.co", "*-production.up.railway.app", "prod-canary.test"]) {
      assert.ok(rules.includes(`MAP ${host} ~NOTFOUND`), `${host} missing from ${rules}`);
    }
    assert.ok(!/api-preview|admin-preview/.test(rules));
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
  it("removes every debug and Playwright logging variable and keeps the rest", () => {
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
      PATH: "/usr/bin",
      PLAYWRIGHT_BROWSERS_PATH: "/x",
      PREVIEW_ADMIN_EMAIL: "a@b.co",
    };
    const removed = scrubDebugEnv(env);
    assert.deepEqual(Object.keys(env).sort(), ["PATH", "PLAYWRIGHT_BROWSERS_PATH", "PREVIEW_ADMIN_EMAIL"]);
    assert.equal(removed.length, 9);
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
  it("defaults to the preview admin at 1280x800", () => {
    const opts = parseCli(["--page", "/conversion", "--card", "4205"]);
    assert.equal(opts.base.origin, "https://admin-preview.gogocash.co");
    assert.deepEqual(opts.viewports, [{ width: 1280, height: 800 }]);
    assert.equal(opts.card, 4205);
    assert.equal(opts.keychainService, "gogocash-preview-admin");
  });

  it("needs a card unless --dry-run, and a note for a defect", () => {
    assert.throws(() => parseCli(["--page", "/conversion"]), UsageError);
    assert.equal(parseCli(["--page", "/conversion", "--dry-run"]).card, null);
    assert.throws(() => parseCli(["--page", "/x", "--dry-run", "--verdict", "defect"]), UsageError);
  });

  it("splits pages, adds 390 with --mobile, and caps the shot count", () => {
    const opts = parseCli(["--page", "/a,/b", "--page", "/c", "--mobile", "--dry-run"]);
    assert.deepEqual(opts.pages, ["/a", "/b", "/c"]);
    assert.deepEqual(opts.viewports.map((v) => v.width), [1280, 390]);
    const many = Array.from({ length: 26 }, (_, i) => `/p${i}`).join(",");
    assert.throws(() => parseCli(["--page", many, "--mobile", "--dry-run"]), UsageError);
  });

  it("refuses production before anything else", () => {
    assert.throws(() => parseCli(["--base", "https://admin.gogocash.co", "--dry-run"]), RefusalError);
  });

  it("has no --repo and no --password", () => {
    assert.throws(() => parseCli(["--page", "/a", "--dry-run", "--repo", "someone/public"]), UsageError);
    assert.throws(() => parseCli(["--page", "/a", "--dry-run", "--password", "x"]), UsageError);
  });

  it("allows --keychain-service only on a local base and only ending in -localtest", () => {
    assert.throws(() => parseCli(["--page", "/a", "--dry-run", "--keychain-service", "other-localtest"]), RefusalError);
    assert.throws(() => parseCli(["--base", "http://localhost:3157", "--page", "/a", "--dry-run", "--keychain-service", "login-item"]), RefusalError);
    assert.equal(
      parseCli(["--base", "http://localhost:3157", "--page", "/a", "--dry-run", "--keychain-service", "gogocash-preview-check-localtest"]).keychainService,
      "gogocash-preview-check-localtest",
    );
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
    consoleErrors: [],
    pageErrors: 0,
    failedCalls: [],
    stateError: null,
  };
  const empty = { blockedWrites: [], blockedProduction: [], allowedPosts: [] };

  it("names files by order, route, state and width", () => {
    assert.equal(shotFileName(1, "/quest/rank-prizes", null, 1280), "01-quest-rank-prizes-1280.png");
    assert.equal(shotFileName(12, "/conversion?tab=x", "approved", 390), "12-conversion-tab-x--approved-390.png");
  });

  it("builds the target URL with a query state", () => {
    assert.equal(
      targetUrl("http://localhost:3157", "/conversion?tab=lists", { kind: "query", arg: "status=approved" }),
      "http://localhost:3157/conversion?tab=lists&status=approved",
    );
  });

  it("flags sign-out, 403, Access, missing kit and failed calls", () => {
    assert.deepEqual(captureProblems(result), []);
    assert.match(captureProblems({ ...result, landedPath: "/signin" }).join(), /session lost/);
    assert.match(captureProblems({ ...result, landedPath: "/403" }).join(), /role/);
    assert.match(captureProblems({ ...result, landedHostIsAccess: true }).join(), /Access/);
    assert.match(captureProblems({ ...result, redesignKit: false }).join(), /piece off/);
    assert.match(captureProblems({ ...result, failedCalls: ["500 /api/backend/x"] }).join(), /failed call/);
  });

  it("refuses to post, and turns a pass into FAIL, when anything was blocked", () => {
    assert.equal(postDecision(empty).ok, true);
    assert.equal(postDecision({ ...empty, blockedProduction: ["GET api.gogocash.co/"] }).ok, false);
    assert.equal(postDecision({ ...empty, blockedWrites: ["PUT x/y"] }).ok, false);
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

function runCli(args, { securityLog, env = {} }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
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

describe("CLI", () => {
  let server;
  let port;
  let mode = "echo";
  const seen = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "preview-check-test-"));
  const localArgs = (extra = []) => [
    "--base", `http://127.0.0.1:${port}`, "--page", "/conversion", "--dry-run",
    "--keychain-service", "gogocash-preview-check-localtest", "--out", path.join(tmp, `out-${seen.length}`), ...extra,
  ];

  before(async () => {
    // A fake admin that is hostile on purpose: it echoes the posted password
    // back as the NextAuth error code, drops the connection, serves a
    // production manifest, or signs in a non-Viewer.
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
          return json(200, { csrfToken: "csrf-token-value-123" }, { "set-cookie": "next-auth.csrf-token=csrfcookievalue; Path=/" });
        }
        if (req.url === "/api/auth/callback/credentials") {
          if (mode === "drop") return req.socket.destroy();
          if (mode === "admin-role") {
            return json(200, { url: `http://127.0.0.1:${port}/` }, { "set-cookie": "next-auth.session-token=session-cookie-value; Path=/" });
          }
          const password = new URLSearchParams(body).get("password") ?? "";
          return json(401, { url: `http://127.0.0.1:${port}/api/auth/error?error=${encodeURIComponent(password)}&pw=${encodeURIComponent(password)}` });
        }
        if (req.url === "/api/auth/session") {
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
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("refuses a production base with exit 2 and never reads the keychain", async () => {
    const securityLog = path.join(tmp, "refuse.log");
    const r = await runCli(["--base", "https://admin.gogocash.co", "--page", "/conversion", "--dry-run"], { securityLog });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /REFUSED: admin\.gogocash\.co is a production host/);
    assert.equal(fs.existsSync(securityLog), false, "security was called");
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

  it("refuses a session that is not the Viewer role, and signs it out", async () => {
    mode = "admin-role";
    const securityLog = path.join(tmp, "role.log");
    seen.length = 0;
    const r = await runCli(localArgs(), { securityLog });
    assert.equal(r.code, 2, r.all);
    assert.match(r.stderr, /role is super_admin/);
    assert.ok(seen.includes("POST /api/backend/admin/session/bff/logout"), seen.join());
    assert.ok(seen.includes("POST /api/auth/signout"), seen.join());
    assertNoLeak(r.all);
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
      assert.deepEqual(calls, ["find-generic-password -s gogocash-preview-check-localtest -a check@example.com -w"]);
    });
  }
});
