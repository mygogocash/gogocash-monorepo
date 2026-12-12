/**
 * Pure helpers for preview-check.mjs (#5307): argument parsing, the base-URL
 * guard, the per-request decision, the manifest check, the named-state
 * grammar, secret redaction, and the card comment. Nothing here touches the
 * network, the keychain or a browser, so every rule that keeps the run safe is
 * unit-tested in preview-check.test.mjs.
 */
import { parseArgs } from "node:util";

export const DEFAULT_BASE = "https://admin-preview.gogocash.co";
/** Screenshots go to this private repo only. There is no flag to change it. */
export const REPO = "mygogocash/gogocash-monorepo";
/** Keychain service of the preview test admin's password (account = its email). */
export const KEYCHAIN_SERVICE = "gogocash-preview-admin";
/** Keychain service of the Cloudflare Access service token (accounts client-id, client-secret). */
export const ACCESS_KEYCHAIN_SERVICE = "gogocash-preview-cf-access";
/** A non-default keychain service must end with this, and only a local base may use one. */
export const LOCALTEST_SUFFIX = "-localtest";
/** The keychain is read with this binary, by absolute path. */
export const SECURITY_BIN = "/usr/bin/security";
/** The only session role a run may use. */
export const REQUIRED_ROLE = "viewer";
/** gh accepts at most 50 attachments per comment. */
export const MAX_SHOTS = 50;
export const MIN_WIDTH = 320;
export const MAX_WIDTH = 2560;
export const DEFAULT_WIDTH = 1280;
export const MOBILE_WIDTH = 390;
export const MANIFEST_SCHEMA = "gogocash.env-manifest/1";
/** The API hosts a preview admin build may call. Anything else is refused before sign-in. */
const PREVIEW_API_HOSTS = new Set(["api-preview.gogocash.co", "api-staging.gogocash.co"]);

/**
 * Production hosts. A run refuses them as its base, and the route guard aborts
 * and counts any request to them. Chrome cannot resolve them either: its
 * resolver resolves nothing but ALLOWED_THIRD_PARTY_HOSTS. The member capture
 * refuses the same hosts (productionResolverRules).
 */
const PRODUCTION_HOSTS = [
  "admin.gogocash.co",
  "admin-beta.gogocash.co",
  "api.gogocash.co",
  "api-beta.gogocash.co",
  "app.gogocash.co",
  "beta.gogocash.co",
  "gogocash.co",
  "www.gogocash.co",
  "gogocash-admin-production.up.railway.app",
  "gogocash-api-production.up.railway.app",
];

/**
 * The only names Chrome may resolve. Everything else, the admin host and every
 * production host included, fails in Chrome's resolver, so a request that
 * escapes the route guard (a pagehide beacon, a keepalive fetch, a shared
 * worker, a WebSocket, a redirect hop) never leaves the browser. Admin-host
 * requests are routed and served from Node, so the admin still renders.
 * Preview's catalog media and the admin's placeholder image host only; an
 * image from any other host shows as broken (listed in the run report).
 */
const ALLOWED_THIRD_PARTY_HOSTS = ["media-staging.gogocash.co", "placehold.co"];

