// The routing table of the customer web Worker (#6448, Part 1).
//
// It mirrors apps/app/nginx.conf.template one location at a time. The parity
// test in routes.test.ts parses that template and fails when a location, a
// redirect, a map directive, a server setting or a rate limit zone is missing
// here or differs. Data and pure functions only: no network, no Workers API.
//
// What the parity test compares for a location: its match, default_type,
// `types`, charset, expires, add_header lines (name, value, `always`; the page
// content security policy byte for byte), try_files, return, proxy_pass, every
// proxy_set_header, proxy_ssl_server_name, proxy_ssl_name,
// client_max_body_size, limit_req, internal, and nested locations. A nested
// location with no add_header, default_type, charset, expires or `types` of
// its own is compared with what it inherits from its parent. At server level
// it compares root, index, the redirect settings, the maps and the rate limit
// zone, and it fails on a server-level or http-level add_header or expires,
// which nginx would inherit into the locations that have none. It fails on a
// wrong number of arguments for any directive it models.
// Pinned, not modelled: gzip, gzip_types, gzip_vary, gzip_min_length,
// charset_types and listen. The test holds their exact current arguments per
// block, so any edit fails until someone reads this table again. The `if`
// rewrite in `/` is pinned too.
//
// The response headers nginx sends for a rule (expires, `always`, empty
// values) are derived by headers.ts from this table.

export type Header = readonly [name: string, value: string, always: boolean];
export type Kind =
  | "exact-file"
  | "prefix"
  | "regex"
  | "redirect"
  | "status"
  | "proxy"
  | "internal"
  | "page";

export interface Facts {
  defaultType?: string;
  /** `[]` is nginx's `types { }`: the extension table is cleared. */
  types?: string[];
  charset?: string;
  expires?: string;
  headers: Header[];
  tryFiles?: string;
  returns?: { status: number; target?: string };
  proxy?: {
    upstream: string;
    host: string;
    clears: string[];
    /** Every other non-empty proxy_set_header, in template order. */
    sets: Array<[name: string, value: string]>;
    /** `proxy_ssl_server_name on`: SNI is sent. */
    sslServerName: boolean;
    /** `proxy_ssl_name`: the name the upstream certificate is checked for. */
    sslName: string;
    maxBody?: string;
  };
  rateLimit?: string;
  internal?: true;
  nested?: LocationRule[];
  ifs?: Array<{ condition: string; directives: string[][] }>;
}

export interface LocationRule extends Facts {
  kind: Kind;
  /** The modifier and path as the template writes them, such as `= /ads.txt`. */
  match: string;
}

export interface MapDirective {
  source: string;
  variable: string;
  entries: string[][];
}

export interface HostRedirect {
  host: string;
  status: number;
  /** Absolute on purpose; `$request_uri` keeps the path and the query. */
  to: string;
}

/**
 * The page content security policy, byte for byte as the template sends it
 * (`location /`). It holds no `$`, so neither envsubst nor the Dockerfiles'
 * sed (they fill only PORT, FIREBASE_HELPER_HOST and SHARE_API_HOST) can
 * change it: it does not depend on a build argument. The parity test fails on
 * any edit of it in the template.
 */
