/**
 * Tests for the preview check (#5307). Run:
 *   node --test .claude/skills/gogocash-preview-check/scripts/preview-check.test.mjs
 *
 * The CLI tests put a fake `security` first on PATH, so no real keychain item
 * is read, and point the script at an in-process HTTP server, so nothing
 * leaves this machine. They need the repo's Playwright package but no browser.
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
  RefusalError,
  UsageError,
  assertAllowedBase,
  buildComment,
  captureProblems,
  ghCommentArgs,
  isProductionHost,
  parseCli,
  parseRoute,
  parseStates,
  redact,
  shotFileName,
  targetUrl,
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

  it("names Railway production domains as production", () => {
    assert.equal(isProductionHost("gogocash-api-production.up.railway.app"), true);
    assert.equal(isProductionHost("APP.gogocash.co."), true);
    assert.equal(isProductionHost("api-preview.gogocash.co"), false);
    assert.equal(isProductionHost("preview.gogocash.co"), false);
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
    assert.deepEqual(parseStates(["a=click:Approved", "b=click:Rejected"]).map((s) => s.arg), ["Approved", "Rejected"]);
  });

  for (const word of ["Save", "Apply filters", "Confirm", "Approve", "Reject", "Delete", "Mark as paid", "Refresh from partner", "Sign out", "Send", "Edit"]) {
    it(`refuses click:${word}`, () => {
      assert.throws(() => parseStates(`x=click:${word}`), (e) => e instanceof RefusalError && /read-only/.test(e.message));
    });
  }

  for (const bad of ["noequals", "=query:a=b", "x=query:", "x=row:0", "x=row:51", "x=hover:Thing", "default=row:1", "a=row:1;a=row:2"]) {
    it(`refuses ${bad}`, () => assert.throws(() => parseStates(bad), UsageError));
  }
});

describe("parseCli", () => {
  it("defaults to the preview admin at 1280x800", () => {
    const opts = parseCli(["--page", "/conversion", "--card", "4205"]);
    assert.equal(opts.base.origin, "https://admin-preview.gogocash.co");
    assert.deepEqual(opts.viewports, [{ width: 1280, height: 800 }]);
    assert.equal(opts.card, 4205);
    assert.equal(opts.dryRun, false);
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

  it("rejects unknown flags and a password flag", () => {
    assert.throws(() => parseCli(["--page", "/a", "--dry-run", "--password", "x"]), UsageError);
  });
});

describe("redact", () => {
  it("cuts a known secret in raw, URL-encoded, form-encoded and JSON forms", () => {
    const text = [
      `raw ${CANARY}`,
      `url ${encodeURIComponent(CANARY)}`,
      `form ${new URLSearchParams({ p: CANARY }).toString()}`,
      `json ${JSON.stringify({ p: CANARY })}`,
    ].join("\n");
    const result = redact(text, [CANARY]);
    assert.ok(!result.includes("S3cr3t"), result);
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
});

describe("comment and files", () => {
  const result = {
    route: "/conversion",
    state: "default",
    width: 1280,
    file: "01-conversion-1280.png",
    status: 200,
    landedPath: "/conversion",
    redesignKit: true,
    consoleErrors: [],
    pageErrors: 0,
    failedCalls: [],
    stateError: null,
  };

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

  it("flags sign-out, 403, missing kit and failed calls", () => {
    assert.deepEqual(captureProblems(result), []);
    assert.match(captureProblems({ ...result, landedPath: "/signin" }).join(), /session lost/);
    assert.match(captureProblems({ ...result, landedPath: "/403" }).join(), /role/);
    assert.match(captureProblems({ ...result, redesignKit: false }).join(), /piece off/);
    assert.match(captureProblems({ ...result, failedCalls: ["500 /api/backend/x"] }).join(), /failed call/);
  });

  it("writes a comment that marks local runs and references each image", () => {
    const md = buildComment({
      base: { origin: "http://localhost:3157", kind: "local" },
      manifest: null,
      role: "super_admin",
      startedAt: "2026-11-02T00:00:00.000Z",
      results: [result],
      verdict: null,
      note: null,
      blockedWrites: [],
      blockedProduction: [],
    });
    assert.match(md, /LOCAL admin/);
    assert.match(md, /Not judged yet/);
    assert.match(md, /!\[\/conversion default 1280px\]\(\.\/01-conversion-1280\.png\)/);
  });

  it("attaches each file relative to the run folder", () => {
    assert.deepEqual(ghCommentArgs({ card: 5307, repo: "o/r", files: ["01-a-1280.png", "02-b-1280.png"] }), [
      "issue", "comment", "5307", "--repo", "o/r", "--body-file", "comment.md",
      "--attach", "./01-a-1280.png", "--attach", "./02-b-1280.png",
    ]);
  });
});

/** Runs the CLI with a fake `security` that logs its calls and prints CANARY. */
function runCli(args, { securityLog }) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "preview-check-bin-"));
  fs.writeFileSync(
    path.join(bin, "security"),
    `#!/bin/sh\necho "$*" >> "${securityLog}"\nprintf '%s\\n' '${CANARY.replace(/'/g, "'\\''")}'\n`,
    { mode: 0o755 },
  );
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PREVIEW_ADMIN_EMAIL: "check@example.com", DEBUG: "pw:api" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