/** The only remote hosts a run may use as its base: the preview admin and its staging alias. */
const PREVIEW_HOSTS = new Set(["admin-preview.gogocash.co", "admin-staging.gogocash.co"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * POST routes that only read, called by admin pages as they load. Matched on
 * the admin host after the BFF (/api/backend) or mock (/api/mock) prefix.
 * Each one was traced in apps/api: none writes business data. The withdraw
 * routes and list-mycashback-users also write an admin-read activity row (ids
 * and counts); getConversionInWithdraw writes nothing. Every other POST, PUT,
 * PATCH or DELETE is aborted.
 */
const READ_POST_PATHS = [
  /^\/admin\/getConversionInWithdraw$/,
  /^\/admin\/list-mycashback-users$/,
  /^\/withdraw\/check-admin\/[A-Za-z0-9_-]+$/,
  /^\/withdraw\/list-check-admin\/[A-Za-z0-9_-]+$/,
  /^\/withdraw\/check-my-cashback-admin\/[A-Za-z0-9_-]+$/,
];
const API_PREFIXES = ["/api/backend", "/api/mock"];

/**
 * Environment that makes Playwright or Node log protocol traffic (the sign-in
 * form, headers, cookies) straight to stderr or a file, past redact(). Removed
 * before Playwright loads, whatever the value.
 */
const DEBUG_ENV_NAMES = new Set([
  "DEBUG",
  "DEBUG_FILE",
  "DEBUG_COLORS",
  "DEBUG_DEPTH",
  "DEBUG_HIDE_DATE",
  "DEBUG_SHOW_HIDDEN",
  "NODE_DEBUG",
  "PWDEBUG",
  "PWDEBUGIMPL",
  "LOG_STREAM",
  "LOG_TOKENS",
]);
// SELENIUM_REMOTE_URL makes chromium.launch() drive a remote grid, which would
// send the page, its cookies and the screenshots off this Mac.
const DEBUG_ENV_PREFIXES = ["PW_", "PWTEST_", "PWDEBUG", "SELENIUM_"];

export class UsageError extends Error {}
export class RefusalError extends Error {}

/**
 * The keychain binary: /usr/bin/security, by absolute path. Tests may swap it
 * through PREVIEW_CHECK_SECURITY_BIN, and only for a local base.
 */
export function securityBinary(base, env = process.env) {
  const override = env.PREVIEW_CHECK_SECURITY_BIN;
  return override && base?.kind === "local" ? override : SECURITY_BIN;
}

/**
 * Wraps the Node request context so it can talk only to the exact admin
 * origin (scheme, host and port). Anything else is refused before a byte is
 * sent. The Access token is attached per request, and only to https requests
 * on that origin, so it can never travel in cleartext or to another host.
 */
export function makeAdminApi(api, base, accessHeaders = null) {
  const origin = base.origin;
  const target = (url) => {
    let parsed;
    try {
      parsed = new URL(url, `${origin}/`);
    } catch {
      throw new RefusalError("REFUSED: an unreadable URL; nothing sent.");
    }
    if (parsed.origin !== origin) {
      throw new RefusalError(`REFUSED: ${parsed.origin} is not the admin origin ${origin}; nothing sent.`);
    }
    return parsed;
  };
  const withAccess = (parsed, headers) =>
    accessHeaders && parsed.protocol === "https:" ? { ...(headers ?? {}), ...accessHeaders } : { ...(headers ?? {}) };
  // maxRedirects is forced to 0 and set last, so no caller can turn it back
  // on: Playwright would replay the headers (the token) and a 307's body (the
  // password) to wherever a redirect points.
  const call = (method) => async (url, opts = {}) => {
    const parsed = target(url);
    return api[method](parsed.toString(), { ...opts, headers: withAccess(parsed, opts.headers), maxRedirects: 0 });
  };
  return {
    origin,
    get: call("get"),
    post: call("post"),
    fetch: call("fetch"),
    storageState: () => api.storageState(),
    dispose: () => api.dispose(),
  };
}

/** Preview data is real: open side panels, the member header, stacked card headings and a member page's breadcrumb and back link are masked whole. Mock data is fake. */
export function maskPanelsFor(base) {
  return base?.kind !== "local";
}

/** Deletes every debug, logging or remote-browser variable from env. Returns the names removed. */
export function scrubDebugEnv(env = process.env) {
  const removed = [];
  for (const name of Object.keys(env)) {
    if (DEBUG_ENV_NAMES.has(name) || DEBUG_ENV_PREFIXES.some((p) => name.startsWith(p))) {
      delete env[name];
      removed.push(name);
    }
  }
  return removed;
}

export function normalizeHost(hostname) {
  return String(hostname ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.+$/, "");
}

/** Any Railway service whose name ends in -production is production too. */
const PRODUCTION_RAILWAY_SUFFIX = "-production.up.railway.app";

export function isProductionHost(hostname, extra = []) {
  const host = normalizeHost(hostname);
  return (
    PRODUCTION_HOSTS.includes(host) ||
    host.endsWith(PRODUCTION_RAILWAY_SUFFIX) ||
    extra.map(normalizeHost).includes(host)
  );
}

/**
 * The hosts isProductionHost refuses, as Chrome --host-resolver-rules entries
 * that make each one fail to resolve: `MAP <name> ~NOTFOUND` for every
 * production name, every `extra` name and any `*-production.up.railway.app`.
 * Chrome lowercases a name before it compares, but keeps a trailing dot, so
 * each name gets a second rule written with one. The admin check does not need
 * these (it resolves nothing but its allowlist); the member capture does,
 * because its screens load many third-party hosts.
 */
export function productionResolverRules(extra = []) {
  const extras = extra.map(normalizeHost);
  for (const host of extras) {
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) {
      throw new RefusalError(`REFUSED: ${JSON.stringify(host)} is not a plain host name.`);
    }
  }
  return [...PRODUCTION_HOSTS, ...extras, `*${PRODUCTION_RAILWAY_SUFFIX}`].flatMap((name) => [
    `MAP ${name} ~NOTFOUND`,
    `MAP ${name}. ~NOTFOUND`,
  ]);
}

/**
 * Chrome --host-resolver-rules: resolve nothing (`MAP * ~NOTFOUND`) except the
 * allowed third parties. allowHosts is for tests; a production host or the
 * admin host can never be excluded.
 */
export function resolverRules({ allowHosts = [], adminHost = null } = {}) {
  const admin = adminHost ? normalizeHost(String(adminHost).split(":")[0]) : null;
  const hosts = [...ALLOWED_THIRD_PARTY_HOSTS, ...allowHosts.map(normalizeHost)];
  for (const host of hosts) {
    if (!host || host.includes("*") || isProductionHost(host) || host === admin) {
      throw new RefusalError(`REFUSED: ${host || "an empty host"} cannot be resolvable in Chrome.`);
    }
  }
  return ["MAP * ~NOTFOUND", ...hosts.map((host) => `EXCLUDE ${host}`)].join(", ");
}

/** Chrome launch arguments: the resolver allowlist, and no proxy (a proxy would resolve names itself). */
export function chromeArgs(options = {}) {
  return [`--host-resolver-rules=${resolverRules(options)}`, "--no-proxy-server"];
}

/**
 * Validates --base. Production is refused first, by name, so the message is
 * unambiguous; then only the preview admin (https) or a local admin passes.
 * Returns { origin, host, kind } where kind is "preview" or "local".
 */
export function assertAllowedBase(raw) {
  let url;
  try {
    url = new URL(String(raw ?? "").trim());
  } catch {
    throw new UsageError(`--base is not a URL: ${String(raw)}`);
  }
  const hostname = normalizeHost(url.hostname);
  if (isProductionHost(hostname)) {
    throw new RefusalError(
      `REFUSED: ${hostname} is a production host. This check runs on the preview admin only.`,
    );
  }
  if (url.username || url.password) {
    throw new RefusalError("REFUSED: --base must not carry a user or password.");
  }
  if (url.pathname !== "/" || url.search || url.hash) {
    throw new UsageError(
      "--base is an origin only, for example https://admin-preview.gogocash.co; pass routes with --page.",
    );
  }
  if (LOCAL_HOSTS.has(hostname)) {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new UsageError("--base must be http or https.");
    }
    return { origin: url.origin, host: url.host, kind: "local" };
  }
  if (PREVIEW_HOSTS.has(hostname)) {
    if (url.protocol !== "https:") {
      throw new RefusalError("REFUSED: the preview admin is reached over https only.");
    }
    if (url.port) {
      throw new RefusalError("REFUSED: the preview admin takes no port.");
    }
    return { origin: url.origin, host: url.host, kind: "preview" };
  }
  throw new RefusalError(
    `REFUSED: ${hostname} is not the preview admin (${[...PREVIEW_HOSTS].join(", ")}) or a local admin.`,
  );
}

