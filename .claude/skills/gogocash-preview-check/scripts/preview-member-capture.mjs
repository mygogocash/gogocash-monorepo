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
 * - The password is read from the login keychain inside this process
 *   (service gogocash-preview-test-member, account = the member email) and goes
 *   only into the sign-in form. Never argv, logs, files, URLs or screenshots.
 * - Requests to production hosts are aborted in the browser, and so is every
 *   write to the preview API except the terms sheet, the sign-in and three
 *   balance-read POSTs (ALLOWED_API_WRITES).
 * - Read-only: it signs in, looks, and signs out.
 *
 * Needs Playwright from the repo's node_modules and a Chromium/Chrome.
 * Behind a TLS-inspecting proxy, run with NODE_USE_ENV_PROXY=1.
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  DEFAULT_MEMBER_EMAIL,
  KEYCHAIN_SERVICE,
  PREVIEW_API_ORIGIN,
  RefusedError,
  assertMemberEmail,
  assertPagePath,
  assertPreviewBase,
  assertPreviewFacts,
  decideRequest,
  safeLine,
} from "./preview-member-lib.mjs";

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

async function getJson(url) {
  const res = await fetch(url, { redirect: "error" });
  if (!res.ok) throw new RefusedError(`${new URL(url).pathname} answered ${res.status}`);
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

async function main() {
  if (!values.out) throw new RefusedError("--out <dir> is required");
  const out = resolve(values.out);
  const pages = (values.page?.length ? values.page : ["/"]).map(assertPagePath);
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
  mkdirSync(out, { recursive: true });

  const { chromium } = createRequire(new URL("../../../../package.json", import.meta.url))("playwright");
  const browser = await chromium
    .launch({ channel: "chrome", headless: true })
    .catch(() => chromium.launch({ headless: true }));
  try {
    const ctx = await browser.newContext({ viewport: { width, height } });
    await ctx.route("**/*", (route) => {
      const request = route.request();
      if (decideRequest({ method: request.method(), url: request.url() }) === "block") {
        const { host, pathname } = new URL(request.url());
        say(`blocked ${request.method()} ${host}${pathname}`);
        return route.abort();
      }
      return route.continue();
    });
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
    if (process.env.PREVIEW_MEMBER_DEBUG === "1") {
      page.on("requestfailed", (r) => say(`failed ${r.method()} ${new URL(r.url()).host}${new URL(r.url()).pathname} ${r.failure()?.errorText}`));
    }

    await page.goto(`${base}/login`, { waitUntil: "networkidle", timeout: 60_000 });
    await page.getByText(ACCEPT_COOKIES).click({ timeout: 5_000 }).catch(() => {});
    await page.getByText(SIGN_IN_TAB, { exact: true }).first().click();
    await page.getByText(USE_EMAIL).click();
    await page.locator("input[type=email]").fill(email);
    await page.locator("input[type=password]").fill(secret);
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
      if (process.env.PREVIEW_MEMBER_DEBUG === "1") {
        await page.screenshot({ path: resolve(out, "debug-sign-in-failed.png") });
      }
      throw new RefusedError(`sign-in refused (POST /auth/log-in -> ${logInStatus ?? "none"}); not retrying`);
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
      const file = resolve(out, `member${path === "/" ? "-home" : path.replace(/[^A-Za-z0-9]+/g, "-")}.png`);
      await page.screenshot({ path: file });
      say(`saved ${file}`);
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
}

main().catch((err) => {
  console.error(`[preview-member] ${err instanceof RefusedError ? "refused" : "failed"}: ${safeLine(err?.message ?? err, [secret])}`);
  process.exitCode = 1;
});
