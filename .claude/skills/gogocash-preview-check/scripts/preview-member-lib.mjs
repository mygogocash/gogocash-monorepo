/**
 * Rules for the preview MEMBER capture (item 121). No network and no keychain
 * here, and nothing runs on import, so the guards can be tested on their own;
 * the browser helpers are handed Playwright by their caller.
 *
 * The capture signs the dedicated test member in on the customer PREVIEW only.
 * Every rule fails closed: anything that is not exactly the preview is a
 * refusal, not a warning.
 */

import {
  isProductionHost as isAdminProductionHost,
  normalizeHost,
  productionResolverRules,
} from "./preview-check-lib.mjs";

export const PREVIEW_WEB_HOST = "preview.gogocash.co";
export const PREVIEW_API_ORIGIN = "https://api-preview.gogocash.co";
export const PREVIEW_WEB_ORIGIN = `https://${PREVIEW_WEB_HOST}`;

/** Keychain service the member's password lives under. Account = the login email. */
export const KEYCHAIN_SERVICE = "gogocash-preview-test-member";
export const DEFAULT_MEMBER_EMAIL = "pixel-test-member@example.com";

/**
 * Production Firebase Hosting. The capture refuses these on top of the admin
 * check's production list, which has no Firebase hosts of its own.
 */
const PRODUCTION_FIREBASE_HOSTS = Object.freeze(["gogocash-7518f.firebaseapp.com", "gogocash-7518f.web.app"]);

/**
 * Firebase project number of `gogocash-staging`, the only Firebase project the
 * password may be sent to (apps/admin/docs/FIREBASE_STAGING_INTERNAL_REVIEW.md).
 */
export const STAGING_FIREBASE_PROJECT_NUMBER = "729804769570";

/** Hosts that take the sign-in and its token refresh for a Firebase Web API key. */
export const FIREBASE_AUTH_HOSTS = Object.freeze(["identitytoolkit.googleapis.com", "securetoken.googleapis.com"]);

export class RefusedError extends Error {
  constructor(message) {
    super(message);
    this.name = "RefusedError";
  }
}

/**
 * The base URL must be exactly https://preview.gogocash.co (no port, no
 * credentials, no path). Returns the canonical origin.
 */
export function assertPreviewBase(input) {
  let url;
  try {
    url = new URL(String(input));
  } catch {
    throw new RefusedError("base is not a URL");
  }
  if (
    url.protocol !== "https:" ||
    url.hostname.toLowerCase() !== PREVIEW_WEB_HOST ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== ""
  ) {
    throw new RefusedError(`refusing a base that is not ${PREVIEW_WEB_ORIGIN}`);
  }
  return PREVIEW_WEB_ORIGIN;
}

/** A page path to capture: a same-origin path, never a URL. */
export function assertPagePath(path) {
  const p = String(path);
  if (!p.startsWith("/") || p.startsWith("//") || /[\\\s]/.test(p) || p.includes("://")) {
    throw new RefusedError(`refusing page path ${JSON.stringify(p)}`);
  }
  return p;
}

/** The file a page's screenshot is saved as. */
export function shotName(path) {
  return `member${path === "/" ? "-home" : path.replace(/[^A-Za-z0-9]+/g, "-")}.png`;
}

/**
 * No two pages may save to the same file. Names that differ only in letter
 * case count as the same: a Mac's disk is case-insensitive, so the second
 * screenshot would overwrite the first while the run reported both as saved.
 */
export function assertDistinctShots(pages) {
  if (new Set(pages.map((p) => shotName(p).toLowerCase())).size !== pages.length) {
    throw new RefusedError("two --page values would write the same file");
  }
}

/**
 * True when a request host belongs to production: every host the admin check
 * refuses (the production and former beta web, API and admin hosts, and any
 * `*-production.up.railway.app`), plus production Firebase Hosting. Case and
 * trailing dots are ignored. The route guard checks each request the page
 * makes, but not a redirect hop: Playwright routes the first request only and
 * Chrome follows the redirect itself. Chrome's resolver refuses the same hosts
 * (memberChromeArgs), so a hop to one fails there instead.
 */
export function isProductionHost(host) {
  return isAdminProductionHost(host, PRODUCTION_FIREBASE_HOSTS);
}

