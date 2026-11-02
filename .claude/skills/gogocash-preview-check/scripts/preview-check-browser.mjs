/**
 * The Playwright half of the preview check (#5307). Every function takes the
 * Playwright objects it uses, so this module loads no browser by itself and
 * the guards can be driven from tests against local servers.
 *
 * Where the secrets go:
 * - The Cloudflare Access service token never enters Chrome. The Node-side
 *   request context sends it with maxRedirects 0, and base-host browser
 *   requests are fetched from Node the same way (route.fetch + route.fulfill),
 *   so a redirect never carries it to another host.
 * - The password goes only into the sign-in form body, from Node.
 */
import {
  ROW_OPENER_NAME,
  decideRequest,
  describeSignInError,
  hostResolverRules,
  isProductionHost,
  normalizeHost,
  safeLine,
  sanitizeManifest,
} from "./preview-check-lib.mjs";

/** Elements the screenshot masks carry this attribute. */
export const MASK_ATTRIBUTE = "data-preview-check-mask";

/** Data rows of a native or kit table; header rows (th / columnheader) are left out. */
const DATA_ROWS = "table tbody tr, [role='row']:not(:has(th, [role='columnheader']))";

export class SetupError extends Error {}

/**
 * Chrome with every production host unresolvable. The rule sits in Chrome's
 * resolver, so redirect hops, WebSockets and workers are covered too. extraArgs
 * is for tests only (rules appended after ours never override them: the first
 * matching rule wins).
 */
export async function launchBrowser(chromium, { extraProductionHosts = [], extraResolverRules = [] } = {}) {
  const rules = [hostResolverRules(extraProductionHosts), ...extraResolverRules].join(", ");
  const args = [`--host-resolver-rules=${rules}`];
  try {
    return await chromium.launch({ channel: "chrome", headless: true, args });
  } catch {
    try {
      return await chromium.launch({ headless: true, args });
    } catch {
      throw new SetupError(
        "No browser to drive: install Google Chrome, or run `npx playwright install chromium`.",
      );
    }
  }
}

