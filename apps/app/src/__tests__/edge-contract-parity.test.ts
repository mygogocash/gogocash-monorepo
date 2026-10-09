import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  APP_CSP,
  AUTH_HELPER_CSP,
  AUTH_PROXY_PREFIX,
  EXACT_FILES,
  HSTS,
  IMMUTABLE,
  INGEST_MAX_BODY_BYTES,
  INGEST_PROXIES,
  INGEST_RATE,
  LEGACY_HOST_REDIRECTS,
  NOSNIFF,
  REDIRECTS,
  REFERRER_POLICY,
  SOURCE_MAP_PATTERN,
  SPA_SHELL,
  WELL_KNOWN,
} from "../../edge/contract.mjs";

/**
 * While Railway's nginx image and the Cloudflare Worker both serve the
 * customer web, they must answer identically. Every nginx location is matched
 * to the edge contract here; a new or changed location fails until the
 * contract (and so the Worker) follows.
 */
const nginx = readFileSync(path.resolve(__dirname, "../../nginx.conf.template"), "utf8");

type Location = { modifier: string; path: string; body: string };

function locations(source: string): Location[] {
  const out: Location[] = [];
  const pattern = /^\s*location\s+(?:(=|\^~|~\*)\s+)?(\S+)\s*\{([\s\S]*?)\n\s*\}/gm;
  for (const match of source.matchAll(pattern)) {
    out.push({ modifier: match[1] ?? "", path: match[2], body: match[3] });
  }
  return out;
}

const all = locations(nginx);
const byPath = (modifier: string, p: string) => {
  const found = all.find((loc) => loc.modifier === modifier && loc.path === p);
  if (!found) throw new Error(`nginx has no location ${modifier} ${p}`);
  return found;
};
const directive = (body: string, name: string) =>
  new RegExp(`^\\s*${name}\\s+([^;]+);`, "m").exec(body)?.[1].trim();
const header = (body: string, name: string) =>
  new RegExp(`add_header ${name} "([^"]*)"`).exec(body)?.[1];

const DEFAULT_CHARSET_TYPES = ["text/html", "text/xml", "text/plain", "text/vnd.wap.wml", "application/javascript", "application/rss+xml"];
const EXPIRES_SECONDS: Record<string, number> = { "7d": 604800, "1y": 31536000 };

function effectiveContentType(body: string): string | undefined {
  const type = directive(body, "default_type");
  if (!type) return undefined;
  const charset = directive(body, "charset");
  const charsetTypes = directive(body, "charset_types")?.split(/\s+/) ?? DEFAULT_CHARSET_TYPES;
  return charset && charsetTypes.includes(type) ? `${type}; charset=${charset}` : type;
}

function effectiveCacheControl(body: string): string | undefined {
  const cacheControl = header(body, "Cache-Control");
  const expires = directive(body, "expires");
  return expires ? `max-age=${EXPIRES_SECONDS[expires]}, ${cacheControl}` : cacheControl;
}