/**
 * Chrome launch arguments for the capture. Chrome's resolver fails every host
 * isProductionHost refuses (`MAP <host> ~NOTFOUND`), so nothing reaches
 * production even where the route guard cannot see it: a redirect hop, a
 * beacon or keepalive request, a worker, a WebSocket. Other names resolve as
 * usual; the screens load fonts, Firebase and analytics from third parties,
 * which an allowlist would have to name one by one. No proxy, because a proxy
 * resolves names itself and would bypass the rules. `extraRules` (tests only)
 * come after the production rules: Chrome uses the first rule that matches a
 * name, so they cannot make a production host resolve.
 */
export function memberChromeArgs(extraRules = []) {
  for (const rule of extraRules) {
    // EXCLUDE is checked before every MAP rule, so it could undo a refusal.
    if (!/^MAP [^\s,]+ [^\s,]+$/.test(rule)) {
      throw new RefusedError(`refusing resolver rule ${JSON.stringify(rule)}`);
    }
  }
  const rules = [...productionResolverRules(PRODUCTION_FIREBASE_HOSTS), ...extraRules];
  return [`--host-resolver-rules=${rules.join(", ")}`, "--no-proxy-server"];
}

/**
 * Launches the capture's browser: Chrome, else Playwright's Chromium, headless,
 * with memberChromeArgs(). The tests launch through this too.
 */
export async function launchMemberBrowser(chromium, { extraRules = [] } = {}) {
  const options = { headless: true, args: memberChromeArgs(extraRules) };
  return chromium.launch({ channel: "chrome", ...options }).catch(() => chromium.launch(options));
}

/** The isolated world typeOnPreview types from. */
const TYPING_WORLD = "gogocash-preview-typing";

/**
 * Runs in the page, in typeOnPreview's isolated world (sent as source, so it
 * must stay self-contained). Types `value` into the field `selector` only when
 * the document is exactly on `origin`. Returns null when it typed, else why it
 * did not. The origin is read first, from `location`, which no page script can
 * replace or shadow, and nothing a page could define runs before the
 * comparison, so a call that landed in any other world would still refuse a
 * document that is not on `origin`. The value goes in through the input's
 * native setter, then `input` and `change` events, which React (and so React
 * Native Web) reads as typing.
 */
function typeIntoFieldOn({ selector, value, origin }) {
  const here = location.origin;
  if (here !== origin) return `the form is on "${here}", not ${origin}`;
  const el = document.querySelector(selector);
  if (el === null) return "the field is gone";
  if (el.disabled || el.readOnly) return "the field cannot be edited";
  el.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return null;
}

/**
 * Types `value` into the sign-in field `selector` only when the page's document
 * is exactly on https://preview.gogocash.co. The check and the typing are one
 * call (typeIntoFieldOn), so no navigation can come between them, and the call
 * runs in an isolated world created over the DevTools protocol: page scripts
 * share the document but none of that world's objects, so they can neither
 * change what the check reads nor see the value before it is in the field.
 * Playwright's fill() and evaluate() run in the page's own world, so neither is
 * used. Throws RefusedError, having typed nothing, when the origin is any other.
 */
export async function typeOnPreview(page, selector, value, what) {
  await page.locator(selector).waitFor({ state: "visible" });
  const cdp = await page.context().newCDPSession(page);
  try {
    const { frameTree } = await cdp.send("Page.getFrameTree");
    const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
      frameId: frameTree.frame.id,
      worldName: TYPING_WORLD,
    });
    const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
      functionDeclaration: String(typeIntoFieldOn),
      executionContextId,
      arguments: [{ value: { selector, value, origin: PREVIEW_WEB_ORIGIN } }],
      returnByValue: true,
    });
    const reason = exceptionDetails ? "the typing step threw" : result.value;
    if (reason !== null) throw new RefusedError(`the ${what} was not typed: ${reason}`);
  } finally {
    // A page that has closed has no session left to detach.
    await cdp.detach().catch(() => {});
  }
}

