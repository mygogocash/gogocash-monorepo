#!/usr/bin/env node
/**
 * Preview check for merged admin redesign pages (#5307).
 *
 * Capture: signs in to the PREVIEW admin as the dedicated Viewer test admin,
 * opens each page (and each named state), waits for the network to settle,
 * masks personal data, takes full-page screenshots at 1280x800 (or the
 * --widths list, and 390 wide with --mobile; again in the dark theme with
 * --dark), and writes them with report.json and comment.md to a run folder. A capture never posts.
 *
 * Post: `--post <run folder> --card <n>` posts the folder the agent checked,
 * exactly as captured, to mygogocash/gogocash-monorepo. No browser, no sign-in.
 *
 * Safety, enforced in code (preview-check-lib.mjs, preview-check-browser.mjs,
 * and the tests next to them):
 * - Every debug, logging or remote-browser variable (DEBUG, DEBUG_FILE,
 *   PWDEBUG, NODE_DEBUG, PW_*, SELENIUM_*) is deleted before Playwright loads.
 * - Production is refused as a base before the keychain is read; only the
 *   preview admin (https) or a local admin is accepted. On preview the build's
 *   /env-manifest.json must name the preview API before the password is read.
 *   A local base must use a -localtest keychain item.
 * - The password comes only from /usr/bin/security, with no shell. Every
 *   credential (password, Access token, session) stays in Node; Chrome holds
 *   none and cannot resolve the admin host or production.
 * - The session must be exactly the Viewer role (UI and API), or the run signs
 *   out and stops. The run signs out at the end, and on a crash.
 * - The browser may send only GET, HEAD, OPTIONS and a short list of read-only
 *   POSTs; dialogs are cancelled.
 * - Any blocked production request or write, or a failed mask, fails the run,
 *   and --post refuses such a folder.
 * - Every printed line is redacted first and cut after.
 *
 * Usage: see `--help`, or SKILL.md next to this folder.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import {
  ACCESS_KEYCHAIN_SERVICE,
  REPO,
  REPORT_SCHEMA,
  REPORT_TOOL,
  REQUIRED_ROLE,
  RefusalError,
  UsageError,
  buildComment,
  captureProblems,
  ghCommentArgs,
  isEmail,
  parseCli,
  postCommand,
  postDecision,
  safeLine,
  scrubDebugEnv,
  securityBinary,
  shotFileName,
  targetUrl,
  usage,
  makeAdminApi,
  validateManifest,
  validateRunReport,
} from "./preview-check-lib.mjs";
import {
  SetupError,
  applyTheme,
  capture,
  guardContext,
  launchBrowser,
  readManifest,
  signIn,
  signOut,
} from "./preview-check-browser.mjs";

// Before anything can load Playwright: its debug loggers write the sign-in
// form, headers and cookies straight to stderr or DEBUG_FILE, past redact(),
// and SELENIUM_REMOTE_URL would drive a browser on another machine.
scrubDebugEnv(process.env);

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../../..");

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function sha256File(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** Every secret read this run. Everything printed is redacted against them. */
const SECRETS = [];
/** Set once sign-in is attempted: a crash still signs the session out. */
let cleanupOnCrash = null;

function out(line = "") {
  process.stdout.write(`${safeLine(line, SECRETS, 4000)}\n`);
}
function err(line = "") {
  process.stderr.write(`${safeLine(line, SECRETS, 4000)}\n`);
}

let crashing = false;
async function fatal(error) {
  if (crashing) return;
  crashing = true;
  err(`preview-check failed: ${String(error?.stack ?? error).split("\n").slice(0, 6).join("\n")}`);
  if (cleanupOnCrash) {
    await Promise.race([cleanupOnCrash().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 15_000))]);
  }
  process.exit(1);
}
process.on("uncaughtException", fatal);
process.on("unhandledRejection", fatal);

/**
 * `/usr/bin/security find-generic-password -s <service> -a <account> -w`,
 * no shell. Tests may swap the binary through PREVIEW_CHECK_SECURITY_BIN, and
 * only for a local base. Nothing from the command is echoed: on failure only
 * the exit status is reported.
 */
function readKeychain(base, service, account) {
  const bin = securityBinary(base);
  let value;
  try {
    value = execFileSync(bin, ["find-generic-password", "-s", service, "-a", account, "-w"], {
      encoding: "utf8",
      // 60 s leaves time to answer the macOS keychain prompt (items made with -T "").
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 60_000,
    });
  } catch (error) {
    const status = typeof error?.status === "number" ? error.status : "unknown";
    return { ok: false, status };
  }
  value = value.replace(/\r?\n$/, "");
  if (!value || /[\r\n\0]/.test(value)) return { ok: false, status: "unusable value" };
  SECRETS.push(value);
  return { ok: true, value };
}