export const PAGE_CSP =
  "default-src 'self'; base-uri 'none'; object-src 'none'; script-src 'self' 'sha256-wvTQj+cW9BfC9UeIH/h1pERZW6Ea37h07BIyJ8irgo0=' 'sha256-33jwxP9FMs6SlRxrGDx5RO5DJ/4MJTWy4Fz7DdJH+Jc=' 'sha256-67fhrP0+BkBqmgGGXTtgiVO/9EQs3QruYNU/7fnRkI8=' 'sha256-bzYlPWS8Wbg6OhFg1MF3/iYkHlGYB3BCBanckwg+Dhg=' 'sha256-4t9REsPgpm4eHHz71HnPz7Q1hUGmQ4o4loNpdsYAKKk=' https://www.googletagmanager.com https://www.google.com https://apis.google.com https://www.gstatic.com https://www.recaptcha.net https://static.line-scdn.net https://telegram.org https://static.cloudflareinsights.com https://pagead2.googlesyndication.com https://partner.googleadservices.com; connect-src 'self' https://api.gogocash.co https://api-preview.gogocash.co https://api-staging.gogocash.co https://api-beta.gogocash.co https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://apis.google.com https://www.googleapis.com https://www.google.com https://www.recaptcha.net https://gogocash-7518f.firebaseapp.com https://liff-api.line.me https://api.line.me https://access.line.me https://oauth.telegram.org https://www.googletagmanager.com https://www.google-analytics.com https://analytics.google.com https://region1.analytics.google.com https://region1.google-analytics.com https://cloudflareinsights.com https://pagead2.googlesyndication.com https://googleads.g.doubleclick.net https://ep1.adtrafficquality.google https://ep2.adtrafficquality.google; img-src 'self' data: blob: https://api.gogocash.co https://api-preview.gogocash.co https://api-staging.gogocash.co https://media.gogocash.co https://media-staging.gogocash.co https://pub-c616887c1eed4e24b02759b6e995a101.r2.dev https://drive.google.com https://img.involve.asia https://cdn.simpleicons.org https://profile.line-scdn.net https://lh3.googleusercontent.com https://t.me https://www.googletagmanager.com https://www.google-analytics.com https://pagead2.googlesyndication.com https://tpc.googlesyndication.com https://googleads.g.doubleclick.net; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; frame-src 'self' https://www.google.com https://recaptcha.google.com https://www.recaptcha.net https://gogocash-7518f.firebaseapp.com https://access.line.me https://liff.line.me https://oauth.telegram.org https://pagead2.googlesyndication.com https://googleads.g.doubleclick.net https://tpc.googlesyndication.com; worker-src 'self' blob:; manifest-src 'self'; form-action 'self'; frame-ancestors 'self' https://web.telegram.org https://*.telegram.org https://line.me https://*.line.me https://us.posthog.com";

const NOSNIFF: Header = ["X-Content-Type-Options", "nosniff", true];
const HSTS: Header = [
  "Strict-Transport-Security",
  "max-age=31536000; includeSubDomains",
  true,
];
// Cache-Control on file blocks has no `always`, so it is not sent on errors.
const NO_CACHE: Header = ["Cache-Control", "no-cache", false];
const IMMUTABLE: Header = ["Cache-Control", "public, immutable", false];
const FRAME_ANCESTORS =
  "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org https://line.me https://*.line.me";
const MISSING_IS_404 = "$uri =404";
const FORWARDED_FOR: [string, string] = [
  "X-Forwarded-For",
  "$proxy_add_x_forwarded_for",
];
const SHARE = "https://${SHARE_API_HOST}";

function file(
  path: string,
  defaultType: string,
  more: Partial<Facts> = {},
): LocationRule {
  return {
    kind: "exact-file",
    match: `= ${path}`,
    defaultType,
    headers: [NO_CACHE, NOSNIFF],
    tryFiles: MISSING_IS_404,
    ...more,
  };
}
const text = (path: string, type: string, charset = true): LocationRule =>
  file(path, type, { types: [], ...(charset ? { charset: "utf-8" } : {}) });

function share(prefix: string, upstream: string): LocationRule {
  return {
    kind: "proxy",
    match: `^~ ${prefix}`,
    headers: [],
    proxy: {
      upstream: `${SHARE}${upstream}`,
      host: "${SHARE_API_HOST}",
      clears: ["Cookie", "CF-Connecting-IP"],
      sets: [FORWARDED_FOR],
      sslServerName: true,
      sslName: "${SHARE_API_HOST}",
    },
  };
}

function posthog(prefix: string, host: string, path: string): LocationRule {
  return {
    kind: "proxy",
    match: `^~ ${prefix}`,
    headers: [],
    rateLimit: "zone=posthog_ingest burst=40 nodelay",
    proxy: {
      upstream: `https://${host}${path}`,
      host,
      clears: ["Cookie", "Referer"],
      sets: [FORWARDED_FOR],
      sslServerName: true,
      sslName: host,
      maxBody: "1m",
    },
  };
}

const redirect = (path: string, target: string): LocationRule => ({
  kind: "redirect",
  match: `= ${path}`,
  headers: [],
  returns: { status: 301, target },
});

const json = (
  match: string,
  kind: Kind,
  more: Partial<Facts> = {},
): LocationRule => ({
  kind,
  match,
  defaultType: "application/json",
  headers: [NO_CACHE, NOSNIFF],
  tryFiles: MISSING_IS_404,
  ...more,
});

