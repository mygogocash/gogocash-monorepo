#!/usr/bin/env node
/**
 * Preview check for merged admin redesign pages (#5307).
 *
 * Signs in to the PREVIEW admin as the dedicated test admin, opens each page
 * (and each named state), waits for the network to settle, takes full-page
 * screenshots at 1280x800 (and 390 wide with --mobile), writes them and a
 * comment.md to a scratch folder, and, unless --dry-run, attaches them to the
 * card with `gh issue comment --attach`.
 *
 * Safety, enforced in code (see preview-check-lib.mjs and the tests):
 * - Production is refused as a base, before the keychain is read; only the
 *   preview admin (https) or a local admin is accepted.
 * - The password comes only from the macOS keychain, through child_process
 *   with no shell. It lives in memory only: never argv, logs, URLs, the page
 *   DOM or a screenshot. Sign-in is the same NextAuth credentials call the
 *   sign-in form makes, sent from a request context, not typed into the page.
 * - No trace, HAR or video is recorded (they would hold the sign-in body), and
 *   Playwright debug logging is switched off for the run.
 * - The browser may not send PUT, PATCH or DELETE, and may not reach a
 *   production host; such requests are aborted and counted.
 * - Every line printed is passed through redact().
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
  RefusalError,
  UsageError,
  WRITE_METHODS,
  buildComment,
  captureProblems,
  ghCommentArgs,
  ghCommentCommand,
  isEmail,
  isProductionHost,
  normalizeHost,
  parseCli,
  redact,
  shotFileName,
  targetUrl,
  usage,
} from "./preview-check-lib.mjs";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "../../../..");
const NAV_TIMEOUT_MS = 45_000;

class SetupError extends Error {}

/** Every secret read this run. redact() cuts them from anything printed. */
const SECRETS = [];

function out(line = "") {
  process.stdout.write(`${redact(line, SECRETS)}\n`);
}
function err(line = "") {
  process.stderr.write(`${redact(line, SECRETS)}\n`);
}

/**
 * `security find-generic-password -s <service> -a <account> -w`, no shell.
 * Nothing from the command's output is ever echoed: on failure only the exit
 * status is reported.
 */
function readKeychain(service, account) {
  let value;
  try {
    value = execFileSync(
      "security",
      ["find-generic-password", "-s", service, "-a", account, "-w"],
      // 60 s leaves time to answer the first-run macOS keychain prompt.
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 },
    );
  } catch (error) {
    const status = typeof error?.status === "number" ? error.status : "unknown";
    return { ok: false, status };
  }
  value = value.replace(/\r?\n$/, "");
  if (!value || /[\r\n\0]/.test(value)) return { ok: false, status: "unusable value" };
  SECRETS.push(value);
  return { ok: true, value };
}

function loadPlaywright() {
  // DEBUG=pw:api would print the sign-in form body. Switch it off for this run.
  if (/pw:/.test(process.env.DEBUG ?? "")) delete process.env.DEBUG;
  delete process.env.PWDEBUG;
  try {
    return require("playwright");
  } catch {
    try {
      return require("@playwright/test");
    } catch {
      throw new SetupError("Playwright is not installed. From the repo root: npm ci");
    }
  }
}

async function launchBrowser(chromium) {
  // System Chrome first (the repo installs no Playwright browsers), then the
  // bundled Chromium if one was installed with `npx playwright install chromium`.
  try {
    return await chromium.launch({ channel: "chrome", headless: true });
  } catch {
    try {
      return await chromium.launch({ headless: true });
    } catch {
      throw new SetupError(
        "No browser to drive: install Google Chrome, or run `npx playwright install chromium`.",
      );
    }
  }
}

function isAccessRedirect(response) {
  const status = response.status();
  if (status < 300 || status >= 400) return false;
  try {
    const location = new URL(response.headers().location ?? "");
    return normalizeHost(location.hostname).endsWith(".cloudflareaccess.com");
  } catch {
    return false;
  }
}

const ACCESS_HELP =
  "Cloudflare Access stopped the request. Store the preview Access service token in the keychain (SKILL.md, one-time setup, step 3).";