/**
 * Non-read requests the capture may send to the preview API. Everything else
 * that is not a read is aborted, so a screen that fires a write on load (a
 * "mark as read" cursor, the locale sync, the separate
 * `POST /pdpa/consent/account-link` repair request) cannot change the member's
 * data. Nothing visible depends on those, so they stay blocked. The allowed
 * `/auth/log-in` and `/auth/refresh` below are writes too: the log-in opens a
 * session for the member and the refresh issues a new token pair, and each
 * links this browser's consent id to the member when the request carries the
 * `X-PDPA-Consent-ID` header. Signing out revokes no token on the server and
 * undoes no link. Blocking the separate repair request does not prevent it.
 *
 * - `/pdpa/consent`: the terms and age sheet a fresh browser must accept
 *   before it signs in. Blocked, the app never reaches `/auth/log-in`.
 * - `/auth/log-in`, `/auth/refresh`: the sign-in and its token refresh. The
 *   web app usually refreshes through Firebase, so a short run rarely calls
 *   `/auth/refresh`.
 * - `/withdraw/check`, `/withdraw/list-check`, `/withdraw/check-my-cashback`:
 *   POSTs that only read the balance (see the "a balance read" comments on
 *   their controller routes). Blocked, the home and wallet balances fail to
 *   load.
 */