const hashed = (match: string): LocationRule => ({
  kind: "prefix",
  match,
  expires: "1y",
  headers: [IMMUTABLE, NOSNIFF, HSTS],
  tryFiles: MISSING_IS_404,
});

// Template order. nginx picks by rule (see resolveNormalizedLocation), not by order,
// except among regular expressions, where the first match wins.
export const locationRules: LocationRule[] = [
  file("/site.webmanifest", "application/manifest+json"),
  file("/ads.txt", "text/plain"),
  file("/app-ads.txt", "text/plain"),
  text("/sitemap.md", "text/markdown"),
  text("/skills.md", "text/markdown"),
  text("/auth.md", "text/markdown"),
  text("/llms.txt", "text/plain"),
  text("/robots.txt", "text/plain"),
  text("/rss.xml", "application/rss+xml"),
  text("/sitemap.xml", "application/xml"),
  file("/sw.js", "application/javascript"),
  file("/favicon.ico", "image/x-icon", {
    expires: "7d",
    headers: [["Cache-Control", "public", false], NOSNIFF],
  }),
  file("/.well-known/assetlinks.json", "application/json"),
  file("/.well-known/apple-app-site-association", "application/json"),
  text("/.well-known/api-catalog", "application/linkset+json", false),
  json("^~ /.well-known/agent-skills/", "prefix", {
    nested: [
      {
        kind: "regex",
        match: "~ \\.md$",
        types: [],
        defaultType: "text/markdown",
        charset: "utf-8",
        headers: [NO_CACHE, NOSNIFF],
        tryFiles: MISSING_IS_404,
      },
    ],
  }),
  json("^~ /.well-known/", "prefix"),
  hashed("/_expo/"),
  hashed("/assets/"),
  {
    kind: "proxy",
    match: "^~ /__/auth/",
    headers: [
      ["Cache-Control", "no-store", true],
      NOSNIFF,
      HSTS,
      ["Content-Security-Policy", FRAME_ANCESTORS, true],
    ],
    proxy: {
      upstream: "https://${FIREBASE_HELPER_HOST}",
      host: "${FIREBASE_HELPER_HOST}",
      clears: [],
      sets: [FORWARDED_FOR],
      sslServerName: true,
      sslName: "${FIREBASE_HELPER_HOST}",
    },
  },
  posthog("/ingest/static/", "us-assets.i.posthog.com", "/static/"),
  posthog("/ingest/", "us.i.posthog.com", "/"),
  share("/q/", "/share/q/"),
  share("/s/", "/share/s/"),
  share("/i/", "/share/i/"),
  share("/share/og/", "/share/og/"),
  redirect("/privacy-policy", "/privacy-notice"),
  redirect("/term-of-use", "/terms-of-service"),
  redirect("/terms", "/terms-of-service"),
  {
    kind: "status",
    match: "~* \\.map$",
    headers: [],
    returns: { status: 404 },
  },
  {
    ...hashed("~ ^/_expo/static/js/.+\\.js$"),
    kind: "regex",
    types: ["application/javascript js", "text/javascript br"],
    headers: [
      IMMUTABLE,
      ["Vary", "Accept-Encoding", false],
      ["Content-Encoding", "$js_content_encoding", false],
      NOSNIFF,
      HSTS,
    ],
    tryFiles: "$uri$js_br_suffix $uri =404",
  },
  { ...hashed("~ ^/assets/.+\\.ttf$"), kind: "regex", types: ["font/ttf ttf"] },
  {
    kind: "internal",
    match: "^~ /_md/",
    internal: true,
    types: [],
    defaultType: "text/markdown",
    charset: "utf-8",
    headers: [NO_CACHE, ["Vary", "Accept", true], NOSNIFF],
    tryFiles: MISSING_IS_404,
  },
  {
    kind: "page",
    match: "/",
    headers: [
      NO_CACHE,
      ["Content-Security-Policy", PAGE_CSP, true],
      HSTS,
      NOSNIFF,
      ["Referrer-Policy", "strict-origin-when-cross-origin", true],
      [
        "Link",
        '</.well-known/api-catalog>; rel="api-catalog", <https://docs.gogocash.co/>; rel="service-doc", </llms.txt>; rel="describedby"; type="text/plain"',
        true,
      ],
      ["Vary", "Accept", true],
    ],
    tryFiles: "$uri $uri/ $uri.html /index.html",
    // The template's one `if`. Its content is pinned: nginx applies an `if`
    // inside a location as an implicit location, and an add_header or expires
    // in it would change the headers this table derives.
    ifs: [
      {
        condition: "(-f $document_root$markdown_variant)",
        directives: [["rewrite", "^", "$markdown_variant", "last"]],
      },
    ],
  },
];