/** /env-manifest.json: which build is live. Public path; no session needed. */
async function readManifest(api) {
  const res = await api.get("/env-manifest.json", { maxRedirects: 0, timeout: 20_000 });
  if (isAccessRedirect(res)) throw new SetupError(ACCESS_HELP);
  if (!res.ok()) return null;
  try {
    const body = await res.json();
    return {
      commit: typeof body.commit === "string" ? body.commit : null,
      builtAt: typeof body.builtAt === "string" ? body.builtAt : null,
      apiHost: (() => {
        try {
          return normalizeHost(new URL(body.apiUrl).hostname);
        } catch {
          return null;
        }
      })(),
    };
  } catch {
    return null;
  }
}

/**
 * The sign-in the admin form makes (signInAdmin -> next-auth signIn
 * "credentials", redirect false): GET /api/auth/csrf, then POST the form to
 * /api/auth/callback/credentials with json=true. The session cookie lands in
 * this request context and is handed to the browser as storage state.
 */
async function signIn(api, base, email, password) {
  const csrfRes = await api.get("/api/auth/csrf", { maxRedirects: 0, timeout: 30_000 });
  if (isAccessRedirect(csrfRes)) throw new SetupError(ACCESS_HELP);
  if (!csrfRes.ok()) throw new Error(`GET /api/auth/csrf answered ${csrfRes.status()}`);
  const { csrfToken } = await csrfRes.json();
  if (typeof csrfToken !== "string" || !csrfToken) {
    throw new Error("GET /api/auth/csrf returned no token");
  }
  SECRETS.push(csrfToken);

  const res = await api.post("/api/auth/callback/credentials", {
    form: {
      email,
      password,
      rememberMe: "false",
      redirect: "false",
      csrfToken,
      callbackUrl: `${base.origin}/`,
      json: "true",
    },
    maxRedirects: 0,
    timeout: 45_000,
  });
  if (isAccessRedirect(res)) throw new SetupError(ACCESS_HELP);
  let error = null;
  try {
    const data = await res.json();
    error = data?.url ? new URL(data.url, base.origin).searchParams.get("error") : null;
  } catch {
    error = `HTTP ${res.status()}`;
  }
  if (error === "AdminSignInRateLimited") {
    throw new Error(
      "Sign-in is rate limited. Wait 15 minutes; do not retry in a loop (the API backs the account off).",
    );
  }
  if (error || !res.ok()) {
    throw new Error(
      `Sign-in refused (${String(error ?? res.status()).slice(0, 80)}). Check PREVIEW_ADMIN_EMAIL and the keychain item. Do not retry in a loop.`,
    );
  }

  const sessionRes = await api.get("/api/auth/session", { maxRedirects: 0, timeout: 30_000 });
  const session = sessionRes.ok() ? await sessionRes.json().catch(() => null) : null;
  if (!session?.user) throw new Error("Signed in, but /api/auth/session has no user.");
  return { role: session.user.role ?? null, apiRole: session.user.apiRole ?? null };
}

