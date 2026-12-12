#!/usr/bin/env node
/**
 * Sign the dedicated preview test member in on the customer PREVIEW, capture
 * signed-in screens, and sign out (item 121, for Pixel).
 *
 *   node .claude/skills/gogocash-preview-check/scripts/preview-member-capture.mjs \
 *     --out ./member-shots [--page / --page /wallet ...] [--width 430]
 *
 * Rules (all enforced here, none optional):
 * - Preview only: the base is exactly https://preview.gogocash.co, the web
 *   build must call https://api-preview.gogocash.co, the API must report the
 *   preview environment and an isolated staging Firebase. Anything else
 *   refuses BEFORE the keychain is read. There is no --base flag.
 * - The browser's own Firebase key is bound to staging too. The password goes
 *   to Firebase before it reaches the preview API, so every request to Firebase
 *   Auth is held until its Web API key resolves, through Firebase's public
 *   project-config answer, to the staging project. A key that is another
 *   project's, or cannot be resolved, aborts the request.
 * - Playwright's debug and remote-browser settings (DEBUG, DEBUG_FILE, PW_*,
 *   SELENIUM_*, ...) are removed from the environment before anything else:
 *   its debug log writes a fill() value in clear, so a shell that exported
 *   DEBUG=pw:api would put the password in a file or on stderr.
 * - The member login, PREVIEW_MEMBER_EMAIL included, must be on a domain
 *   reserved for tests (example.com, a .test name, ...). The screens are not
 *   masked, so the run signs in only as a member no real person owns.
 * - The password is read from the login keychain inside this process
 *   (service gogocash-preview-test-member, account = the member email) and goes
 *   only into the sign-in form. Never argv, logs, files, URLs or screenshots.
 * - Requests the page makes to production hosts are aborted in the browser, and
 *   so is every write to the preview API except the terms sheet, the sign-in,
 *   its token refresh and three balance-read POSTs (ALLOWED_API_WRITES).
 *   Chrome's resolver refuses the same production hosts (memberChromeArgs), so
 *   what the route guard cannot see, such as a redirect hop, fails there.
 * - The member login and the password are typed only into a form whose own
 *   document is exactly on https://preview.gogocash.co, checked in the same
 *   step as the typing (typeOnPreview).
 * - The terms sheet and the sign-in are the changes it makes: the sign-in (and
 *   a token refresh, if one is sent) opens a session for the member and links
 *   this fresh browser's consent id to the member on the server. It then
 *   looks, and signs out.
 * - --out must be new or empty. Screens are written to a staging directory
 *   beside it and moved into place only after sign-out is proven, so a failed
 *   run leaves nothing partial and two runs never mix.
 *
 * Needs Playwright from the repo's node_modules and a Chromium/Chrome.
 * Behind a TLS-inspecting proxy, run with NODE_USE_ENV_PROXY=1.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  DEFAULT_MEMBER_EMAIL,
  KEYCHAIN_SERVICE,
  LOADING_WAIT_MS,
  PREVIEW_API_ORIGIN,
  RefusedError,
  assertDistinctShots,
  assertMemberEmail,
  assertPagePath,
  assertPreviewBase,
  assertPreviewFacts,
  launchMemberBrowser,
  makeRouteHandler,
  safeLine,
  shotName,
  typeOnPreview,
  waitForLoadingToEnd,
} from "./preview-member-lib.mjs";
import { scrubDebugEnv } from "./preview-check-lib.mjs";

// Before anything can load Playwright or read the keychain. Its debug loggers
// write a fill() value, headers and cookies straight to stderr or DEBUG_FILE,
// past safeLine(), and SELENIUM_REMOTE_URL would drive a browser on another
// machine. The names removed are printed at the start of main().
const removedDebugEnv = scrubDebugEnv(process.env);

const SIGN_IN_TAB = "เข้าสู่ระบบ";
const USE_EMAIL = "ใช้อีเมลแทน";
const ACCEPT_COOKIES = "ยอมรับคุกกี้ทั้งหมด";
const LOG_OUT = "ออกจากระบบ";
const ACCEPT_ALL = "ยอมรับทั้งหมด";
const ACCEPT_AND_SIGN_IN = "ยอมรับและเข้าสู่ระบบ";

const { values } = parseArgs({
  options: {
    out: { type: "string" },
    page: { type: "string", multiple: true },
    width: { type: "string", default: "430" },
    height: { type: "string", default: "932" },
  },
});

let secret = "";
const say = (m) => console.log(`[preview-member] ${safeLine(m, [secret])}`);
const debug = process.env.PREVIEW_MEMBER_DEBUG === "1";

async function getJson(url) {
  const res = await fetch(url, { redirect: "error" });
  if (!res.ok) throw new RefusedError(`${new URL(url).pathname} answered ${res.status}`);
  return res.json();
}

/**
 * Firebase's own public answer for a Web API key: which project it belongs to.
 * The endpoint wants the preview page as Referer, like the browser sends.
 */
