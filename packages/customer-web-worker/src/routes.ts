// The routing table of the customer web Worker (#6448, Part 1).
//
// It mirrors apps/app/nginx.conf.template one location at a time. The parity
// test in routes.test.ts parses that template and fails when a location, a
// redirect, a map directive, a server setting or a rate limit zone is missing
// here or differs. Data and pure functions only: no network, no Workers API.
//
// What the parity test compares for a location: its match, default_type,
// `types`, charset, expires, add_header lines (name, value, `always`),
// try_files, return, proxy_pass, the Host it sets, the headers it clears,
// client_max_body_size, limit_req, internal, and nested locations.
// What it does not compare yet (Part 2 and 3): the value of the page content
// security policy (its presence is checked), gzip_types, gzip_vary,
// charset_types, X-Forwarded-For, proxy_ssl_name and the `if` rewrite in `/`.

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
    maxBody?: string;
  };
  rateLimit?: string;
  internal?: true;
  nested?: LocationRule[];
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

/** Part 2 pins the page policy byte for byte; Part 1 only requires it. */
export const PART2_DEFERRED = "<byte for byte in Part 2>";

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

// Template order. nginx picks by rule (see resolveLocation), not by order,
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
      ["Content-Security-Policy", PART2_DEFERRED, true],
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

export const rateLimitZones: string[] = [
  "$binary_remote_addr zone=posthog_ingest:10m rate=10r/s",
];

interface Compiled {
  rule: LocationRule;
  modifier: "=" | "^~" | "~" | "~*" | "";
  path: string;
  regex?: RegExp;
}

function compile(rule: LocationRule): Compiled {
  const space = rule.match.indexOf(" ");
  const modifier = (
    space > 0 ? rule.match.slice(0, space) : ""
  ) as Compiled["modifier"];
  const path = space > 0 ? rule.match.slice(space + 1) : rule.match;
  const regex = modifier.startsWith("~")
    ? new RegExp(path, modifier === "~*" ? "i" : "")
    : undefined;
  return { rule, modifier, path, regex };
}

const compiled = locationRules.map(compile);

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

/** The location nginx would choose for a path (no query), nested ones included. */
export function resolveLocation(pathname: string): LocationRule | undefined {
  const rule = pick(compiled, pathname);
  if (rule?.nested) return pick(rule.nested.map(compile), pathname) ?? rule;
  return rule;
}

/** A redirect answer for a request, or undefined when the path is served. */
export function redirectFor(
  host: string,
  pathname: string,
  search: string,
): { status: number; location: string } | undefined {
  const bare = host.replace(/:\d+$/, "").toLowerCase();
  const alias = hostRedirects.find((h) => h.host === bare);
  if (alias)
    return {
      status: alias.status,
      location: alias.to.replace("$request_uri", `${pathname}${search}`),
    };
  const rule = resolveLocation(pathname);
  if (rule?.kind === "redirect" && rule.returns?.target) {
    return { status: rule.returns.status, location: rule.returns.target };
  }
  return undefined;
}