/** The repo's listed dev dependency, @playwright/test (it exports chromium and request). */
function loadPlaywright() {
  try {
    return require("@playwright/test");
  } catch {
    throw new SetupError("Playwright is not installed. From the repo root: npm ci");
  }
}

function defaultRunDir(card) {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
  return path.join(REPO_ROOT, ".verify-evidence", "preview-check", `${stamp}${card ? `-card${card}` : ""}`);
}

/** Screenshots may go only to a private repo. */
function assertRepoPrivate() {
  const res = spawnSync("gh", ["repo", "view", REPO, "--json", "visibility", "--jq", ".visibility"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 60_000,
  });
  const visibility = (res.stdout ?? "").trim();
  if (res.status !== 0 || visibility !== "PRIVATE") {
    throw new RefusalError(`REFUSED: ${REPO} is not confirmed private (${visibility || "unknown"}); not posting screenshots.`);
  }
}

async function runCapture(opts) {
  const { base } = opts;
  const email = (process.env.PREVIEW_ADMIN_EMAIL ?? "").trim();
  if (!isEmail(email)) {
    throw new SetupError("Set PREVIEW_ADMIN_EMAIL to the test admin's email (SKILL.md, one-time setup).");
  }

  // A run folder holds one capture, so --post can trust that what it posts is
  // what the agent checked. Refused before the keychain is read.
  const runDir = path.resolve(opts.out ?? defaultRunDir(opts.card));
  if (fs.existsSync(runDir) && (!fs.lstatSync(runDir).isDirectory() || fs.readdirSync(runDir).length > 0)) {
    throw new RefusalError(`REFUSED: the run folder ${runDir} is not empty; capture into a new folder.`);
  }

  let accessHeaders = null;
  if (base.kind === "preview") {
    const id = readKeychain(base, ACCESS_KEYCHAIN_SERVICE, "client-id");
    const secret = readKeychain(base, ACCESS_KEYCHAIN_SERVICE, "client-secret");
    if (!id.ok || !secret.ok) {
      throw new SetupError("No Cloudflare Access service token in the keychain (SKILL.md, one-time setup, step 3).");
    }
    accessHeaders = { "CF-Access-Client-Id": id.value, "CF-Access-Client-Secret": secret.value };
  }

  const { chromium, request } = loadPlaywright();
  // Every credential lives here, in Node: the session cookie and any Access
  // cookie in this context's jar, and the Access token, which makeAdminApi()
  // attaches per request, only to https on the exact admin origin. The wrapper
  // refuses every other origin, scheme or port before a byte is sent.
  const api = makeAdminApi(await request.newContext({ baseURL: base.origin }), base, accessHeaders);

  const stats = { blockedWrites: [], blockedProduction: [], blockedInsecure: [], blockedOther: [], allowedPosts: [] };
  const results = [];
  const startedAt = new Date().toISOString();
  let manifest = null;
  let who = null;
  let signInAttempted = false;
  let browser = null;
  try {
    // The build must name the preview API before the password is even read.
    manifest = await readManifest(api);
    validateManifest(manifest, base.kind);

    const password = readKeychain(base, opts.keychainService, email);
    if (!password.ok) {
      throw new SetupError(
        `No usable keychain item for service "${opts.keychainService}" and the PREVIEW_ADMIN_EMAIL account (security: ${password.status}). See SKILL.md, one-time setup.`,
      );
    }
    // Sign out whenever sign-in was attempted, a crash included: a session may
    // exist even if a later step fails. Signing out with no session is harmless.
    signInAttempted = true;
    cleanupOnCrash = async () => {
      await browser?.close().catch(() => {});
      await signOut(api, base);
    };
    who = await signIn(api, base, email, password.value, SECRETS);
    if (who.role !== REQUIRED_ROLE || who.apiRole !== REQUIRED_ROLE) {
      throw new RefusalError(
        `REFUSED: the test admin's role is ${who.role ?? "none"} (API role ${who.apiRole ?? "none"}). The check runs only as ${REQUIRED_ROLE}; signed out.`,
      );
    }
    out(`Signed in to ${base.origin} as the test admin (role ${who.role}).`);
    if (manifest?.commit) out(`Live build: ${manifest.commit}${manifest.builtAt ? `, built ${manifest.builtAt}` : ""}.`);

    fs.mkdirSync(runDir, { recursive: true });
    browser = await launchBrowser(chromium, { adminHost: base.host });
    let index = 0;
    for (const viewport of opts.viewports) {
      for (const theme of opts.themes) {
        // No storage state: Chrome holds no cookie. Admin-host requests are
        // served from `api`, which holds the session.
        const context = await browser.newContext({
          viewport,
          deviceScaleFactor: 1,
          serviceWorkers: "block",
          colorScheme: theme,
        });
        await guardContext(context, { base, api, stats });
        await applyTheme(context, base, theme);
        for (const route of opts.pages) {
          for (const state of [null, ...opts.states]) {
            index += 1;
            const file = shotFileName(index, route, state?.name, viewport.width, theme);
            const result = await capture({
              context,
              base,
              url: targetUrl(base.origin, route, state),
              routeLabel: route,
              state,
              viewport,
              theme,
              path: path.join(runDir, file),
              secrets: SECRETS,
            });
            result.file = result.written ? file : null;
            // The hash ties the checked screenshot to the one --post may attach.
            result.sha256 = result.written ? sha256File(path.join(runDir, file)) : null;
            delete result.written;
            results.push(result);
            const problems = captureProblems(result);
            out(
              `${String(index).padStart(2, "0")} ${route} [${result.state}] ${viewport.width}px ${theme} -> ${result.landedPath} ${result.status ?? "-"} kit=${result.redesignKit ? "yes" : "no"} masked=${result.masked}${problems.length ? ` FLAGS: ${problems.join("; ")}` : ""}`,
            );
          }
        }
        await context.close();
      }
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (signInAttempted) {
      const ended = await signOut(api, base);
      out(`Signed out: API session ${ended.api}, NextAuth ${ended.nextAuth}.`);
    }
    cleanupOnCrash = null;
    await api.dispose().catch(() => {});
  }

  const report = {
    tool: REPORT_TOOL,
    schema: REPORT_SCHEMA,
    base,
    manifest,
    role: who?.role ?? null,
    startedAt,
    results,
    ...stats,
  };
  fs.writeFileSync(path.join(runDir, "report.json"), safeLine(JSON.stringify(report, null, 2), SECRETS, 1_000_000), "utf8");
  fs.writeFileSync(
    path.join(runDir, "comment.md"),
    safeLine(buildComment({ ...report, verdict: null, note: null }), SECRETS, 200_000),
    "utf8",
  );
  out(`Run folder: ${runDir}`);

  const decision = postDecision(report);
  if (!decision.ok) {
    err(`FAIL: ${decision.reason}. This folder cannot be posted.`);
    for (const label of [...stats.blockedProduction, ...stats.blockedInsecure, ...stats.blockedWrites].slice(0, 10)) {
      err(`  blocked: ${label}`);
    }
    return 1;
  }
  out("Nothing was posted. Check every screenshot (personal data first), then post this exact folder:");
  out(postCommand({ runDir, card: opts.card }));
  return 0;
}

/** Posts a checked run folder as it is. No browser, no keychain, no sign-in. */
function runPost(opts) {
  const runDir = path.resolve(opts.runDir);
  let report;
  try {
    report = JSON.parse(fs.readFileSync(path.join(runDir, "report.json"), "utf8"));
  } catch {
    throw new RefusalError(`REFUSED: ${runDir} has no readable report.json.`);
  }
  validateRunReport(report, (file) => {
    const full = path.join(runDir, file);
    if (path.dirname(full) !== runDir) return { kind: "other", png: false, sha256: null };
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch {
      return { kind: "missing", png: false, sha256: null };
    }
    if (stat.isSymbolicLink()) return { kind: "symlink", png: false, sha256: null };
    if (!stat.isFile()) return { kind: "other", png: false, sha256: null };
    const bytes = fs.readFileSync(full);
    return {
      kind: "file",
      png: bytes.length > PNG_SIGNATURE.length && bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE),
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  });
  const decision = postDecision(report);
  if (!decision.ok) {
    err(`FAIL: ${decision.reason}. Nothing posted.`);
    return 1;
  }
  fs.writeFileSync(
    path.join(runDir, "comment.md"),
    safeLine(buildComment({ ...report, verdict: opts.verdict, note: opts.note }), SECRETS, 200_000),
    "utf8",
  );
  assertRepoPrivate();
  const files = report.results.map((r) => r.file);
  const posted = spawnSync("gh", ghCommentArgs({ card: opts.card, files }), {
    cwd: runDir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 300_000,
  });
  if (posted.status !== 0) {
    err(`gh issue comment failed (exit ${posted.status}): ${safeLine((posted.stderr ?? "").trim(), SECRETS, 400)}`);
    return 1;
  }
  out(`Posted to #${opts.card}: ${(posted.stdout ?? "").trim()}`);
  return 0;
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  if (opts.help) {
    out(usage());
    return 0;
  }
  return opts.mode === "post" ? runPost(opts) : runCapture(opts);
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    const message = safeLine(String(error?.message ?? error), SECRETS, 2000);
    if (error instanceof RefusalError) {
      err(message);
      process.exitCode = 2;
    } else if (error instanceof UsageError) {
      err(message);
      err("");
      err(usage());
      process.exitCode = 2;
    } else if (error instanceof SetupError) {
      err(message);
      process.exitCode = 3;
    } else {
      err(`preview-check failed: ${message.split("\n").slice(0, 6).join("\n")}`);
      process.exitCode = 1;
    }
  });