export const mapDirectives: MapDirective[] = [
  {
    source: "$http_accept",
    variable: "$accepts_markdown",
    entries: [
      ["default", "0"],
      ["~*text/markdown", "1"],
    ],
  },
  {
    source: "$accepts_markdown:$uri",
    variable: "$markdown_variant",
    entries: [
      ["default", ""],
      ["1:/", "/_md/index.md"],
      ["~^1:/(?<md_page>[a-z0-9-]+)/?$", "/_md/$md_page.md"],
    ],
  },
  {
    source: "$http_accept_encoding",
    variable: "$js_br_suffix",
    entries: [
      ["default", ""],
      ["~*\\bbr\\b", ".br"],
    ],
  },
  {
    source: "$uri",
    variable: "$js_content_encoding",
    entries: [
      ["default", ""],
      ["~\\.js\\.br$", "br"],
    ],
  },
];

export const hostRedirects: HostRedirect[] = [
  {
    host: "beta.gogocash.co",
    status: 308,
    to: "https://app.gogocash.co$request_uri",
  },
];

/** `absolute_redirect off` and `port_in_redirect off`: relative Location. */
export const serverSettings: Record<string, string> = {
  absolute_redirect: "off",
  port_in_redirect: "off",
};

/** Server-level `root` and `index`: the directory of the export and its index file. */
export const staticFiles = {
  root: "/usr/share/nginx/html",
  index: "index.html",
};

export const rateLimitZones: string[] = [
  "$binary_remote_addr zone=posthog_ingest:10m rate=10r/s",
];

interface Compiled {
  rule: LocationRule;
  modifier: "=" | "^~" | "~" | "~*" | "";
  path: string;
  regex?: RegExp;
}

/**
 * A nginx (PCRE) regular expression as a JS one, for the two differences that
 * matter for a path: in PCRE `$` also matches before one final newline, and `.`
 * matches every character except a newline (JS also leaves out a carriage
 * return). Both can be reached with `%0A` and `%0D`. Escapes and character
 * classes are left alone. Not translated (the template uses none): `\Z`, `\z`,
 * possessive quantifiers, inline flags.
 */
export function pcre(pattern: string, flags = ""): RegExp {
  let out = "";
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === "\\") {
      out += c + (pattern[i + 1] ?? "");
      i++;
    } else if (inClass) {
      if (c === "]") inClass = false;
      out += c;
    } else if (c === "[") {
      inClass = true;
      out += c;
    } else if (c === ".") {
      out += "[^\\n]";
    } else if (c === "$") {
      out += "(?=\\n?$)";
    } else {
      out += c;
    }
  }
  return new RegExp(out, flags);
}

function compile(rule: LocationRule): Compiled {
  const space = rule.match.indexOf(" ");
  const modifier = (
    space > 0 ? rule.match.slice(0, space) : ""
  ) as Compiled["modifier"];
  const path = space > 0 ? rule.match.slice(space + 1) : rule.match;
  const regex = modifier.startsWith("~")
    ? pcre(path, modifier === "~*" ? "i" : "")
    : undefined;
  return { rule, modifier, path, regex };
}

const compiled = locationRules.map(compile);
const nestedCompiled = new WeakMap<LocationRule, Compiled[]>();
for (const entry of compiled) {
  if (entry.rule.nested) {
    nestedCompiled.set(entry.rule, entry.rule.nested.map(compile));
  }
}

function pick(list: Compiled[], pathname: string): LocationRule | undefined {
  const exact = list.find((c) => c.modifier === "=" && c.path === pathname);
  if (exact) return exact.rule;
  let best: Compiled | undefined;
  for (const c of list) {
    if (
      (c.modifier === "" || c.modifier === "^~") &&
      pathname.startsWith(c.path) &&
      (!best || c.path.length > best.path.length)
    ) {
      best = c;
    }
  }
  if (best?.modifier === "^~") return best.rule;
  return list.find((c) => c.regex?.test(pathname))?.rule ?? best?.rule;
}

/**
 * The location nginx would choose for a path, nested ones included. The path
 * must already be normalised (see normalizePath). For internal use and tests:
 * the Worker takes outside requests through resolveRequest, never this.
 */
