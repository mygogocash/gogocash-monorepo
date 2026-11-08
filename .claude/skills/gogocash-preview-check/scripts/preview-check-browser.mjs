/**
 * The Playwright half of the preview check (#5307). Every function takes the
 * Playwright objects it uses, so this module loads no browser by itself and
 * the guards can be driven from tests against local servers.
 *
 * Where the credentials live: only in Node.
 * - The Node request context (`api`) holds the Cloudflare Access token, the
 *   NextAuth session cookie and any Access cookie. It sends them only to the
 *   admin host, with redirects off.
 * - Chrome holds none of them. It gets no storage state; every admin-host
 *   request is routed and served from `api`, and Set-Cookie is dropped from
 *   what Chrome sees.
 * - Chrome cannot resolve the admin host or any production host (`MAP *
 *   ~NOTFOUND`), so a request that escapes the route guard (a pagehide beacon,
 *   a keepalive fetch, a shared worker, a WebSocket) never leaves the browser,
 *   and would carry no credential if it did.
 * - The password goes only into the sign-in form body, from Node.
 */
import {
  ROW_OPENER_NAME,
  chromeArgs,
  maskPanelsFor,
  decideRequest,
  describeSignInError,
  isProductionHost,
  normalizeHost,
  safeLine,
  sanitizeManifest,
} from "./preview-check-lib.mjs";

/** Elements the screenshot masks carry this attribute. */
export const MASK_ATTRIBUTE = "data-preview-check-mask";

/**
 * Data rows of a native or kit table, header rows (th / columnheader) left
 * out, and the kit DataTable's stacked cards, which it draws in place of its
 * rows below 768px (#5707 S11): a list item with the row's key, whose View or
 * Open sits in the card's "Actions for ..." group.
 */
const DATA_ROWS =
  "table tbody tr, [role='row']:not(:has(th, [role='columnheader'])), [role='list'] > li[data-row-key]";

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export class SetupError extends Error {}