async function projectConfigFor(key, base) {
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/projects?key=${encodeURIComponent(key)}`, {
    headers: { Referer: `${base}/` },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`project config answered ${res.status}`);
  return res.json();
}

/** Read the password in-process. `execFile`, no shell, never echoed. */
function readPassword(email) {
  try {
    return execFileSync(
      "/usr/bin/security",
      ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", email, "-w"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).replace(/\r?\n$/, "");
  } catch {
    throw new RefusedError(`no keychain item for service ${KEYCHAIN_SERVICE}`);
  }
}

/** `--out` must be absent or empty, so one run's screens never mix with another's. */
function assertFreshOutDir(out) {
  let entries;
  try {
    entries = readdirSync(out);
  } catch (err) {
    if (err?.code === "ENOENT") return;
    throw new RefusedError("--out is not a directory this run can use");
  }
  if (entries.length > 0) {
    throw new RefusedError("--out already holds files; use a new or empty directory so runs never mix");
  }
}

/**
 * Open the browser, sign in, save one screenshot per page into `stage`, sign
 * out and prove it. Returns the file names saved.
 */
async function capture({ base, email, width, height, pages, stage }) {
  const shots = [];
  const { chromium } = createRequire(new URL("../../../../package.json", import.meta.url))("playwright");
  // Chrome's resolver refuses every production host, so a redirect hop or
  // anything else the route guard below cannot see fails to resolve.
  const browser = await launchMemberBrowser(chromium);
  try {
    const ctx = await browser.newContext({ viewport: { width, height } });
    // Production hosts and non-allowlisted writes are aborted. A request that
    // would reach Firebase Auth waits for its key's project: the password
    // travels in one of these, so it goes only to a key confirmed as staging's.
    const gate = makeRouteHandler({ projectConfigFor: (key) => projectConfigFor(key, base), say });
    await ctx.route("**/*", gate.handler);
    const page = await ctx.newPage();
    // API calls that fail while a screen is captured. The screenshot is still
    // saved (it is what the member sees), but the run says so, so an error
    // screen is not mistaken for the design.
    let failedCalls = new Set();
    page.on("response", (r) => {
      const { origin, pathname } = new URL(r.url());
      if (origin === PREVIEW_API_ORIGIN && r.status() >= 400) {
        failedCalls.add(`${r.request().method()} ${pathname} ${r.status()}`);
      }
    });
    if (debug) {
      page.on("requestfailed", (r) => say(`failed ${r.method()} ${new URL(r.url()).host}${new URL(r.url()).pathname} ${r.failure()?.errorText}`));
    }

    await page.goto(`${base}/login`, { waitUntil: "networkidle", timeout: 60_000 });
    await page.getByText(ACCEPT_COOKIES).click({ timeout: 5_000 }).catch(() => {});
    await page.getByText(SIGN_IN_TAB, { exact: true }).first().click();
    await page.getByText(USE_EMAIL).click();
    await typeOnPreview(page, "input[type=email]", email, "member login");
    // The password is typed only once every Firebase request so far has been
    // confirmed as staging's. The route above still holds back any later one.
    if (gate.refusal()) throw new RefusedError(`the password was not typed: ${gate.refusal()}`);
    // And only into a form on the preview origin, checked as it is typed: a
    // redirect that left the preview gets nothing.
    await typeOnPreview(page, "input[type=password]", secret, "password");
    // Listen before the click: the answer arrives after the consent sheet, so
    // reading a status right after the click would race it and refuse a good
    // sign-in. A timeout resolves to null here and is refused below.
    const logInAnswer = page
      .waitForResponse((r) => r.request().method() === "POST" && r.url() === `${PREVIEW_API_ORIGIN}/auth/log-in`, { timeout: 45_000 })
      .catch(() => null);
    await page.getByRole("button", { name: SIGN_IN_TAB, exact: true }).click();
    // A fresh browser profile is asked to accept the terms and the age
    // attestation again before it signs in.
    await page.getByText(ACCEPT_ALL, { exact: true }).click({ timeout: 10_000 }).catch(() => {});
    await page.getByText(ACCEPT_AND_SIGN_IN, { exact: true }).click({ timeout: 5_000 }).catch(() => {});
    const logInStatus = (await logInAnswer)?.status();
    if (logInStatus !== 201) {
      if (debug) await page.screenshot({ path: join(stage, "debug-sign-in-failed.png") });
      throw new RefusedError(
        gate.refusal()
          ? `sign-in refused: ${gate.refusal()}`
          : `sign-in refused (POST /auth/log-in -> ${logInStatus ?? "none"}); not retrying`,
      );
    }
    // The API said yes; the app must also have stored the session and left
    // /login. If it did not, saved screens would be logged-out ones.
    await page
      .waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 30_000 })
      .catch(() => {
        throw new RefusedError("the app did not finish signing in; no screenshots taken");
      });
    say("signed in");

    for (const path of pages) {
      failedCalls = new Set();
      await page.goto(`${base}${path}`, { waitUntil: "networkidle", timeout: 60_000 });
      await page.waitForTimeout(2_000);
      // A screen still drawing its loading skeleton is not worth saving. Give
      // the app's own loading indicator time to go; a slow preview API can
      // outlast the fixed wait above. A screen that never settles is saved
      // anyway, with a warning below.
      const settled = await waitForLoadingToEnd(page);
      if (settled) await page.waitForTimeout(300);
      // A logged-out screen is never kept as a member screen.
      if (new URL(page.url()).pathname.startsWith("/login")) {
        throw new RefusedError(`${path} sent the member to /login: the session is gone, so nothing is kept`);
      }
      const name = shotName(path);
      await page.screenshot({ path: join(stage, name) });
      shots.push(name);
      say(`captured ${path}`);
      if (!settled) {
        say(`warn: ${path} still showed a loading indicator after ${LOADING_WAIT_MS / 1000} s, so the screenshot may be a loading view`);
      }
      if (failedCalls.size > 0) {
        say(`warn: ${path} loaded with failed calls, so the screenshot may show an error state: ${[...failedCalls].join(", ")}`);
      }
    }

    await page.goto(`${base}/profile`, { waitUntil: "networkidle", timeout: 60_000 });
    await page.getByTestId("guide-profile-logout-label").click({ timeout: 15_000 });
    // The confirm dialog's button carries the same label as the menu row.
    await page.getByRole("button", { name: LOG_OUT, exact: true }).last().click({ timeout: 10_000 });
    await page.waitForURL((u) => u.pathname.startsWith("/login"), { timeout: 10_000 }).catch(() => {});
    if (!new URL(page.url()).pathname.startsWith("/login")) {
      // Known app issue: the web logout awaits `serviceWorker.ready` to
      // unregister push, which never resolves when no service worker is
      // registered, so the dialog sticks on "signing out". This run owns its
      // browser context, so end the session by wiping it instead.
      say("app sign-out did not finish; clearing the browser session instead");
      await ctx.clearCookies();
      await page.evaluate(async () => {
        localStorage.clear();
        sessionStorage.clear();
        const dbs = (await indexedDB.databases?.()) ?? [];
        await Promise.all(
          dbs.map(
            (d) =>
              new Promise((done) => {
                const req = indexedDB.deleteDatabase(d.name);
                req.onsuccess = req.onerror = req.onblocked = () => done();
              }),
          ),
        );
      });
    }
    // Proof the session is gone: a member-only page now sends us to /login.
    await page.goto(`${base}/profile`, { waitUntil: "networkidle", timeout: 60_000 });
    await page.waitForTimeout(2_000);
    if (!new URL(page.url()).pathname.startsWith("/login")) {
      throw new RefusedError("the session is still open: /profile did not go to /login");
    }
    say("signed out");
  } finally {
    await browser.close();
  }
  return shots;
}

async function main() {
  if (removedDebugEnv.length > 0) {
    say(`removed inherited debug settings so they cannot log the password: ${removedDebugEnv.join(", ")}`);
  }
  if (!values.out) throw new RefusedError("--out <dir> is required");
  const out = resolve(values.out);
  assertFreshOutDir(out);
  const pages = (values.page?.length ? values.page : ["/"]).map(assertPagePath);
  assertDistinctShots(pages);
  const width = Number.parseInt(values.width, 10);
  const height = Number.parseInt(values.height, 10);
  if (!(width >= 320 && width <= 2560 && height >= 480 && height <= 4000)) {
    throw new RefusedError("viewport out of range");
  }

  const base = assertPreviewBase("https://preview.gogocash.co");
  const email = assertMemberEmail(process.env.PREVIEW_MEMBER_EMAIL ?? DEFAULT_MEMBER_EMAIL);

  // Facts first, keychain second: a wrong host never sees the password.
  assertPreviewFacts({
    manifest: await getJson(`${base}/env-manifest.json`),
    proof: await getJson(`${PREVIEW_API_ORIGIN}/offer/deployment-proof`),
    isolation: await getJson(`${PREVIEW_API_ORIGIN}/offer/isolation-attestation`),
  });
  say("guards ok: preview web, preview API, staging Firebase");

  secret = readPassword(email);

  // Screens are written beside `out` and moved onto it only when the whole run
  // has passed, so a failed run leaves nothing partial in `out`.
  mkdirSync(dirname(out), { recursive: true });
  const stage = join(dirname(out), `.${basename(out)}.partial-${process.pid}-${Date.now()}`);
  mkdirSync(stage);
  let published = false;
  try {
    const shots = await capture({ base, email, width, height, pages, stage });
    try {
      renameSync(stage, out);
    } catch (err) {
      if (err?.code === "ENOTEMPTY" || err?.code === "EEXIST") {
        throw new RefusedError("--out was filled by another run meanwhile; this run's screens were discarded");
      }
      throw err;
    }
    published = true;
    for (const name of shots) say(`saved ${join(out, name)}`);
  } finally {
    if (!published) {
      if (debug) say(`kept the partial output in ${stage}`);
      else rmSync(stage, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error(`[preview-member] ${err instanceof RefusedError ? "refused" : "failed"}: ${safeLine(err?.message ?? err, [secret])}`);
  process.exitCode = 1;
});