export function isAccessRedirect(response) {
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

/** /env-manifest.json, sanitised, or null. Public path; no session needed. */
export async function readManifest(api) {
  const res = await api.get("/env-manifest.json", { maxRedirects: 0, timeout: 20_000 });
  if (isAccessRedirect(res)) throw new SetupError(ACCESS_HELP);
  if (!res.ok()) return null;
  try {
    return sanitizeManifest(await res.json());
  } catch {
    return null;
  }
}

/**
 * The sign-in the admin form makes (signInAdmin -> next-auth signIn
 * "credentials", redirect false): GET /api/auth/csrf, then POST the form to
 * /api/auth/callback/credentials with json=true. The session cookie lands in
 * this request context. `secrets` collects the csrf token for redaction.
 */
export async function signIn(api, base, email, password, secrets) {
  const csrfRes = await api.get("/api/auth/csrf", { maxRedirects: 0, timeout: 30_000 });
  if (isAccessRedirect(csrfRes)) throw new SetupError(ACCESS_HELP);
  if (!csrfRes.ok()) throw new Error(`GET /api/auth/csrf answered ${csrfRes.status()}`);
  const { csrfToken } = await csrfRes.json().catch(() => ({}));
  if (typeof csrfToken !== "string" || !csrfToken) {
    throw new Error("GET /api/auth/csrf returned no token");
  }
  secrets.push(csrfToken);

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
  let code = null;
  let parsedOk = false;
  try {
    const data = await res.json();
    parsedOk = true;
    code = data?.url ? new URL(data.url, base.origin).searchParams.get("error") : null;
  } catch {
    parsedOk = false;
  }
  if (!parsedOk || code || !res.ok()) {
    throw new Error(
      `Sign-in refused: ${describeSignInError(code, res.status())}. Check PREVIEW_ADMIN_EMAIL and the keychain item. Do not retry in a loop.`,
    );
  }

  const sessionRes = await api.get("/api/auth/session", { maxRedirects: 0, timeout: 30_000 });
  const session = sessionRes.ok() ? await sessionRes.json().catch(() => null) : null;
  if (!session?.user) throw new Error("Signed in, but /api/auth/session has no user.");
  return {
    role: typeof session.user.role === "string" ? session.user.role : null,
    apiRole: typeof session.user.apiRole === "string" ? session.user.apiRole : null,
  };
}

/**
 * Ends the run's session the way the admin's sign-out does: revoke the API
 * session through the BFF, then clear the NextAuth cookie. Never throws.
 */
export async function signOut(api, base) {
  const result = { api: null, nextAuth: null };
  try {
    const res = await api.post("/api/backend/admin/session/bff/logout", {
      headers: { Origin: base.origin, Accept: "application/json" },
      maxRedirects: 0,
      timeout: 20_000,
    });
    result.api = res.status();
  } catch {
    result.api = "failed";
  }
  try {
    const csrfRes = await api.get("/api/auth/csrf", { maxRedirects: 0, timeout: 20_000 });
    const { csrfToken } = await csrfRes.json().catch(() => ({}));
    const res = await api.post("/api/auth/signout", {
      form: { csrfToken: String(csrfToken ?? ""), callbackUrl: `${base.origin}/signin`, json: "true" },
      headers: { Origin: base.origin },
      maxRedirects: 0,
      timeout: 20_000,
    });
    result.nextAuth = res.status();
  } catch {
    result.nextAuth = "failed";
  }
  return result;
}

/**
 * The network rules for every page in a context:
 * - decideRequest() aborts production hosts and every write that is not a
 *   known read-only POST;
 * - with an Access token, base-host requests are fetched from Node with
 *   maxRedirects 0 and fulfilled, so the token never reaches Chrome or a
 *   redirect target;
 * - a production host reached through a redirect fails in Chrome's resolver,
 *   and is counted here.
 */
export async function guardContext(context, { base, accessHeaders = null, stats, extraProductionHosts = [] }) {
  await context.route("**/*", async (route) => {
    const request = route.request();
    const decision = decideRequest({
      method: request.method(),
      url: request.url(),
      baseHost: base.host,
      extraProductionHosts,
    });
    if (decision.action === "abort") {
      (decision.kind === "production" ? stats.blockedProduction : stats.blockedWrites).push(decision.label);
      return route.abort("blockedbyclient").catch(() => {});
    }
    if (decision.kind === "read-post") stats.allowedPosts.push(decision.label);
    let host = null;
    try {
      host = new URL(request.url()).host;
    } catch {
      host = null;
    }
    if (accessHeaders && host === base.host) {
      try {
        const response = await route.fetch({
          headers: { ...request.headers(), ...accessHeaders },
          maxRedirects: 0,
        });
        return await route.fulfill({ response });
      } catch {
        return route.abort("failed").catch(() => {});
      }
    }
    return route.continue().catch(() => {});
  });
  context.on("requestfailed", (request) => {
    try {
      const url = new URL(request.url());
      const text = request.failure()?.errorText ?? "";
      if (text.includes("ERR_NAME_NOT_RESOLVED") && isProductionHost(url.hostname, extraProductionHosts)) {
        stats.blockedProduction.push(`${request.method().toUpperCase()} ${normalizeHost(url.hostname)}${url.pathname} (resolver)`);
      }
    } catch {
      // ignore unparsable URLs
    }
  });
}

/** Every confirm(), alert() and prompt() is cancelled: never OK. */
export function guardPage(page) {
  page.on("dialog", (dialog) => {
    dialog.dismiss().catch(() => {});
  });
}

/**
 * Runs in the page. Marks elements that show personal data so the screenshot
 * masks them: emails, phone-like or long digit runs (phones, member and
 * account ids), table columns headed by a person field, dt/dd values with a
 * person label, and the kit's "Copy user ID" member cells.
 */
export function tagPersonalData(attribute) {
  const PERSON =
    /\b(member|members|name|user|username|user id|email|e-mail|phone|mobile|tel|bank|account|wallet|address|line|referrer|referee|inviter|invitee|customer|recipient|payee|promptpay|national|passport|tax id|owner|holder)\b/i;
  const NOT_PERSON =
    /\b(shop|brand|offer|merchant|partner|campaign|quest|category|product|file|programme|program|banner|coupon|rule|role|country|market|page|sponsor|tier)\b/i;
  const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
  const looksPersonal = (text) => {
    if (!text) return false;
    if (EMAIL.test(text)) return true;
    const runs = text.match(/\+?\d[\d\s-]{7,}\d/g) ?? [];
    return runs.some((run) => {
      const digits = run.replace(/\D/g, "").length;
      return digits >= 9 && digits <= 19;
    });
  };
  const isPersonLabel = (text) => PERSON.test(text ?? "") && !NOT_PERSON.test(text ?? "");
  const mark = (el) => {
    if (el && el.nodeType === 1) el.setAttribute(attribute, "1");
  };
  let marked = 0;
  const markCounted = (el) => {
    if (el && !el.hasAttribute(attribute)) marked += 1;
    mark(el);
  };

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (looksPersonal(node.nodeValue)) markCounted(node.parentElement);
  }
  for (const input of document.querySelectorAll("input, textarea")) {
    if (looksPersonal(input.value)) markCounted(input);
  }
  for (const table of document.querySelectorAll("table, [role='table'], [role='grid']")) {
    const headers = [...table.querySelectorAll("th, [role='columnheader']")];
    const columns = headers
      .map((th, index) => (isPersonLabel(th.textContent) ? index : -1))
      .filter((index) => index >= 0);
    if (columns.length === 0) continue;
    for (const row of table.querySelectorAll("tbody tr, [role='row']")) {
      const cells = [...row.querySelectorAll(":scope > td, :scope > [role='cell'], :scope > [role='gridcell']")];
      for (const index of columns) markCounted(cells[index]);
    }
  }
  for (const dt of document.querySelectorAll("dt")) {
    if (!isPersonLabel(dt.textContent)) continue;
    let next = dt.nextElementSibling;
    while (next && next.tagName === "DD") {
      markCounted(next);
      next = next.nextElementSibling;
    }
  }
  for (const control of document.querySelectorAll("[aria-label]")) {
    if (/copy (user|member) id/i.test(control.getAttribute("aria-label") ?? "")) {
      markCounted(control.closest("td, [role='cell'], dd") ?? control.parentElement?.parentElement ?? control.parentElement);
    }
  }
  return marked;
}

