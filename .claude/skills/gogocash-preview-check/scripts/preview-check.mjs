#!/usr/bin/env node
/**
 * Preview check for merged admin redesign pages (#5307).
 *
 * Signs in to the PREVIEW admin as the dedicated Viewer test admin, opens each
 * page (and each named state), waits for the network to settle, masks personal
 * data, takes full-page screenshots at 1280x800 (and 390 wide with --mobile),
 * writes them and a comment.md to a scratch folder, and, unless --dry-run,
 * attaches them to the card in mygogocash/gogocash-monorepo.
 *
 * Safety, enforced in code (preview-check-lib.mjs, preview-check-browser.mjs,
 * and the tests next to them):
 * - Every debug or logging variable (DEBUG, DEBUG_FILE, PWDEBUG, NODE_DEBUG,
 *   PW_*) is deleted before Playwright can load, so nothing logs the sign-in.
 * - Production is refused as a base before the keychain is read; only the
 *   preview admin (https) or a local admin is accepted. On preview the build's
 *   /env-manifest.json must name the preview API before the password is read.
 * - The password comes only from /usr/bin/security, with no shell, and lives
 *   in memory only. The Access service token never enters Chrome.
 * - The session must be the Viewer role, or the run signs out and stops.
 * - Chrome cannot resolve a production host; the browser may send only GET,
 *   HEAD, OPTIONS and a short list of read-only POSTs; dialogs are cancelled.
 * - A run with any blocked production request or write posts nothing.
 * - Every printed line is redacted first and cut after.
 *
 * Usage: see `--help`, or SKILL.md next to this folder.
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import {
  ACCESS_KEYCHAIN_SERVICE,
  REPO,
  REQUIRED_ROLE,
  RefusalError,
  UsageError,
  buildComment,
  captureProblems,
  ghCommentArgs,
  ghCommentCommand,
  isEmail,
  parseCli,
  postDecision,
  safeLine,
  scrubDebugEnv,
  securityBinary,
  shotFileName,
  targetUrl,
  usage,
  validateManifest,
} from "./preview-check-lib.mjs";
import {
  SetupError,
  capture,
  guardContext,
  launchBrowser,
  readManifest,
  signIn,
  signOut,
} from "./preview-check-browser.mjs";

// Before anything can load Playwright: its debug loggers write the sign-in
// form, headers and cookies straight to stderr or DEBUG_FILE, past redact().
scrubDebugEnv(process.env);

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../../..");

/** Every secret read this run. Everything printed is redacted against them. */
const SECRETS = [];

function out(line = "") {
  process.stdout.write(`${safeLine(line, SECRETS, 4000)}\n`);
}
function err(line = "") {
  process.stderr.write(`${safeLine(line, SECRETS, 4000)}\n`);
}