export function resolveNormalizedLocation(
  pathname: string,
): LocationRule | undefined {
  const rule = pick(compiled, pathname);
  const nested = rule ? nestedCompiled.get(rule) : undefined;
  if (nested) return pick(nested, pathname) ?? rule;
  return rule;
}

/**
 * A control character, a space or DEL. None can be part of a request line, and
 * none may reach a response header. The Worker refuses them whatever nginx
 * does with the rarer ones (not run against nginx).
 */
// eslint-disable-next-line no-control-regex -- refusing control characters in a request line is the point
const UNSAFE_IN_REQUEST_LINE = /[\x00-\x20\x7f]/;

/**
 * A redirect answer for a request, or undefined when the path is served.
 * `rawTarget` is the request target as the client sent it, path and query
 * (nginx's `$request_uri`). The beta host redirect keeps it byte for byte; the
 * location rules use the normalised path. A target nginx refuses (400) gives
 * undefined here: take it through resolveRequest to see the refusal.
 *
 * The target is checked before any host rule uses it, because it goes into a
 * Location header as written. It must be in origin form (start with a slash),
 * hold no control character or space, and have a path nginx accepts. Without
 * the check `@evil.example/x` would give `https://app.gogocash.co@evil.example/x`,
 * which a browser reads as another site, and a line break would start a new
 * header.
 */
export function redirectFor(
  host: string,
  rawTarget: string,
): { status: number; location: string } | undefined {
  if (!rawTarget.startsWith("/") || UNSAFE_IN_REQUEST_LINE.test(rawTarget))
    return undefined;
  const q = rawTarget.indexOf("?");
  const rawPath = q < 0 ? rawTarget : rawTarget.slice(0, q);
  const rawQuery = q < 0 ? "" : rawTarget.slice(q + 1);
  if (normalizePath(rawPath) === undefined) return undefined;
  // nginx drops a port and a trailing dot from the Host before it picks a server.
  const bare = host.replace(/:\d+$/, "").replace(/\.$/, "").toLowerCase();
  const alias = hostRedirects.find((h) => h.host === bare);
  // A replacer function: the target may hold `$&` or `$1`, which a string would expand.
  if (alias)
    return {
      status: alias.status,
      location: alias.to.replace("$request_uri", () => rawTarget),
    };
  const resolved = resolveRequest(rawPath, rawQuery);
  if (resolved.outcome === "redirect")
    return { status: resolved.status, location: resolved.location };
  if (
    resolved.outcome === "rule" &&
    resolved.rule.kind === "redirect" &&
    resolved.rule.returns?.target
  )
    return {
      status: resolved.rule.returns.status,
      location: resolved.rule.returns.target,
    };
  return undefined;
}

export type Resolved =
  | { outcome: "bad-request" }
  | { outcome: "redirect"; status: 301; location: string }
  | { outcome: "rule"; rule: LocationRule; path: string };

/**
 * The prefix location, if any, that nginx redirects for this normalised path
 * because the slash is missing. nginx docs (`location`): for a prefix that
 * ends with a slash and is handled by proxy_pass, "a request with URI equal
 * to this string, but without the trailing slash" gets a 301 "to the requested
 * URI with the slash appended"; an exact `= /x` location for the slash-less
 * URI switches it off. Regex locations do not pre-empt it (nginx's source,
 * not run here).
 */
function slashRedirect(path: string): Compiled | undefined {
  if (compiled.some((c) => c.modifier === "=" && c.path === path))
    return undefined;
  return compiled.find(
    (c) =>
      c.rule.kind === "proxy" &&
      (c.modifier === "" || c.modifier === "^~") &&
      c.path.length > 1 &&
      c.path.endsWith("/") &&
      c.path.slice(0, -1) === path,
  );
}

/**
 * The one way an outside request reaches the table. Takes the raw path of the
 * request line, without the query string (a `?` throws), and the raw query
 * (the part after `?`, `""` for none). Normalises the path as nginx does, then
 * picks the location. Where nginx answers 400 it returns `bad-request`, and
 * also for a raw control character or space in the path or the query, so that
 * none can reach the Location of a redirect. A
 * prefix proxy location whose slash-less URI is requested gets the automatic
 * 301: the Location is the prefix with the slash, plus `?` and the raw query
 * when it is not empty, and relative because the template sets
 * `absolute_redirect off`. A request that lands in an `internal` location gets
 * that location's rule turned into a 404 (nginx documents: "External requests
 * receive a 404"); the rule keeps its own headers, which headers.ts reduces to
 * the `always` ones for that status. `path` is the normalised path, for the
 * file lookup.
 */