/** Chrome that resolves nothing but the allowed third parties, with no proxy. */
export async function launchBrowser(chromium, { allowHosts = [], adminHost = null } = {}) {
  const args = chromeArgs({ allowHosts, adminHost });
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

/** Request headers Node never forwards: cookies come from its own jar, and caching would answer 304. */
const DROP_REQUEST_HEADERS = new Set([
  "cookie",
  "host",
  "content-length",
  "connection",
  "accept-encoding",
  "if-none-match",
  "if-modified-since",
  "if-match",
  "if-unmodified-since",
  "if-range",
]);
/** Response headers Chrome never sees: no cookie reaches it, and Node already decoded the body. */
const DROP_RESPONSE_HEADERS = new Set([
  "set-cookie",
  "set-cookie2",
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
]);

function forwardHeaders(request) {
  const out = {};
  for (const [name, value] of Object.entries(request.headers())) {
    const key = name.toLowerCase();
    if (!DROP_REQUEST_HEADERS.has(key) && !key.startsWith("cf-access")) out[name] = value;
  }
  out["accept-encoding"] = "gzip, deflate, br";
  return out;
}

function chromeHeaders(response) {
  return Object.fromEntries(
    Object.entries(response.headers()).filter(([name]) => {
      const key = name.toLowerCase();
      return !DROP_RESPONSE_HEADERS.has(key) && !key.startsWith("cf-access");
    }),
  );
}

/** True when `url` names the admin host, whatever its scheme or port. */
function isAdminHostname(url, base) {
  return normalizeHost(url.hostname) === normalizeHost(new URL(base.origin).hostname);
}

const textResponse = (status, text) => ({
  status,
  headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  body: text,
});

/**
 * A page that sends Chrome on to `target` itself. A redirect hop that Chrome
 * followed natively would skip the route guard; this one is a new navigation,
 * so it is routed and guarded again.
 */
export function clientRedirect(target) {
  const href = target.toString();
  const attr = href.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const js = JSON.stringify(href).replace(/</g, "\\u003c").replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
  return {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    body: `<!doctype html><meta http-equiv="refresh" content="0;url=${attr}"><script>location.replace(${js})</script>`,
  };
}

/**
 * Fetches one admin-host request from Node, where the credentials are, with
 * redirects off. A navigation redirect goes back to Chrome as a client-side
 * redirect; a sub-resource redirect on the admin host is followed here through
 * the same guard; a sub-resource redirect elsewhere goes to Chrome, which holds
 * no credential and resolves only allowed hosts.
 */
async function serveFromNode({ api, request, base, stats, extraProductionHosts }) {
  let url = request.url();
  let method = request.method().toUpperCase();
  let data = request.postDataBuffer() ?? undefined;
  const headers = forwardHeaders(request);
  for (let hop = 0; hop <= 5; hop += 1) {
    const res = await api.fetch(url, { method, headers, data, maxRedirects: 0, timeout: 45_000, failOnStatusCode: false });
    const status = res.status();
    const location = res.headers().location;
    if (status < 300 || status >= 400 || !location) {
      return { status, headers: chromeHeaders(res), body: await res.body() };
    }
    let target;
    try {
      target = new URL(location, url);
    } catch {
      return textResponse(502, "preview-check: unreadable redirect");
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      return textResponse(502, "preview-check: redirect to a non-web address refused");
    }
    const nextMethod = status === 307 || status === 308 ? method : method === "HEAD" ? "HEAD" : "GET";
    // The admin host on another scheme or port (http://, :8443) is never
    // fetched: the Access token would travel in cleartext or to a stranger.
    if (target.origin !== base.origin && isAdminHostname(target, base)) {
      stats.blockedInsecure.push(`${nextMethod} ${target.protocol}//${target.host}${target.pathname} (redirect)`);
      return textResponse(403, "preview-check: the admin host on another scheme or port is refused");
    }
    if (request.isNavigationRequest()) return clientRedirect(target);
    // A sub-request redirect to another origin goes back to Chrome, which holds
    // no credential; Node follows only redirects on the exact admin origin.
    if (target.origin !== base.origin) return { status, headers: chromeHeaders(res), body: await res.body() };
    const decision = decideRequest({ method: nextMethod, url: target.toString(), baseHost: base.host, extraProductionHosts });
    if (decision.action === "abort") {
      (decision.kind === "production" ? stats.blockedProduction : stats.blockedWrites).push(`${decision.label} (redirect)`);
      return textResponse(403, "preview-check: redirect blocked");
    }
    if (decision.kind === "read-post") stats.allowedPosts.push(decision.label);
    url = target.toString();
    if (nextMethod !== method || nextMethod === "GET" || nextMethod === "HEAD") data = undefined;
    method = nextMethod;
  }
  return textResponse(508, "preview-check: too many redirects");
}

/**
 * The network rules for every page in a context:
 * - decideRequest() aborts production hosts and every write that is not a
 *   known read-only POST;
 * - admin-host requests are served from Node (`api`), so Chrome never holds a
 *   credential;
 * - any request Chrome's resolver refuses is counted: production, an escape
 *   to the admin host, or a host not on the allowlist.
 */
export async function guardContext(context, { base, api, stats, extraProductionHosts = [] }) {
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
    let target = null;
    try {
      target = new URL(request.url());
    } catch {
      return route.abort("failed").catch(() => {});
    }
    // The admin host on another scheme or port is blocked and counted, never
    // served: Node would send it the Access token.
    if (target.origin !== base.origin && isAdminHostname(target, base)) {
      stats.blockedInsecure.push(`${request.method().toUpperCase()} ${target.protocol}//${target.host}${target.pathname}`);
      return route.abort("blockedbyclient").catch(() => {});
    }
    if (decision.kind === "read-post") stats.allowedPosts.push(decision.label);
    if (target.origin !== base.origin) return route.continue().catch(() => {});
    try {
      const served = await serveFromNode({ api, request, base, stats, extraProductionHosts });
      return await route.fulfill(served);
    } catch {
      return route.abort("failed").catch(() => {});
    }
  });
  context.on("requestfailed", (request) => {
    try {
      if (!(request.failure()?.errorText ?? "").includes("ERR_NAME_NOT_RESOLVED")) return;
      const url = new URL(request.url());
      const verb = request.method().toUpperCase();
      const label = `${verb} ${normalizeHost(url.hostname)}${url.pathname}`;
      if (isProductionHost(url.hostname, extraProductionHosts)) {
        stats.blockedProduction.push(`${label} (resolver)`);
      } else if (normalizeHost(url.hostname) === normalizeHost(new URL(base.origin).hostname)) {
        (READ_METHODS.has(verb) ? stats.blockedOther : stats.blockedWrites).push(`${label} (escaped the route guard)`);
      } else {
        stats.blockedOther.push(`${label} (resolver)`);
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
 * masks them. Throws if it cannot run, and capture() then takes no screenshot.
 * - text with an email, an IPv4 or IPv6 address, or a run of 9 to 19 digits
 *   (phones, member, account and id numbers), and "Label: value" text with a
 *   person label;
 * - inputs and selects whose value looks personal;
 * - avatars and photos;
 * - table columns headed by a person label (English or Thai), row headers
 *   included, a column or fact headed exactly By, Who, Admin or Friend, or
 *   "<one or two words> by" ("Given by"), and an IP column;
 * - the value next to a person label: dt/dd, and label/value element pairs
 *   such as the Withdraw panel's "Pay to" rows;
 * - the kit's "Copy user ID" member cells, name chips next to an initials
 *   avatar (letters, digits, marks, "_", ".", "-" or "?"), and any element
 *   marked data-pii;
 * - with maskPanels (preview), every open side panel or dialog, titles
 *   included, the member hub header (section[aria-label="Member"]), the
 *   heading of every stacked card the kit DataTable draws below 768px, which
 *   is the row's title, often a member's name ("Membership of <name>"), and on
 *   a member page the other three places that carry the member's name or user
 *   ID: the whole breadcrumb, every link back to the member's hub, and the
 *   DrillHeader chip beside the page title, found by its shape and never by
 *   its letters. A member page is one whose address has /withdraw/<id> in it
 *   (any base path, any depth), or that draws the hub header or DrillHeader.
 */
export function tagPersonalData({ attribute, maskPanels }) {
  const STRONG =
    /\b(account name|account holder|holder|owner|created by|updated by|approved by|requested by|reviewed by|submitted by|assigned to|member|members|e-?mail|phone|mobile|tel|telephone|bank account|account no|account number|promptpay|line id|line|national id|id card|passport|tax id|address|ip|recipient|payee|beneficiary|referrer|referee|inviter|invitee|customer|user|users|username|user id|member id|full name|first name|last name|surname|nickname|contact|date of birth|birthday)\b/i;
  const STRONG_TH = /(ชื่อ|นามสกุล|สมาชิก|ผู้ใช้|อีเมล|โทรศัพท์|เบอร์|ที่อยู่|บัญชี|ผู้ถือ|เจ้าของ|สร้างโดย|ผู้รับ|พร้อมเพย์|บัตรประชาชน|ไลน์)/;
  const WEAK = /\bname\b/i;
  // Short headers that name a person only as the whole label ("By", "Who",
  // "Admin", "Friend"); inside a longer label ("Sort by") they do not.
  const EXACT = /^(by|who|admin|friends?)$/i;
  // A whole label of one or two words then "by" names who did it ("Given by",
  // "Sent by", "Marked paid by"), unless it names how a list is sorted,
  // searched or matched ("Sort by", "Search by", "Matched by").
  const DONE_BY = /^(?!(?:sort|sorted|order|ordered|group|grouped|filter|filtered|search|find|match|matched)\b)[a-z-]+(?: [a-z-]+)? by$/i;
  const NOT_PERSON =
    /\b(shop|brand|offer|merchant|partner|campaign|quest|category|product|file|programme|program|banner|coupon|rule|role|country|market|page|sponsor|tier|bank)\b/i;
  const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
  const AVATAR = /\b(photo|avatar|profile|picture|portrait)\b/i;
  const clean = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
  const isPersonLabel = (text) => {
    const t = clean(text).replace(/[:：]$/, "");
    if (!t || t.length > 60) return false;
    if (STRONG.test(t) || STRONG_TH.test(t) || EXACT.test(t) || DONE_BY.test(t)) return true;
    return WEAK.test(t) && !NOT_PERSON.test(t);
  };
  // A sign-in address: IPv4 (four parts of 0 to 255), or IPv6 written in full
  // (eight groups) or shortened with "::". A clock ("10:30:45") is neither.
  const IPV4 = /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/;
  // A run of colons alone always holds ":::", so it is never an address.
  const isIpv6 = (t) =>
    (t.match(/(?<![\w:])[0-9a-f:]{3,}(?![\w:])/gi) ?? []).some((run) => {
      const groups = run.split(":");
      if (groups.some((g) => g.length > 4)) return false;
      return run.includes("::") ? !run.includes(":::") : groups.length === 8;
    });
  const looksPersonal = (text) => {
    const t = String(text ?? "");
    if (!t) return false;
    if (EMAIL.test(t) || IPV4.test(t) || isIpv6(t)) return true;
    const runs = t.match(/\+?\d[\d\s-]{7,}\d/g) ?? [];
    return runs.some((run) => {
      const digits = run.replace(/\D/g, "").length;
      return digits >= 9 && digits <= 19;
    });
  };
  const labelledText = (text) => {
    const m = clean(text).match(/^(.{1,40}?)\s*[:：]\s*\S/);
    return Boolean(m && isPersonLabel(m[1]));
  };
  let marked = 0;
  const mark = (el) => {
    if (!el || el.nodeType !== 1) return;
    if (!el.hasAttribute(attribute)) marked += 1;
    el.setAttribute(attribute, "1");
  };

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    const parent = node.parentElement;
    if (!parent || parent.closest("script, style, noscript")) continue;
    if (looksPersonal(node.nodeValue) || labelledText(node.nodeValue)) {
      mark(parent.tagName === "OPTION" ? parent.closest("select") ?? parent : parent);
    }
  }
  for (const input of document.querySelectorAll("input, textarea")) {
    if (looksPersonal(input.value)) mark(input);
  }
  for (const select of document.querySelectorAll("select")) {
    const shown = [...select.selectedOptions].map((o) => o.textContent).join(" ");
    if (looksPersonal(shown) || looksPersonal(select.value)) mark(select);
  }
  for (const img of document.querySelectorAll("img, [role='img']")) {
    const alt = img.getAttribute("alt") ?? img.getAttribute("aria-label") ?? "";
    if (AVATAR.test(alt) || looksPersonal(alt)) mark(img);
  }
  for (const table of document.querySelectorAll("table, [role='table'], [role='grid']")) {
    const headerRow = table.querySelector("thead tr, [role='row']:has([role='columnheader'])");
    if (!headerRow) continue;
    const headers = [...headerRow.querySelectorAll(":scope > th, :scope > [role='columnheader']")];
    const columns = headers.map((th, index) => (isPersonLabel(th.textContent) ? index : -1)).filter((index) => index >= 0);
    if (columns.length === 0) continue;
    for (const row of table.querySelectorAll("tbody tr, [role='row']")) {
      if (row === headerRow) continue;
      const cells = [...row.querySelectorAll(":scope > td, :scope > th, :scope > [role='cell'], :scope > [role='gridcell'], :scope > [role='rowheader']")];
      for (const index of columns) mark(cells[index]);
    }
  }
  for (const dt of document.querySelectorAll("dt")) {
    if (!isPersonLabel(dt.textContent)) continue;
    let next = dt.nextElementSibling;
    while (next && next.tagName === "DD") {
      mark(next);
      next = next.nextElementSibling;
    }
  }
  // Label/value pairs: a leaf whose whole text is a person label, first in a
  // parent of two to four elements, masks the element after it.
  for (const label of document.querySelectorAll("body *")) {
    if (label.childElementCount > 0 || /^(TH|TD|DT|DD|OPTION|SCRIPT|STYLE)$/.test(label.tagName)) continue;
    const parent = label.parentElement;
    if (!parent || parent.firstElementChild !== label || parent.childElementCount < 2 || parent.childElementCount > 4) continue;
    if (isPersonLabel(label.textContent)) mark(label.nextElementSibling);
  }
  for (const control of document.querySelectorAll("[aria-label]")) {
    // "Copy user ID of <name>", and a qualified one such as "Copy friend user ID".
    if (/copy (?:\S+ )?(user|member) id/i.test(control.getAttribute("aria-label") ?? "")) {
      mark(control.closest("td, [role='cell'], dd") ?? control.parentElement?.parentElement ?? control.parentElement);
    }
  }
  // Name chips: an element holding an initials avatar (aria-hidden, one to
  // three characters) next to its own text, such as the member drill-down chip
  // "Full Name · username". Initials are what the admin's helpers return: the
  // first two characters of a name, username or user ID, upper-cased, so
  // letters with their Thai marks ("น้"), digits ("66"), "_", ".", "-", or "?"
  // for no name. Arrows, sort marks and flags are not initials. On preview,
  // the member chip is also masked by its shape (below), whatever it holds.
  for (const avatar of document.querySelectorAll("[aria-hidden='true']")) {
    if (avatar.childElementCount > 0 || !/^[\p{L}\p{M}\p{N}?_.-]{1,3}$/u.test(clean(avatar.textContent))) continue;
    const holder = avatar.parentElement;
    const ownText = holder
      ? [...holder.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue).join("").trim()
      : "";
    if (ownText) mark(holder);
  }
  // Fields the admin marks as personal data.
  for (const field of document.querySelectorAll("[data-pii]")) mark(field);
  if (maskPanels) {
    for (const panel of document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true']")) mark(panel);
    // A member page (MemberRoute: the hub and every ?section= page) draws the
    // member's name, or their user ID when they have no name, in four places.
    // Each is masked whole by the structure that draws it, never by its text.
    // 1. The hub header (hub only): full name, initials and username.
    const hubHeaders = document.querySelectorAll("section[aria-label='Member']");
    for (const header of hubHeaders) mark(header);
    // 2. The DrillHeader chip (section pages): beside the page title (h1), an
    //    element holding an aria-hidden avatar drawn as text, then
    //    "<name> · <username>". It is masked whatever the avatar holds ("66",
    //    "น้", "😀"). The page action's aria-hidden icon has no text.
    const drillChips = [...document.querySelectorAll("h1")].flatMap((title) =>
      [...(title.parentElement?.children ?? [])].filter((el) =>
        [...el.children].some((child) => child.getAttribute("aria-hidden") === "true" && clean(child.textContent)),
      ),
    );
    for (const chip of drillChips) mark(chip);
    // The address: /withdraw/<id> anywhere in the path, so a base path
    // (NEXT_PUBLIC_BASE_PATH), a trailing slash or a deeper page still
    // counts. When unsure it is a member page: masking more is the safe side.
    const here = location.pathname.replace(/\/+$/, "");
    const hubPath = /^.*?\/withdraw\/[^/]+/.exec(here)?.[0];
    if (hubPath || hubHeaders.length > 0 || drillChips.length > 0) {
      // 3. The frame breadcrumb, which ends with the member's name
      //    ("Users › GoGoCash users › Somchai Jaidee › Login history").
      for (const crumbs of document.querySelectorAll("nav[aria-label='Breadcrumb']")) mark(crumbs);
      // 4. Every link back to the member's hub (same origin and path, no
      //    section), which is how a section page's back link is drawn.
      const hub = hubPath ?? here;
      for (const link of document.querySelectorAll("a[href]")) {
        let to = null;
        try {
          to = new URL(link.getAttribute("href"), location.href);
        } catch {
          continue;
        }
        const toHub = to.origin === location.origin && to.pathname.replace(/\/+$/, "") === hub && !to.searchParams.has("section");
        if (toHub) mark(link);
      }
    }
    // A stacked card's heading (below 768px): the row's title, such as
    // "Membership of <name>", "Admin <name>" or "Score of <member>".
    for (const heading of document.querySelectorAll("li[data-row-key] [data-row-anchor]")) mark(heading);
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

/**
 * Makes every page in this context start with the admin's own saved theme
 * (localStorage "theme" = "dark", what its Light / Dark toggle stores and what
 * its inline theme script reads before the first paint), and the browser's
 * dark color scheme as a second signal. It runs in the page's own browser
 * profile before any script: it is a browser-side setting, not a request, and
 * the admin never sees a write. Only the admin origin is touched.
 */
export async function applyTheme(context, base, theme) {
  if (theme !== "dark") return;
  await context.addInitScript((origin) => {
    try {
      if (location.origin === origin) localStorage.setItem("theme", "dark");
    } catch {
      // blocked storage: the color scheme below still asks for dark
    }
  }, base.origin);
}

/**
 * Opens one page and state, masks personal data, and takes a full-page
 * screenshot. If the mask cannot be applied, no screenshot is written.
 */
export async function capture({ context, base, url, routeLabel, state, viewport, theme = "light", path, secrets }) {
  // Decided here from the base, not by the caller: preview data is real, so
  // open side panels, the member header, stacked card headings and a member
  // page's breadcrumb and back link are masked whole there.
  const maskPanels = maskPanelsFor(base);
  const page = await context.newPage();
  guardPage(page);
  const consoleErrors = [];
  let pageErrors = 0;
  const failedCalls = [];
  let status = null;
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(safeLine(message.text(), secrets, 300));
  });
  page.on("pageerror", () => {
    pageErrors += 1;
  });
  page.on("response", (response) => {
    try {
      const target = new URL(response.url());
      if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
        status = response.status();
      }
      if (target.host === base.host && response.status() >= 400) {
        failedCalls.push(`${response.status()} ${target.pathname}`);
      }
    } catch {
      // ignore unparsable URLs
    }
  });

  let note = null;
  try {
    await page.goto(url, { waitUntil: "networkidle", timeout: 45_000 });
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
  // The theme the page really drew (the admin's theme script puts "dark" on
  // <html>), so a dark shot is never labelled by the request alone.
  const drawnTheme = await page
    .evaluate(() => (document.documentElement.classList.contains("dark") ? "dark" : "light"))
    .catch(() => null);
  // A state may have scrolled the page to reach its control. Sticky bars are
  // drawn where the page is scrolled to, so go back to the top first.
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await page.waitForTimeout(300);
  const tag = () => page.evaluate(tagPersonalData, { attribute: MASK_ATTRIBUTE, maskPanels }).catch(() => -1);
  let masked = await tag();
  if (masked < 0) {
    await settle(page);
    masked = await tag();
  }
  const maskFailed = !(masked >= 0);
  if (!maskFailed) {
    await page.screenshot({
      path,
      fullPage: true,
      animations: "disabled",
      mask: [page.locator(`[${MASK_ATTRIBUTE}]`)],
      maskColor: "#C026D3",
    });
  }
  await page.close();
  return {
    route: routeLabel,
    state: state?.name ?? "default",
    width: viewport.width,
    theme,
    drawnTheme,
    status,
    landedPath: landed.pathname,
    landedHostIsAccess: normalizeHost(landed.hostname).endsWith(".cloudflareaccess.com"),
    redesignKit,
    masked,
    maskFailed,
    written: !maskFailed,
    consoleErrors,
    pageErrors,
    failedCalls,
    stateError,
    note,
  };
}