/**
 * What the browser may do with one request. Production hosts and every method
 * but GET, HEAD and OPTIONS are aborted, except the read-only POSTs above on
 * the admin host. The label is method, host and path, never the query.
 */
export function decideRequest({ method, url, baseHost, extraProductionHosts = [] }) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { action: "abort", kind: "write", label: "unparsable URL" };
  }
  const verb = String(method ?? "").toUpperCase();
  if (parsed.protocol === "data:" || parsed.protocol === "blob:") {
    return READ_METHODS.has(verb)
      ? { action: "continue", kind: "ok", label: parsed.protocol }
      : { action: "abort", kind: "write", label: `${verb} ${parsed.protocol}` };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { action: "abort", kind: "write", label: `${verb} ${parsed.protocol}` };
  }
  const host = normalizeHost(parsed.hostname);
  const label = `${verb} ${host}${parsed.pathname}`;
  if (isProductionHost(host, extraProductionHosts)) {
    return { action: "abort", kind: "production", label };
  }
  if (/^\/api\/auth\/signout(?:\/|$)/.test(parsed.pathname)) {
    return { action: "abort", kind: "write", label };
  }
  if (READ_METHODS.has(verb)) return { action: "continue", kind: "ok", label };
  if (verb === "POST" && parsed.host === baseHost) {
    const prefix = API_PREFIXES.find((p) => parsed.pathname.startsWith(`${p}/`));
    const rest = prefix ? parsed.pathname.slice(prefix.length) : null;
    if (rest && READ_POST_PATHS.some((re) => re.test(rest))) {
      return { action: "continue", kind: "read-post", label };
    }
  }
  return { action: "abort", kind: "write", label };
}

/**
 * The manifest must prove the build calls the preview API before the password
 * is sent anywhere. On preview it is required and exact; locally it is
 * optional, but a production API host is still refused.
 */
export function validateManifest(manifest, kind) {
  if (kind === "preview") {
    if (!manifest) {
      throw new RefusalError(
        "REFUSED: the preview admin served no readable /env-manifest.json, so its API host cannot be confirmed. Not signing in.",
      );
    }
    if (manifest.schema !== MANIFEST_SCHEMA || manifest.app !== "admin") {
      throw new RefusalError("REFUSED: /env-manifest.json is not an admin manifest. Not signing in.");
    }
    if (!PREVIEW_API_HOSTS.has(manifest.apiHost ?? "")) {
      throw new RefusalError(
        `REFUSED: this admin build calls ${manifest.apiHost ?? "no API"}, not ${[...PREVIEW_API_HOSTS].join(" or ")}. Not signing in.`,
      );
    }
    return;
  }
  if (manifest?.apiHost && isProductionHost(manifest.apiHost)) {
    throw new RefusalError(
      `REFUSED: this admin build calls the production API (${manifest.apiHost}). Not signing in.`,
    );
  }
}

/** Keeps only well-formed manifest fields; anything else becomes null. */
export function sanitizeManifest(body) {
  if (!body || typeof body !== "object") return null;
  let apiHost = null;
  try {
    apiHost = normalizeHost(new URL(body.apiUrl).hostname) || null;
  } catch {
    apiHost = null;
  }
  const commit = typeof body.commit === "string" && /^[0-9a-f]{7,40}$/.test(body.commit) ? body.commit : null;
  const builtAt =
    typeof body.builtAt === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(body.builtAt)
      ? body.builtAt
      : null;
  return {
    schema: typeof body.schema === "string" ? body.schema : null,
    app: typeof body.app === "string" ? body.app : null,
    apiHost,
    commit,
    builtAt,
  };
}