function fatal(error) {
  err(`preview-check failed: ${String(error?.stack ?? error).split("\n").slice(0, 6).join("\n")}`);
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
      // 60 s leaves time to answer the first-run macOS keychain prompt.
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

async function main() {
  const opts = parseCli(process.argv.slice(2));
  if (opts.help) {
    out(usage());
    return 0;
  }
  const { base } = opts;

  const email = (process.env.PREVIEW_ADMIN_EMAIL ?? "").trim();
  if (!isEmail(email)) {
    throw new SetupError("Set PREVIEW_ADMIN_EMAIL to the test admin's email (SKILL.md, one-time setup).");
  }

  let accessHeaders = null;
  if (base.kind === "preview") {
    const id = readKeychain(base, ACCESS_KEYCHAIN_SERVICE, "client-id");
    const secret = readKeychain(base, ACCESS_KEYCHAIN_SERVICE, "client-secret");
    if (!id.ok || !secret.ok) {
      throw new SetupError(
        "No Cloudflare Access service token in the keychain (SKILL.md, one-time setup, step 3).",
      );
    }
    accessHeaders = { "CF-Access-Client-Id": id.value, "CF-Access-Client-Secret": secret.value };
  }

  const { chromium, request } = loadPlaywright();
  // The only place the Access token is sent from: Node, origin-bound, and
  // every call below uses maxRedirects 0.
  const api = await request.newContext({
    baseURL: base.origin,
    extraHTTPHeaders: accessHeaders ?? undefined,
  });

  const stats = { blockedWrites: [], blockedProduction: [], allowedPosts: [] };
  const results = [];
  const startedAt = new Date().toISOString();
  const runDir = path.resolve(opts.out ?? defaultRunDir(opts.card));
  let manifest = null;
  let who = null;
  let signedIn = false;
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
    // Sign out whenever sign-in was attempted: a session may exist even if a
    // later step of signIn() fails. Signing out with no session is harmless.
    signedIn = true;
    who = await signIn(api, base, email, password.value, SECRETS);
    if (who.role !== REQUIRED_ROLE || (who.apiRole !== null && who.apiRole !== REQUIRED_ROLE)) {
      throw new RefusalError(
        `REFUSED: the test admin's role is ${who.role ?? "unknown"}${who.apiRole ? ` (API ${who.apiRole})` : ""}. The check runs only as ${REQUIRED_ROLE}; signed out.`,
      );
    }
    out(`Signed in to ${base.origin} as the test admin (role ${who.role}).`);
    if (manifest?.commit) out(`Live build: ${manifest.commit}${manifest.builtAt ? `, built ${manifest.builtAt}` : ""}.`);
    const storageState = await api.storageState();

    fs.mkdirSync(runDir, { recursive: true });
    browser = await launchBrowser(chromium);
    let index = 0;
    for (const viewport of opts.viewports) {
      const context = await browser.newContext({
        viewport,
        deviceScaleFactor: 1,
        storageState,
        serviceWorkers: "block",
      });
      await guardContext(context, { base, accessHeaders, stats });
      for (const route of opts.pages) {
        for (const state of [null, ...opts.states]) {
          index += 1;
          const file = shotFileName(index, route, state?.name, viewport.width);
          const result = await capture({
            context,
            base,
            url: targetUrl(base.origin, route, state),
            routeLabel: route,
            state,
            viewport,
            path: path.join(runDir, file),
            secrets: SECRETS,
          });
          result.file = file;
          results.push(result);
          const problems = captureProblems(result);
          out(
            `${String(index).padStart(2, "0")} ${route} [${result.state}] ${viewport.width}px -> ${result.landedPath} ${result.status ?? "-"} kit=${result.redesignKit ? "yes" : "no"} masked=${result.masked}${problems.length ? ` FLAGS: ${problems.join("; ")}` : ""}`,
          );
        }
      }
      await context.close();
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    if (signedIn) {
      const ended = await signOut(api, base);
      out(`Signed out: API session ${ended.api}, NextAuth ${ended.nextAuth}.`);
    }
    await api.dispose().catch(() => {});
  }

  const comment = buildComment({
    base,
    manifest,
    role: who?.role,
    startedAt,
    results,
    verdict: opts.verdict,
    note: opts.note,
    ...stats,
  });
  fs.writeFileSync(path.join(runDir, "comment.md"), safeLine(comment, SECRETS, 200_000), "utf8");
  fs.writeFileSync(
    path.join(runDir, "report.json"),
    safeLine(JSON.stringify({ base, manifest, role: who?.role, startedAt, results, ...stats }, null, 2), SECRETS, 1_000_000),
    "utf8",
  );
  out(`Screenshots and comment.md: ${runDir}`);

  const decision = postDecision(stats);
  if (!decision.ok) {
    err(`FAIL: ${decision.reason}. Nothing posted.`);
    for (const label of [...stats.blockedProduction, ...stats.blockedWrites].slice(0, 10)) err(`  blocked: ${label}`);
    return 1;
  }

  const files = results.map((r) => r.file);
  if (opts.dryRun) {
    out("Dry run: nothing posted. To post this run:");
    out(ghCommentCommand({ runDir, card: opts.card, files }));
    return 0;
  }

  assertRepoPrivate();
  const posted = spawnSync("gh", ghCommentArgs({ card: opts.card, files }), {
    cwd: runDir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 300_000,
  });
  if (posted.status !== 0) {
    err(`gh issue comment failed (exit ${posted.status}): ${safeLine((posted.stderr ?? "").trim(), SECRETS, 400)}`);
    err("To retry by hand:");
    err(ghCommentCommand({ runDir, card: opts.card, files }));
    return 1;
  }
  out(`Posted to #${opts.card}: ${(posted.stdout ?? "").trim()}`);
  return 0;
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