export function resolveRequest(rawPath: string, rawQuery = ""): Resolved {
  if (
    UNSAFE_IN_REQUEST_LINE.test(rawPath) ||
    UNSAFE_IN_REQUEST_LINE.test(rawQuery)
  )
    return { outcome: "bad-request" };
  const path = normalizePath(rawPath);
  if (path === undefined) return { outcome: "bad-request" };
  const slash = slashRedirect(path);
  if (slash)
    return {
      outcome: "redirect",
      status: 301,
      location: rawQuery === "" ? slash.path : `${slash.path}?${rawQuery}`,
    };
  const rule = resolveNormalizedLocation(path)!;
  if (!rule.internal) return { outcome: "rule", rule, path };
  const { internal: _internal, ...rest } = rule;
  return {
    outcome: "rule",
    rule: { ...rest, kind: "status", returns: { status: 404 } },
    path,
  };
}

/** The `^~ /_md/` rule used to decorate negotiated markdown twins. */
export const MD_INTERNAL_RULE = locationRules.find(
  (r) => r.match === "^~ /_md/",
)!;

const ACCEPTS_MARKDOWN_RE = /text\/markdown/i;
const MARKDOWN_SLUG_RE = /^\/([a-z0-9-]+)\/?$/;

/**
 * Resolves the internal `/_md/*.md` twin path for a normalized page URI,
 * mirroring nginx's `$accepts_markdown` (`~*text/markdown` substring match
 * ignoring q-values) and `$markdown_variant` map directives.
 */
export function markdownVariantPath(
  accept: string | null,
  normalizedPath: string,
): string | undefined {
  if (!accept || !ACCEPTS_MARKDOWN_RE.test(accept)) return undefined;
  if (normalizedPath === "/") return "/_md/index.md";
  const match = MARKDOWN_SLUG_RE.exec(normalizedPath);
  return match ? `/_md/${match[1]!}.md` : undefined;
}

/**
 * The path as nginx sees it for the location search (`$uri`): `%XX` decoded
 * (so `%2F` becomes a slash), `.` and `..` segments resolved, adjacent slashes
 * merged. Each byte becomes one character, which is enough to match the ASCII
 * locations.
 *
 * Contract: `raw` is the path of the request line, without the query string.
 * A `?` in it throws, because a caller that passes the query by mistake would
 * match the wrong location; split the query off first. Returns undefined where
 * nginx answers 400: a path that does not start with a slash (or is empty), a
 * bad escape, a NUL byte, or a `..` above the root (taken from nginx's
 * behaviour; not run against nginx). Not modelled: nginx answers 414 for a
 * request line over its buffer size (8 KB by default), so a very long path
 * (the 100 KB case) is served here and refused by nginx.
 *
 * For Part 3: the WHATWG `URL` class already resolves dot segments (and `%2e`)
 * and turns a backslash into a slash, which nginx does not do (a backslash is
 * an ordinary byte). `new URL(request.url).pathname` therefore hides cases
 * this function is meant to see. Take the raw path from the request line, or
 * compare it with the original URL string before trusting `pathname`.
 */
export function normalizePath(raw: string): string | undefined {
  if (raw.includes("?"))
    throw new Error("normalizePath takes the path without the query string");
  if (!raw.startsWith("/")) return undefined;
  let decoded = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (c !== "%") {
      decoded += c;
      continue;
    }
    const hex = raw.slice(i + 1, i + 3);
    if (!/^[0-9a-fA-F]{2}$/.test(hex)) return undefined;
    const code = parseInt(hex, 16);
    if (code === 0) return undefined;
    decoded += String.fromCharCode(code);
    i += 2;
  }
  const out: string[] = [];
  const parts = decoded.split("/").slice(1);
  for (const [i, part] of parts.entries()) {
    const last = i === parts.length - 1;
    if (part === "" || part === ".") {
      if (last) out.push("");
    } else if (part === "..") {
      if (out.length === 0) return undefined;
      out.pop();
      if (last) out.push("");
    } else {
      out.push(part);
    }
  }
  return `/${out.join("/")}`;
}