const SIGN_IN_ERRORS = {
  CredentialsSignin: "the email or password was refused",
  AdminSignInRateLimited: "sign-in is rate limited; wait 15 minutes",
  AccessDenied: "access was denied",
  Configuration: "the admin's sign-in is misconfigured",
};

/** A sign-in failure as a known code. Server text is never printed. */
export function describeSignInError(code, status) {
  if (typeof code === "string" && Object.hasOwn(SIGN_IN_ERRORS, code)) {
    return `${code}: ${SIGN_IN_ERRORS[code]}`;
  }
  return `an unexpected answer (HTTP ${Number.isInteger(status) ? status : "?"})`;
}

/** An admin route such as /conversion or /quest/rank-prizes?tab=x. */
export function parseRoute(raw) {
  const route = String(raw ?? "").trim();
  if (!route.startsWith("/") || route.startsWith("//")) {
    throw new UsageError(
      `--page takes a route that starts with one "/", for example /conversion (got "${route}").`,
    );
  }
  if (/[\s\\]/.test(route) || route.length > 300) {
    throw new UsageError(`--page has spaces, a backslash or is too long: "${route}".`);
  }
  const path = route.split(/[?#]/)[0];
  if (path.split("/").some((segment) => segment === "..")) {
    throw new UsageError(`--page must not contain "..": "${route}".`);
  }
  if (/^\/(?:api|signout|logout)(?:\/|$)/i.test(path)) {
    throw new UsageError(`--page must be an admin screen, not ${path}.`);
  }
  return route;
}

/**
 * --states grammar, ";" between states: `name=kind:arg`. Each kind can press
 * only one kind of control, so nothing that saves can be reached:
 *   query:<k=v&k2=v2>   open the page with these query parameters
 *   click:<name>        press a TAB or LINK with this exact name (never a button)
 *   row:<n>             press the View or Open button of data row n (1-based)
 */
export function parseStates(specs) {
  const list = (Array.isArray(specs) ? specs : [specs])
    .filter((s) => s !== undefined && s !== null)
    .flatMap((s) => String(s).split(";"))
    .map((s) => s.trim())
    .filter(Boolean);
  const seen = new Set();
  return list.map((item) => {
    const eq = item.indexOf("=");
    const name = eq > 0 ? item.slice(0, eq).trim() : "";
    const rest = eq > 0 ? item.slice(eq + 1) : "";
    const colon = rest.indexOf(":");
    const kind = colon > 0 ? rest.slice(0, colon).trim() : "";
    const arg = colon > 0 ? rest.slice(colon + 1).trim() : "";
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/i.test(name)) {
      throw new UsageError(
        `State "${item}": the name before "=" must be letters, digits or "-" (e.g. approved=query:status=approved).`,
      );
    }
    if (name.toLowerCase() === "default" || seen.has(name.toLowerCase())) {
      throw new UsageError(`State name "${name}" is reserved or repeated.`);
    }
    seen.add(name.toLowerCase());
    if (kind === "query") {
      const params = new URLSearchParams(arg);
      if (!arg || [...params.keys()].length === 0) {
        throw new UsageError(`State "${name}": query: needs parameters, e.g. query:status=approved.`);
      }
      return { name, kind, arg: params.toString() };
    }
    if (kind === "click") {
      if (!arg || arg.length > 80) {
        throw new UsageError(`State "${name}": click: needs the tab's or link's visible name.`);
      }
      return { name, kind, arg };
    }
    if (kind === "row") {
      const n = Number(arg);
      if (!Number.isInteger(n) || n < 1 || n > 50) {
        throw new UsageError(`State "${name}": row: takes a row number from 1 to 50.`);
      }
      return { name, kind, arg: n };
    }
    throw new RefusalError(
      `REFUSED: state "${name}" has kind "${kind}". Only query:, click: (tabs and links) and row: (View or Open) exist; nothing else is pressed.`,
    );
  });
}

/** The accessible name a row: state may press: View or Open, optionally followed by more words. */
export const ROW_OPENER_NAME = /^(?:view|open)(?:\s|$)/i;

const USAGE = `Usage: node .claude/skills/gogocash-preview-check/scripts/preview-check.mjs <capture | post>

Capture (signs in, takes masked screenshots, writes a run folder, never posts):
  --page <route> [--page <route> ...] [--states "<name>=<kind>:<arg>;..."]
  [--card <n>] [--base <url>] [--mobile] [--widths <list>] [--dark] [--out <dir>]
  [--keychain-service <name>]

  --page        admin route, repeatable or comma-separated (/conversion,/quest/rank-prizes)
  --states      named views, ";" between them: query:<k=v>, click:<tab or link>, row:<n>
  --card        the card number, used in the folder name and the printed post command
  --base        admin origin (default ${DEFAULT_BASE}); production is refused
  --mobile      also capture at 390 wide (an alias for adding 390 to the widths)
  --widths      comma-separated widths to capture, each ${MIN_WIDTH} to ${MAX_WIDTH} (390,768,1024,1280);
                replaces the default 1280, so list 1280 to keep it
  --dark        capture every page, state and width again with the dark theme
                (the admin's own saved choice, set in the browser only; no request is sent)
  --out         run folder (default .verify-evidence/preview-check/<stamp>)
  --keychain-service  required for a local base, and only there: a service ending in ${LOCALTEST_SUFFIX}

Post (no browser, no sign-in: posts the folder you checked, exactly as captured):
  --post <run folder> --card <n> [--verdict pass|defect] [--note <text>]

Env: PREVIEW_ADMIN_EMAIL (the test admin's email). The password is read only from
the macOS keychain: ${SECURITY_BIN} find-generic-password -s ${KEYCHAIN_SERVICE} -a "$PREVIEW_ADMIN_EMAIL" -w`;

export function usage() {
  return USAGE;
}

function parseCard(raw) {
  if (raw === undefined) return null;
  if (!/^[1-9][0-9]{0,6}$/.test(raw)) throw new UsageError("--card is an issue or PR number.");
  return Number(raw);
}

function parseVerdict(v) {
  let verdict = null;
  if (v.verdict !== undefined) {
    if (v.verdict !== "pass" && v.verdict !== "defect") throw new UsageError("--verdict is pass or defect.");
    verdict = v.verdict;
  }
  if (verdict === "defect" && !v.note) throw new UsageError("--verdict defect needs --note naming the defect.");
  const note = v.note ? String(v.note).replace(/[\r\n]+/g, " ").slice(0, 500) : null;
  return { verdict, note };
}

/**
 * Parses argv into validated options. Throws UsageError or RefusalError.
 * mode "capture" signs in and writes a run folder; it never posts.
 * mode "post" posts a checked run folder; it never opens a browser or signs in.
 */
export function parseCli(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        page: { type: "string", multiple: true },
        states: { type: "string", multiple: true },
        card: { type: "string" },
        base: { type: "string" },
        mobile: { type: "boolean" },
        widths: { type: "string", multiple: true },
        dark: { type: "boolean" },
        verdict: { type: "string" },
        note: { type: "string" },
        out: { type: "string" },
        post: { type: "string" },
        "keychain-service": { type: "string" },
        "dry-run": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (err) {
    throw new UsageError(String(err?.message ?? err));
  }
  const v = parsed.values;
  if (v.help) return { help: true };
  if (v["dry-run"]) {
    throw new UsageError(
      "--dry-run is gone: a capture run never posts. Check its screenshots, then post that folder with --post <run folder> --card <n>.",
    );
  }

  if (v.post !== undefined) {
    for (const flag of ["page", "states", "base", "mobile", "widths", "dark", "out", "keychain-service"]) {
      if (v[flag] !== undefined) throw new UsageError(`--post takes only --card, --verdict and --note, not --${flag}.`);
    }
    const card = parseCard(v.card);
    if (card === null) throw new UsageError("--post needs --card <n>.");
    if (!v.post.trim()) throw new UsageError("--post needs the run folder.");
    return { help: false, mode: "post", runDir: v.post, card, ...parseVerdict(v) };
  }
  if (v.verdict !== undefined || v.note !== undefined) {
    throw new UsageError("--verdict and --note belong to --post: judge the screenshots first.");
  }

  // The base is checked first: a production URL is refused before anything
  // else is read, including the keychain.
  const base = assertAllowedBase(v.base ?? DEFAULT_BASE);

  const pages = (v.page ?? [])
    .flatMap((p) => p.split(","))
    .map((p) => p.trim())
    .filter(Boolean)
    .map(parseRoute);
  if (pages.length === 0) throw new UsageError("Give at least one --page.");

  const states = parseStates(v.states ?? []);
  const card = parseCard(v.card);

  // A local base never reads the real preview item: it must name a -localtest
  // service. A named service is allowed nowhere else.
  let keychainService = KEYCHAIN_SERVICE;
  const named = v["keychain-service"];
  const namedOk =
    typeof named === "string" && named.endsWith(LOCALTEST_SUFFIX) && /^[A-Za-z0-9._-]{1,80}$/.test(named);
  if (base.kind === "local") {
    if (!namedOk) {
      throw new RefusalError(
        `REFUSED: a local base needs --keychain-service <name>${LOCALTEST_SUFFIX}; it never reads the real ${KEYCHAIN_SERVICE} item.`,
      );
    }
    keychainService = named;
  } else if (named !== undefined) {
    throw new RefusalError(`REFUSED: --keychain-service is for a local admin only.`);
  }

  const widths = parseWidths(v.widths, v.mobile === true);
  const viewports = widths.map(viewportFor);
  const themes = v.dark ? ["light", "dark"] : ["light"];
  const shotCount = pages.length * (1 + states.length) * viewports.length * themes.length;
  if (shotCount > MAX_SHOTS) {
    throw new UsageError(
      `${shotCount} screenshots is more than one comment can carry (${MAX_SHOTS}); split the run.`,
    );
  }

  return {
    help: false,
    mode: "capture",
    base,
    pages,
    states,
    card,
    out: v.out ?? null,
    keychainService,
    viewports,
    themes,
  };
}

/** Phone widths get a phone-shaped window; the page is captured full height either way. */
export function viewportFor(width) {
  return { width, height: width < 768 ? 844 : 800 };
}

/**
 * The browser context of one width and theme. The color scheme is the second
 * theme signal: with no saved choice, the admin's theme script follows it.
 * No storage state: Chrome holds no cookie.
 */
export function contextOptions(viewport, theme) {
  return {
    viewport,
    deviceScaleFactor: 1,
    serviceWorkers: "block",
    colorScheme: theme === "dark" ? "dark" : "light",
  };
}

/**
 * The widths a capture runs at, in the order given, with no repeats.
 * --widths replaces the default 1280. --mobile adds 390 (the old behavior with
 * no --widths is 1280 then 390). Each width is a whole number from 320 to 2560.
 */
export function parseWidths(raw, mobile) {
  let widths;
  if (raw === undefined) {
    widths = [DEFAULT_WIDTH];
  } else {
    const parts = raw.flatMap((r) => String(r).split(",")).map((p) => p.trim());
    if (parts.length === 0 || parts.some((p) => p === "")) {
      throw new UsageError("--widths is a comma-separated list of widths, such as 390,768,1024,1280.");
    }
    widths = parts.map((p) => {
      if (!/^[0-9]{1,5}$/.test(p)) throw new UsageError(`--widths: "${p.slice(0, 20)}" is not a whole number.`);
      const n = Number(p);
      if (n < MIN_WIDTH || n > MAX_WIDTH) {
        throw new UsageError(`--widths: ${n} is outside ${MIN_WIDTH} to ${MAX_WIDTH}.`);
      }
      return n;
    });
  }
  if (mobile) widths.push(MOBILE_WIDTH);
  return [...new Set(widths)];
}

export function isEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value ?? ""));
}