describe("CLI", () => {
  let server;
  let port;
  let mode = "echo";
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "preview-check-test-"));

  before(async () => {
    // A fake admin that is hostile on purpose: it echoes the posted password
    // back in the NextAuth error, or drops the connection mid-request.
    server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        if (req.url === "/api/auth/csrf") {
          res.setHeader("content-type", "application/json");
          res.setHeader("set-cookie", "next-auth.csrf-token=csrfcookievalue; Path=/");
          res.end(JSON.stringify({ csrfToken: "csrf-token-value-123" }));
          return;
        }
        if (req.url === "/api/auth/callback/credentials") {
          if (mode === "drop") {
            req.socket.destroy();
            return;
          }
          const password = new URLSearchParams(body).get("password") ?? "";
          res.statusCode = 401;
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ url: `http://127.0.0.1:${port}/api/auth/error?error=${encodeURIComponent(password)}` }));
          return;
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

  it("refuses a write click with exit 2 before the keychain", async () => {
    const securityLog = path.join(tmp, "click.log");
    const r = await runCli(["--base", `http://127.0.0.1:${port}`, "--page", "/x", "--states", "s=click:Save", "--dry-run"], { securityLog });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /read-only/);
    assert.equal(fs.existsSync(securityLog), false);
  });

  for (const scenario of ["echo", "drop"]) {
    it(`never prints the password when the server ${scenario === "echo" ? "echoes it" : "drops the sign-in"}`, async () => {
      mode = scenario;
      const securityLog = path.join(tmp, `${scenario}.log`);
      const r = await runCli(
        ["--base", `http://127.0.0.1:${port}`, "--page", "/conversion", "--dry-run", "--out", path.join(tmp, scenario), "--keychain-service", "gogocash-preview-check-test"],
        { securityLog },
      );
      assert.equal(r.code, 1, r.stderr);
      const all = r.stdout + r.stderr;
      for (const form of [CANARY, encodeURIComponent(CANARY), new URLSearchParams({ p: CANARY }).toString().slice(2), "S3cr3t", "csrf-token-value-123", "csrfcookievalue"]) {
        assert.ok(!all.includes(form), `leaked ${form}: ${all}`);
      }
      // The keychain was read once, for the password, through the named service.
      // A local base reads no Access token.
      const calls = fs.readFileSync(securityLog, "utf8").trim().split("\n");
      assert.deepEqual(calls, ["find-generic-password -s gogocash-preview-check-test -a check@example.com -w"]);
    });
  }
});