/** Network rules for every page: Access headers on the admin host only; no writes; no production. */
async function guardContext(context, base, accessHeaders, stats) {
  await context.route("**/*", async (route) => {
    const request = route.request();
    let url;
    try {
      url = new URL(request.url());
    } catch {
      return route.continue();
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return route.continue();
    const where = `${normalizeHost(url.hostname)}${url.pathname}`;
    if (isProductionHost(url.hostname)) {
      stats.blockedProduction.push(`${request.method()} ${where}`);
      return route.abort("blockedbyclient");
    }
    if (WRITE_METHODS.has(request.method()) || url.pathname.startsWith("/api/auth/signout")) {
      stats.blockedWrites.push(`${request.method()} ${where}`);
      return route.abort("blockedbyclient");
    }
    if (accessHeaders && url.host === base.host) {
      return route.continue({ headers: { ...request.headers(), ...accessHeaders } });
    }
    return route.continue();
  });
}

async function settle(page) {
  await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page
    .waitForFunction(() => !document.querySelector('[aria-busy="true"]'), null, { timeout: 10_000 })
    .catch(() => {});
  await page.waitForTimeout(500);
}

async function applyState(page, state) {
  if (!state || state.kind === "query") return;
  if (state.kind === "click") {
    const opts = { name: state.arg, exact: true };
    const control = page
      .getByRole("tab", opts)
      .or(page.getByRole("button", opts))
      .or(page.getByRole("link", opts))
      .first();
    await control.click({ timeout: 10_000 });
  } else if (state.kind === "row") {
    // Kit tables open a row's side panel from a View or Open button in the
    // row; older tables open on a row click.
    const rows = page.locator("table tbody tr, [role='row']:not(:has([role='columnheader']))");
    const row = rows.nth(state.arg - 1);
    const name = /^(view|open|details|show)\b/i;
    const opener = row
      .getByRole("button", { name })
      .or(row.getByRole("link", { name }))
      .first();
    if ((await opener.count()) > 0) await opener.click({ timeout: 10_000 });
    else await row.click({ timeout: 10_000 });
  }
  await settle(page);
}

async function capture({ context, base, route, state, viewport, file, runDir }) {
  const page = await context.newPage();
  const consoleErrors = [];
  let pageErrors = 0;
  const failedCalls = [];
  // Any confirm()/alert() is dismissed: Cancel, never OK.
  page.on("dialog", (dialog) => dialog.dismiss().catch(() => {}));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(redact(message.text(), SECRETS).slice(0, 300));
  });
  page.on("pageerror", () => {
    pageErrors += 1;
  });
  page.on("response", (response) => {
    try {
      const url = new URL(response.url());
      if (url.host === base.host && response.status() >= 400) {
        failedCalls.push(`${response.status()} ${url.pathname}`);
      }
    } catch {
      // ignore unparsable URLs
    }
  });

  let status = null;
  let note = null;
  try {
    const response = await page.goto(targetUrl(base.origin, route, state), {
      waitUntil: "networkidle",
      timeout: NAV_TIMEOUT_MS,
    });
    status = response?.status() ?? null;
  } catch {
    note = "network did not settle before the timeout";
  }
  await settle(page);

  let stateError = null;
  try {
    await applyState(page, state);
  } catch (error) {
    stateError = redact(String(error?.message ?? error).split("\n")[0], SECRETS).slice(0, 160);
  }

  const landed = new URL(page.url());
  const redesignKit = (await page.locator('[class*="ggc-"]').count().catch(() => 0)) > 0;
  // A state may have scrolled the page to reach its control. Sticky bars are
  // drawn where the page is scrolled to, so go back to the top first.
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await page.waitForTimeout(300);
  await page.screenshot({
    path: path.join(runDir, file),
    fullPage: true,
    animations: "disabled",
  });
  await page.close();
  return {
    route,
    state: state?.name ?? "default",
    width: viewport.width,
    file,
    status,
    landedPath: landed.pathname,
    redesignKit,
    consoleErrors,
    pageErrors,
    failedCalls,
    stateError,
    note,
  };
}