export const ALLOWED_API_WRITES = Object.freeze([
  "/pdpa/consent",
  "/auth/log-in",
  "/auth/refresh",
  "/withdraw/check",
  "/withdraw/list-check",
  "/withdraw/check-my-cashback",
]);

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Decide one browser request. Production hosts and non-allowlisted writes to
 * the preview API are blocked; everything else (the preview web, Firebase
 * sign-in, the page's own telemetry) passes.
 */
export function decideRequest({ method, url }) {
  const { hostname, pathname } = new URL(url);
  if (isProductionHost(hostname)) return "block";
  if (
    normalizeHost(hostname) === new URL(PREVIEW_API_ORIGIN).hostname &&
    !READ_METHODS.has(String(method).toUpperCase()) &&
    !ALLOWED_API_WRITES.includes(pathname.replace(/\/+$/, ""))
  ) {
    return "block";
  }
  return "allow";
}

/**
 * The Firebase Web API key a request to Firebase Auth carries: the key itself,
 * `""` for a Firebase Auth request that carries none, and `null` when the
 * request is not a Firebase Auth request at all. The password goes to Firebase
 * before it reaches the preview API, so the key (which fixes the Firebase
 * project) is what the capture must check first.
 */
export function firebaseAuthKey(url) {
  const { hostname, pathname, searchParams } = new URL(url);
  const host = normalizeHost(hostname);
  const isAuth =
    FIREBASE_AUTH_HOSTS.includes(host) || (host === "www.googleapis.com" && pathname.startsWith("/identitytoolkit/"));
  return isAuth ? (searchParams.get("key") ?? "") : null;
}

/** True when Firebase's public project-config answer for a key names the staging project. */
export function isStagingProject(config) {
  return config?.projectId === STAGING_FIREBASE_PROJECT_NUMBER;
}

/**
 * Why a request must be aborted because the Firebase project it would reach is
 * not confirmed as staging, or `null` when it may go ahead: it is not a
 * Firebase Auth request, or its key resolves to the staging project.
 * `projectConfigFor(key)` returns Firebase's public project-config answer for a
 * key. Fails closed: no key, a lookup that throws, or any other project is a
 * reason. Never returns the key.
 */
export async function firebaseProblem(url, projectConfigFor) {
  const key = firebaseAuthKey(url);
  if (key === null) return null;
  if (key === "") return "the request carries no Firebase key";
  let config;
  try {
    config = await projectConfigFor(key);
  } catch {
    return "Firebase did not confirm which project the key belongs to";
  }
  if (isStagingProject(config)) return null;
  const id = typeof config?.projectId === "string" && /^[\w-]{1,40}$/.test(config.projectId) ? config.projectId : "unknown";
  return `the Firebase key belongs to project ${id}, not staging`;
}

/**
 * The route handler the capture installs on its browser context. Every request
 * passes `decideRequest` (production hosts, writes that are not allowlisted)
 * and then, when it would reach Firebase Auth, waits for its key's project: only
 * a key that resolves to the staging project goes on. `projectConfigFor(key)` is
 * asked once per key. `refusal()` returns the first reason a Firebase request was
 * refused, so the caller can stop before typing the password and explain a
 * failed sign-in. Fails closed: an unexpected error aborts the request.
 */
export function makeRouteHandler({ projectConfigFor, say = () => {} }) {
  const projects = new Map();
  let refusal = null;
  const handler = async (route) => {
    const request = route.request();
    try {
      const method = request.method();
      const url = request.url();
      if (decideRequest({ method, url }) === "block") {
        const { host, pathname } = new URL(url);
        say(`blocked ${method} ${host}${pathname}`);
        return await route.abort();
      }
      const problem = await firebaseProblem(url, (key) => {
        if (!projects.has(key)) projects.set(key, projectConfigFor(key));
        return projects.get(key);
      });
      if (problem) {
        refusal ??= problem;
        say(`blocked ${method} ${new URL(url).host}: ${problem}`);
        return await route.abort();
      }
      return await route.continue();
    } catch {
      // The page may also have closed while the key was being checked.
      await route.abort().catch(() => {});
    }
  };
  return { handler, refusal: () => refusal };
}

/**
 * How the app marks a screen that is still loading: `CustomerRouteState`, the
 * skeleton wrappers and React Native Web's `ActivityIndicator` render
 * `role="progressbar"` with no `aria-valuenow`, an indeterminate bar. On the
 * wallet screen one is on screen from the first render until the data calls
 * answer. A bar that carries a value, such as the guide's credit-score bar
 * (`GuideProgressBar`), is content that has loaded, so it does not hold a shot.
 */
export const LOADING_SELECTOR = '[role="progressbar"]:not([aria-valuenow])';

/** How long a screen may keep its loading indicator before the run gives up waiting. */
export const LOADING_WAIT_MS = 15_000;

/**
 * Runs inside the page (Playwright serializes it, so it must stay
 * self-contained): true when nothing matching `selector` is on screen.
 */
export function noLoadingIndicator(selector) {
  return !document.querySelector(selector);
}

/**
 * Wait until the page shows no loading indicator, so a screen is not saved
 * while it is still drawing its skeleton (a fixed sleep is not enough when the
 * preview API is slow). Returns true once none is left and false when one is
 * still there after `timeoutMs` or the page went away. It never throws: the
 * caller reports a screen that did not settle and still decides what to do.
 * It only covers an indicator that is already on screen when it starts, which
 * the caller's fixed wait after the page loads makes the normal case; it does
 * not wait for one that has not rendered yet.
 */
export async function waitForLoadingToEnd(page, timeoutMs = LOADING_WAIT_MS) {
  try {
    await page.waitForFunction(noLoadingIndicator, LOADING_SELECTOR, { timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

/**
 * The browser may talk to the preview web, the preview API, and the
 * third-party hosts the sign-in page itself loads. Production is refused.
 */
export function decideRequestHost(host) {
  return isProductionHost(host) ? "block" : "allow";
}

/**
 * The three public facts that must hold before a password is typed anywhere:
 * the web build calls the preview API, that API says it is preview, and its
 * Firebase is the staging project.
 */
export function assertPreviewFacts({ manifest, proof, isolation }) {
  if (manifest?.apiUrl !== PREVIEW_API_ORIGIN) {
    throw new RefusedError("the web build does not call the preview API");
  }
  if (proof?.environment !== "preview") {
    throw new RefusedError("the API does not report the preview environment");
  }
  if (isolation?.providers?.firebase !== "staging" || isolation?.isolation_gate?.status !== "isolated") {
    throw new RefusedError("the preview API is not isolated onto staging Firebase");
  }
}

/**
 * Domains reserved for documentation and tests (RFC 2606): example.com, .net
 * and .org, and the .test, .example, .invalid and .localhost names. No real
 * person can own an address on one.
 */
const RESERVED_TEST_DOMAIN = /(^|\.)(example\.(com|net|org)|test|example|invalid|localhost)$/i;

/**
 * Account name: a plain email, nothing that could carry a shell or flag, on a
 * reserved test domain. The screens are not masked, so signing in only as a
 * member no real person owns is what keeps a real member's data out of them.
 */
export function assertMemberEmail(email) {
  const e = String(email ?? "");
  if (!/^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(e) || e.startsWith("-")) {
    throw new RefusedError("the member login is not a plain email address");
  }
  if (!RESERVED_TEST_DOMAIN.test(e.slice(e.indexOf("@") + 1))) {
    throw new RefusedError(
      "the member login must be on a reserved test domain (example.com, a .test name, ...): the screens are not masked",
    );
  }
  return e;
}

/** Strip anything that looks like a secret before a line is printed. */
export function safeLine(text, secrets = []) {
  let out = String(text);
  for (const s of secrets) {
    if (s) out = out.split(s).join("[redacted]");
  }
  return out.replace(/AIza[\w-]{20,}/g, "[redacted]").slice(0, 300);
}