/** Presses a state's control. Only tabs and links for click:, only View or Open for row:. */
export async function applyState(page, state, settle) {
  if (!state || state.kind === "query") return;
  if (state.kind === "click") {
    const opts = { name: state.arg, exact: true };
    const control = page.getByRole("tab", opts).or(page.getByRole("link", opts)).first();
    if ((await control.count()) === 0) {
      throw new Error(`no tab or link named "${state.arg}"`);
    }
    await control.click({ timeout: 10_000 });
  } else if (state.kind === "row") {
    const rows = page.locator(DATA_ROWS);
    const row = rows.nth(state.arg - 1);
    if ((await row.count()) === 0) throw new Error(`no data row ${state.arg}`);
    const opener = row
      .getByRole("button", { name: ROW_OPENER_NAME })
      .or(row.getByRole("link", { name: ROW_OPENER_NAME }))
      .first();
    if ((await opener.count()) === 0) {
      throw new Error(`row ${state.arg} has no View or Open control; nothing was pressed`);
    }
    await opener.click({ timeout: 10_000 });
  } else {
    throw new Error(`unknown state kind ${state.kind}`);
  }
  if (settle) await settle(page);
}

/** Waits for the network to settle, fonts to load and busy regions to clear. */
export async function settle(page) {
  await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page
    .waitForFunction(() => !document.querySelector('[aria-busy="true"]'), null, { timeout: 10_000 })
    .catch(() => {});
  await page.waitForTimeout(500);
}

/** Opens one page and state, masks personal data, and takes a full-page screenshot. */
export async function capture({ context, base, url, routeLabel, state, viewport, path, secrets }) {
  const page = await context.newPage();
  guardPage(page);
  const consoleErrors = [];
  let pageErrors = 0;
  const failedCalls = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(safeLine(message.text(), secrets, 300));
  });
  page.on("pageerror", () => {
    pageErrors += 1;
  });
  page.on("response", (response) => {
    try {
      const target = new URL(response.url());
      if (target.host === base.host && response.status() >= 400) {
        failedCalls.push(`${response.status()} ${target.pathname}`);
      }
    } catch {
      // ignore unparsable URLs
    }
  });

  let status = null;
  let note = null;
  try {
    const response = await page.goto(url, { waitUntil: "networkidle", timeout: 45_000 });
    status = response?.status() ?? null;
  } catch {
    note = "network did not settle before the timeout";
  }
  await settle(page);

  let stateError = null;
  try {
    await applyState(page, state, settle);
  } catch (error) {
    stateError = safeLine(String(error?.message ?? error).split("\n")[0], secrets, 160);
  }

  const landed = new URL(page.url());
  const redesignKit = (await page.locator('[class*="ggc-"]').count().catch(() => 0)) > 0;
  // A state may have scrolled the page to reach its control. Sticky bars are
  // drawn where the page is scrolled to, so go back to the top first.
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await page.waitForTimeout(300);
  const masked = await page.evaluate(tagPersonalData, MASK_ATTRIBUTE).catch(() => -1);
  await page.screenshot({
    path,
    fullPage: true,
    animations: "disabled",
    mask: [page.locator(`[${MASK_ATTRIBUTE}]`)],
    maskColor: "#C026D3",
  });
  await page.close();
  return {
    route: routeLabel,
    state: state?.name ?? "default",
    width: viewport.width,
    status,
    landedPath: landed.pathname,
    landedHostIsAccess: normalizeHost(landed.hostname).endsWith(".cloudflareaccess.com"),
    redesignKit,
    masked,
    consoleErrors,
    pageErrors,
    failedCalls,
    stateError,
    note,
  };
}