function defaultRunDir(card) {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
  return path.join(REPO_ROOT, ".verify-evidence", "preview-check", `${stamp}${card ? `-card${card}` : ""}`);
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

  const password = readKeychain(opts.keychainService, email);
  if (!password.ok) {
    throw new SetupError(
      `No usable keychain item for service "${opts.keychainService}" and the PREVIEW_ADMIN_EMAIL account (security: ${password.status}). See SKILL.md, one-time setup.`,
    );
  }

  let accessHeaders = null;
  if (base.kind === "preview") {
    const id = readKeychain(ACCESS_KEYCHAIN_SERVICE, "client-id");
    const secret = readKeychain(ACCESS_KEYCHAIN_SERVICE, "client-secret");
    if (id.ok && secret.ok) {
      accessHeaders = { "CF-Access-Client-Id": id.value, "CF-Access-Client-Secret": secret.value };
    } else {
      err("No Cloudflare Access service token in the keychain; the preview admin will likely refuse the run.");
    }
  }

  const runDir = path.resolve(opts.out ?? defaultRunDir(opts.card));
  fs.mkdirSync(runDir, { recursive: true });
  const startedAt = new Date().toISOString();

  const { chromium, request } = loadPlaywright();
  const api = await request.newContext({
    baseURL: base.origin,
    extraHTTPHeaders: accessHeaders ?? undefined,
  });
  let manifest;
  let who;
  let storageState;
  try {
    manifest = await readManifest(api);
    if (manifest?.apiHost && isProductionHost(manifest.apiHost)) {
      throw new RefusalError(
        `REFUSED: this admin build calls the production API (${manifest.apiHost}). Not browsing it.`,
      );
    }
    who = await signIn(api, base, email, password.value);
    storageState = await api.storageState();
  } finally {
    await api.dispose();
  }
  out(`Signed in to ${base.origin} as the test admin (role ${who.role ?? "unknown"}).`);
  if (manifest?.commit) out(`Live build: ${manifest.commit}${manifest.builtAt ? `, built ${manifest.builtAt}` : ""}.`);
  if (base.kind === "preview" && who.role && who.role !== "viewer") {
    err(`Warning: the test admin's role is ${who.role}; the skill expects Viewer.`);
  }

  const stats = { blockedWrites: [], blockedProduction: [] };
  const results = [];
  const browser = await launchBrowser(chromium);
  try {
    let index = 0;
    for (const viewport of opts.viewports) {
      const context = await browser.newContext({
        viewport,
        deviceScaleFactor: 1,
        storageState,
        serviceWorkers: "block",
      });
      await guardContext(context, base, accessHeaders, stats);
      for (const route of opts.pages) {
        for (const state of [null, ...opts.states]) {
          index += 1;
          const file = shotFileName(index, route, state?.name, viewport.width);
          const result = await capture({ context, base, route, state, viewport, file, runDir });
          results.push(result);
          const problems = captureProblems(result);
          out(
            `${String(index).padStart(2, "0")} ${route} [${result.state}] ${viewport.width}px -> ${result.landedPath} ${result.status ?? "-"} kit=${result.redesignKit ? "yes" : "no"}${problems.length ? ` FLAGS: ${problems.join("; ")}` : ""}`,
          );
        }
      }
      await context.close();
    }
  } finally {
    await browser.close();
  }

  const comment = buildComment({
    base,
    manifest,
    role: who.role,
    startedAt,
    results,
    verdict: opts.verdict,
    note: opts.note,
    blockedWrites: stats.blockedWrites,
    blockedProduction: stats.blockedProduction,
  });
  fs.writeFileSync(path.join(runDir, "comment.md"), redact(comment, SECRETS), "utf8");
  fs.writeFileSync(
    path.join(runDir, "report.json"),
    redact(JSON.stringify({ base, manifest, role: who.role, startedAt, results, ...stats }, null, 2), SECRETS),
    "utf8",
  );
  out(`Screenshots and comment.md: ${runDir}`);
  if (stats.blockedProduction.length) {
    err(`Blocked ${stats.blockedProduction.length} request(s) to production: ${stats.blockedProduction.slice(0, 5).join(", ")}`);
  }

  const files = results.map((r) => r.file);
  if (opts.dryRun) {
    out("Dry run: nothing posted. To post this run:");
    out(ghCommentCommand({ runDir, card: opts.card, repo: opts.repo, files }));
    return stats.blockedProduction.length ? 1 : 0;
  }

  const posted = spawnSync("gh", ghCommentArgs({ card: opts.card, repo: opts.repo, files }), {
    cwd: runDir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 300_000,
  });
  if (posted.status !== 0) {
    err(`gh issue comment failed (exit ${posted.status}): ${(posted.stderr ?? "").trim().slice(0, 400)}`);
    err("To retry by hand:");
    err(ghCommentCommand({ runDir, card: opts.card, repo: opts.repo, files }));
    return 1;
  }
  out(`Posted to #${opts.card}: ${(posted.stdout ?? "").trim()}`);
  return stats.blockedProduction.length ? 1 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    // eslint-disable-next-line no-control-regex
    const message = redact(String(error?.message ?? error), SECRETS).replace(/\x1b\[[0-9;]*m/g, "");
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