describe("edge contract > parity with nginx.conf.template", () => {
  it("exact files > given each `location =` that serves one file > then the contract has the same path, type and caching", () => {
    const exactFiles = all.filter((loc) => loc.modifier === "=" && /try_files \$uri =404;/.test(loc.body));
    expect(exactFiles.map((loc) => loc.path).sort()).toEqual(Object.keys(EXACT_FILES).sort());
    for (const loc of exactFiles) {
      const spec = EXACT_FILES[loc.path as keyof typeof EXACT_FILES];
      expect({ path: loc.path, type: effectiveContentType(loc.body) }).toEqual({ path: loc.path, type: spec.contentType });
      expect({ path: loc.path, cache: effectiveCacheControl(loc.body) }).toEqual({ path: loc.path, cache: spec.cacheControl });
      expect(header(loc.body, "X-Content-Type-Options")).toBe(NOSNIFF);
    }
  });

  it("redirects > given each `location =` that returns > then the contract has the same 301 target", () => {
    const redirects = Object.fromEntries(
      all
        .filter((loc) => loc.modifier === "=" && /return 301 /.test(loc.body))
        .map((loc) => [loc.path, /return 301 (\S+);/.exec(loc.body)![1]]),
    );
    expect(redirects).toEqual(REDIRECTS);
  });

  it("well-known > given the `^~ /.well-known/` class fix > then the contract keeps its JSON default and no-cache", () => {
    const loc = byPath("^~", WELL_KNOWN.prefix);
    expect(directive(loc.body, "default_type")).toBe(WELL_KNOWN.extensionlessContentType);
    expect(header(loc.body, "Cache-Control")).toBe(WELL_KNOWN.cacheControl);
    expect(loc.body).toMatch(/try_files \$uri =404;/);
  });

  it("immutable assets > given /_expo/ and /assets/ > then the contract caches them for a year with HSTS", () => {
    for (const prefix of IMMUTABLE.prefixes) {
      const loc = byPath("", prefix);
      expect(effectiveCacheControl(loc.body)).toBe(IMMUTABLE.cacheControl);
      expect(header(loc.body, "Strict-Transport-Security")).toBe(HSTS);
      expect(loc.body).toMatch(/try_files\s+\$uri =404;/);
    }
    expect(IMMUTABLE.expiresSeconds).toBe(EXPIRES_SECONDS["1y"]);
  });

  it("auth helper > given the Firebase proxy > then the contract keeps its prefix, host variable and frame-only CSP", () => {
    const loc = byPath("^~", AUTH_PROXY_PREFIX);
    expect(directive(loc.body, "proxy_pass")).toBe("https://${FIREBASE_HELPER_HOST}");
    expect(header(loc.body, "Content-Security-Policy")).toBe(AUTH_HELPER_CSP);
    expect(header(loc.body, "Cache-Control")).toBe("no-store");
    expect(header(loc.body, "Strict-Transport-Security")).toBe(HSTS);
  });

  it("ingest > given both PostHog proxies > then the contract keeps the upstreams, the 1 MiB cap and the rate", () => {
    for (const ingest of INGEST_PROXIES) {
      const loc = byPath("^~", ingest.prefix);
      expect(directive(loc.body, "proxy_pass")).toBe(ingest.upstream);
      expect(directive(loc.body, "client_max_body_size")).toBe("1m");
      expect(directive(loc.body, "limit_req")).toBe(`zone=posthog_ingest burst=${INGEST_RATE.burst} nodelay`);
    }
    expect(INGEST_MAX_BODY_BYTES).toBe(1024 * 1024);
    expect(nginx).toMatch(new RegExp(`zone=posthog_ingest:10m rate=${INGEST_RATE.perSecond}r/s;`));
    expect(INGEST_RATE.limitPerWindow).toBe(INGEST_RATE.perSecond * INGEST_RATE.windowSeconds + INGEST_RATE.burst);
  });

  it("source maps > given the `~* \\.map$` location > then the contract 404s the same paths", () => {
    const loc = byPath("~*", "\\.map$");
    expect(loc.body).toMatch(/return 404;/);
    expect(SOURCE_MAP_PATTERN.source).toBe("\\.map$");
    expect(SOURCE_MAP_PATTERN.flags).toBe("i");
  });

  it("document > given `location /` > then the contract sends the same CSP, security headers and try_files chain", () => {
    const loc = byPath("", "/");
    expect(header(loc.body, "Content-Security-Policy")).toBe(APP_CSP);
    expect(header(loc.body, "Strict-Transport-Security")).toBe(HSTS);
    expect(header(loc.body, "X-Content-Type-Options")).toBe(NOSNIFF);
    expect(header(loc.body, "Referrer-Policy")).toBe(REFERRER_POLICY);
    expect(header(loc.body, "Cache-Control")).toBe("no-cache");
    expect(directive(loc.body, "try_files")).toBe(`$uri $uri/ $uri.html ${SPA_SHELL}`);
  });

  it("legacy host > given the beta server block > then the contract sends the same 308", () => {
    const block = /server_name\s+(\S+);\s*\n\s*\n?\s*return 308 (\S+)\$request_uri;/.exec(nginx);
    expect(block).not.toBeNull();
    expect({ [block![1]]: block![2] }).toEqual(LEGACY_HOST_REDIRECTS);
  });

  it("completeness > given every nginx location > then each one is covered above", () => {
    const covered = new Set([
      ...Object.keys(EXACT_FILES).map((p) => `= ${p}`),
      ...Object.keys(REDIRECTS).map((p) => `= ${p}`),
      `^~ ${WELL_KNOWN.prefix}`,
      ...IMMUTABLE.prefixes.map((p) => ` ${p}`),
      `^~ ${AUTH_PROXY_PREFIX}`,
      ...INGEST_PROXIES.map((p) => `^~ ${p.prefix}`),
      "~* \\.map$",
      " /",
    ]);
    const unknown = all.map((loc) => `${loc.modifier} ${loc.path}`).filter((key) => !covered.has(key));
    expect(unknown).toEqual([]);
    expect(all).toHaveLength(covered.size);
  });
});
