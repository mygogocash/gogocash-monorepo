import { describe, expect, it } from "vitest";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";

import nextConfig from "../../next.config";
import { ADMIN_SECURITY_HEADERS } from "./securityHeaders";

type Header = { key: string; value: string };

const CSP = "Content-Security-Policy";
/** Every shared header but the CSP, which each route family sets on its own. */
const OTHER_HEADER_KEYS = ADMIN_SECURITY_HEADERS.map((h) => h.key).filter(
  (key) => key !== CSP,
);

type HeaderRule = { source: string; headers: Header[] };

/** The headers Next attaches to `pathname`, matched with Next's own path matcher. */
async function nextConfigHeadersFor(pathname: string): Promise<Header[]> {
  // Next 16.4.2 types the conditional headers() on next.config as any.
  const rules: HeaderRule[] = (await nextConfig.headers?.()) ?? [];
  return rules
    .filter((rule) => getPathMatch(rule.source)(pathname) !== false)
    .flatMap((rule) => rule.headers);
}

function valuesOf(headers: Header[], key: string): string[] {
  return headers
    .filter((header) => header.key === key)
    .map((header) => header.value);
}

describe("admin next.config headers", () => {
  it.each(["/api/backend/files/slip.svg", "/api/backend/admin/list"])(
    "given the backend proxy path %s > then Next sets no CSP, so the proxy's own sandbox reaches the browser",
    async (pathname) => {
      const headers = await nextConfigHeadersFor(pathname);

      expect(valuesOf(headers, CSP)).toEqual([]);
      for (const key of OTHER_HEADER_KEYS) {
        expect(valuesOf(headers, key)).toHaveLength(1);
      }
    },
  );

  it.each([
    "/_next/static/chunks/main.js",
    "/_next/static/css/app.css",
    "/favicon-32x32.png",
  ])(
    "given the static file path %s > then Next still attaches X-Robots-Tag once",
    async (pathname) => {
      const headers = await nextConfigHeadersFor(pathname);

      expect(valuesOf(headers, "X-Robots-Tag")).toEqual([
        "noindex, nofollow, noarchive",
      ]);
    },
  );

  it.each(["/", "/dashboard", "/brands/123"])(
    "given the page path %s > then exactly one CSP, frame-ancestors 'none', and one of each other header",
    async (pathname) => {
      const headers = await nextConfigHeadersFor(pathname);

      expect(valuesOf(headers, CSP)).toEqual(["frame-ancestors 'none'"]);
      for (const key of OTHER_HEADER_KEYS) {
        expect(valuesOf(headers, key)).toHaveLength(1);
      }
    },
  );
});