/**
 * Removes secret material from any text before it is printed or written.
 * Known values (the password, the Access token) are cut in every encoding a
 * log line could carry them in; tokens and auth headers are cut by shape.
 */
export function redact(input, secrets = []) {
  let out = String(input ?? "");
  for (const secret of secrets) {
    if (typeof secret !== "string" || secret.length < 4) continue;
    const forms = new Set([
      secret,
      encodeURIComponent(secret),
      new URLSearchParams({ x: secret }).toString().slice(2),
      JSON.stringify(secret).slice(1, -1),
      Buffer.from(secret).toString("base64"),
    ]);
    for (const form of forms) out = out.split(form).join("[REDACTED]");
  }
  return out
    .replace(/eyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]*/g, "[REDACTED-JWT]")
    .replace(/\b(Bearer)\s+[^\s"',;]+/gi, "$1 [REDACTED]")
    .replace(
      /((?:__Secure-|__Host-)?next-auth\.(?:session-token|csrf-token|callback-url|pkce\.code_verifier|state)(?:\.\d+)?=)[^;\s"']+/gi,
      "$1[REDACTED]",
    )
    .replace(/(CF_Authorization=)[^;\s"']+/gi, "$1[REDACTED]")
    .replace(
      /((?:cf-access-client-id|cf-access-client-secret|cf-access-jwt-assertion|cf-access-token|authorization|cookie|set-cookie|x-admin-forwarder)["']?\s*[:=]\s*["']?)[^\n"']+/gi,
      "$1[REDACTED]",
    )
    .replace(
      /("(?:password|csrfToken|token|accessToken|refreshToken|access_token|refresh_token|sessionToken)"\s*:\s*")[^"]*(")/gi,
      "$1[REDACTED]$2",
    )
    .replace(
      /\b(password|csrfToken|token|access_token|refresh_token)=[^&\s"']+/gi,
      "$1=[REDACTED]",
    );
}

/** Redacts first, then cuts, so a truncated secret can never slip past redact(). */
export function safeLine(input, secrets = [], max = 300) {
  // eslint-disable-next-line no-control-regex
  return redact(input, secrets).replace(/\x1b\[[0-9;]*m/g, "").slice(0, max);
}

/** File-safe name for a route, e.g. /quest/rank-prizes -> quest-rank-prizes. */
export function routeSlug(route) {
  const slug = String(route)
    .replace(/^\/+/, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 60);
  return slug || "home";
}

/** NN-route[--state]-width.png for light, NN-route[--state]-width-dark.png for dark. */
export function shotFileName(index, route, stateName, width, theme = "light") {
  const n = String(index).padStart(2, "0");
  const state = stateName && stateName !== "default" ? `--${stateName.toLowerCase()}` : "";
  const suffix = theme === "dark" ? "-dark" : "";
  return `${n}-${routeSlug(route)}${state}-${width}${suffix}.png`;
}

/** The URL a capture opens: the route, plus the query of a query: state. */
export function targetUrl(origin, route, state) {
  const url = new URL(route, origin);
  if (state?.kind === "query") {
    for (const [k, v] of new URLSearchParams(state.arg)) url.searchParams.set(k, v);
  }
  return url.toString();
}

/** Flags a capture that needs a look, whatever the screenshot shows. */
export function captureProblems(result) {
  const problems = [];
  if (result.landedPath === "/signin") problems.push("landed on /signin (session lost)");
  if (result.landedPath === "/403") problems.push("landed on /403 (role cannot see it)");
  if (result.landedHostIsAccess) problems.push("landed on the Cloudflare Access login");
  if (typeof result.status === "number" && result.status >= 400) {
    problems.push(`page answered ${result.status}`);
  }
  if (!result.redesignKit) problems.push("no redesign kit on the page (piece off?)");
  if (result.pageErrors > 0) problems.push(`${result.pageErrors} uncaught page error(s)`);
  if (result.failedCalls.length > 0) {
    problems.push(`${result.failedCalls.length} failed call(s)`);
  }
  if (result.stateError) problems.push(`state not reached: ${result.stateError}`);
  // drawnTheme is what the page drew; a report from before this check has none.
  const asked = result.theme === "dark" ? "dark" : "light";
  if (result.drawnTheme === "dark" || result.drawnTheme === "light") {
    if (result.drawnTheme !== asked) problems.push(`asked for ${asked}, page drew ${result.drawnTheme}`);
  } else if (result.drawnTheme !== undefined && asked === "dark") {
    problems.push("asked for dark, the page's theme could not be read");
  }
  if (result.maskFailed || !(Number(result.masked) >= 0) || !result.file) {
    problems.push("personal-data mask failed: no screenshot taken");
  }
  return problems;
}

/**
 * Whether a run may be posted. Any blocked production request, any blocked
 * write, or any capture whose personal-data mask failed fails the run: nothing
 * is posted, and a pass is refused. Hosts left off the resolver allowlist
 * (blockedOther) are listed but do not fail the run.
 */
export function postDecision({ blockedProduction = [], blockedWrites = [], blockedInsecure = [], results = [] }) {
  if (blockedProduction.length > 0) {
    return { ok: false, reason: `${blockedProduction.length} request(s) to a production host were blocked` };
  }
  if (blockedInsecure.length > 0) {
    return {
      ok: false,
      reason: `${blockedInsecure.length} request(s) to the admin host on another scheme or port were blocked`,
    };
  }
  if (blockedWrites.length > 0) {
    return { ok: false, reason: `${blockedWrites.length} write request(s) were blocked` };
  }
  const unmasked = results.filter((r) => r.maskFailed || !(Number(r.masked) >= 0) || !r.file).length;
  if (unmasked > 0) {
    return { ok: false, reason: `${unmasked} capture(s) could not be masked for personal data` };
  }
  return { ok: true, reason: null };
}

export const REPORT_TOOL = "gogocash-preview-check";
export const REPORT_SCHEMA = 3;
const SHOT_FILE = /^\d{2}-[a-z0-9-]{1,80}-\d{3,4}(?:-dark)?\.png$/;
const SHA256 = /^[0-9a-f]{64}$/;

/**
 * Checks a run folder's report.json before --post uses it: it must be a
 * report this script wrote, and every screenshot must be the exact file the
 * capture wrote and the agent checked: a plain file (never a symlink) named in
 * the folder, a real PNG, with the SHA-256 recorded at capture. `inspect(file)`
 * returns { kind: "file" | "symlink" | "missing" | "other", png, sha256 }.
 * Returns the report. Throws RefusalError.
 */
export function validateRunReport(report, inspect) {
  if (!report || report.tool !== REPORT_TOOL || report.schema !== REPORT_SCHEMA) {
    throw new RefusalError("REFUSED: this folder has no preview-check report.json from this version of the script.");
  }
  if (!report.base || typeof report.base.origin !== "string" || !["preview", "local"].includes(report.base.kind)) {
    throw new RefusalError("REFUSED: report.json has no valid base.");
  }
  if (!Array.isArray(report.results) || report.results.length === 0) {
    throw new RefusalError("REFUSED: report.json lists no screenshots.");
  }
  for (const key of ["blockedProduction", "blockedWrites", "blockedInsecure", "blockedOther", "allowedPosts"]) {
    if (!Array.isArray(report[key])) throw new RefusalError(`REFUSED: report.json has no ${key} list.`);
  }
  for (const r of report.results) {
    if (r.file === null || r.file === undefined) continue; // a failed mask; postDecision refuses it
    const name = String(r.file).slice(0, 60);
    if (typeof r.file !== "string" || !SHOT_FILE.test(r.file)) {
      throw new RefusalError(`REFUSED: report.json names a screenshot that is not a file in the folder (${name}).`);
    }
    if (typeof r.sha256 !== "string" || !SHA256.test(r.sha256)) {
      throw new RefusalError(`REFUSED: report.json records no SHA-256 for ${name}.`);
    }
    const found = inspect(r.file);
    if (found.kind !== "file") {
      throw new RefusalError(`REFUSED: ${name} is not a plain file in the folder (${found.kind}).`);
    }
    if (!found.png) throw new RefusalError(`REFUSED: ${name} is not a PNG.`);
    if (found.sha256 !== r.sha256) {
      throw new RefusalError(`REFUSED: ${name} changed since the capture; check the folder again or capture a new one.`);
    }
  }
  return report;
}

/** The command that posts a checked run folder. */
export function postCommand({ runDir, card }) {
  const quote = (s) => (/^[A-Za-z0-9_./:#=@-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);
  return `node .claude/skills/gogocash-preview-check/scripts/preview-check.mjs --post ${quote(runDir)} --card ${card ?? "<card>"} --verdict pass|defect --note "<one line>"`;
}

function cell(text) {
  return String(text ?? "")
    .replace(/[|`<>[\]]/g, (c) => `\\${c}`)
    .replace(/[\r\n]+/g, " ")
    .slice(0, 200);
}

/** The card comment. Images are referenced as ./file.png so gh can rewrite them. */
export function buildComment({
  base,
  manifest,
  role,
  startedAt,
  results,
  verdict,
  note,
  blockedWrites,
  blockedProduction,
  blockedInsecure = [],
  blockedOther = [],
  allowedPosts,
}) {
  const lines = [];
  const decision = postDecision({ blockedProduction, blockedWrites, blockedInsecure, results });
  const verdictLine = !decision.ok
    ? `FAIL (${decision.reason})`
    : verdict === "pass"
      ? "Pass"
      : verdict === "defect"
        ? "Defect"
        : "Not judged yet (screenshots only)";
  lines.push(`### Preview check: ${verdictLine}`);
  lines.push("");
  if (base.kind === "local") {
    lines.push(
      `> LOCAL admin (${cell(base.origin)}), not the preview admin. This is a dry proof of the tool, not the preview check.`,
    );
    lines.push("");
  }
  const build = manifest?.commit
    ? `build ${cell(manifest.commit)}${manifest.builtAt ? ` (built ${cell(manifest.builtAt)})` : ""}`
    : "build unknown (no /env-manifest.json)";
  lines.push(
    `Base ${cell(base.origin)} · ${build} · role ${cell(role ?? "unknown")} · ${cell(startedAt)} · preview-check.mjs · personal data masked`,
  );
  lines.push("");
  if (note) {
    lines.push(`**Note:** ${cell(note)}`);
    lines.push("");
  }
  lines.push("| # | Page | State | Width | Theme | Landed | Kit | Console errors | Failed calls | Flags |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|");
  results.forEach((r, i) => {
    const problems = captureProblems(r);
    lines.push(
      `| ${i + 1} | ${cell(r.route)} | ${cell(r.state)} | ${r.width} | ${r.theme === "dark" ? "dark" : "light"} | ${cell(r.landedPath)} ${r.status ?? "-"} | ${r.redesignKit ? "yes" : "no"} | ${r.consoleErrors.length} | ${r.failedCalls.length} | ${problems.length ? cell(problems.join("; ")) : "none"} |`,
    );
  });
  lines.push("");
  lines.push(
    `Read-only run: only GET, HEAD, OPTIONS and ${allowedPosts.length} known read-only POST(s) went out; ${blockedWrites.length} other request(s) were blocked; ${blockedProduction.length} request(s) to a production host were blocked.`,
  );
  const listed = [
    ...blockedProduction.map((l) => `blocked (production): ${l}`),
    ...blockedInsecure.map((l) => `blocked (admin host on another scheme or port): ${l}`),
    ...blockedWrites.map((l) => `blocked (write): ${l}`),
    ...[...new Set(allowedPosts)].map((l) => `allowed read POST: ${l}`),
    ...[...new Set(blockedOther)].map((l) => `not loaded (host not on the allowlist): ${l}`),
  ].slice(0, 30);
  if (listed.length) {
    lines.push("");
    for (const l of listed) lines.push(`- ${cell(l)}`);
  }
  lines.push("");
  results.forEach((r, i) => {
    lines.push(`#### ${i + 1}. ${cell(r.route)} · ${cell(r.state)} · ${r.width}px · ${r.theme === "dark" ? "dark" : "light"}`);
    lines.push("");
    lines.push(
      r.file
        ? `![${cell(r.route)} ${cell(r.state)} ${r.width}px ${r.theme === "dark" ? "dark" : "light"}](./${r.file})`
        : "No screenshot: the personal-data mask failed.",
    );
    lines.push("");
  });
  return lines.join("\n");
}

/** Arguments for `gh issue comment`, run with cwd = the run folder. The repo is fixed. */
export function ghCommentArgs({ card, files }) {
  const args = ["issue", "comment", String(card), "--repo", REPO, "--body-file", "comment.md"];
  for (const file of files) args.push("--attach", `./${file}`);
  return args;
}

/** A copy-paste command for the same post, with cwd made explicit. */
export function ghCommentCommand({ runDir, card, files }) {
  const quote = (s) => (/^[A-Za-z0-9_./:#=@-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);
  const args = ghCommentArgs({ card: card ?? "<card>", files });
  return `cd ${quote(runDir)} && gh ${args.map((a) => (a === "<card>" ? a : quote(a))).join(" ")}`;
}
