import { describe, expect, it } from "vitest";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";

import nextConfig from "../../next.config";

type Header = { key: string; value: string };

/** The headers Next attaches to `pathname`, matched with Next's own path matcher. */
async function nextConfigHeadersFor(pathname: string): Promise<Header[]> {
  const rules = (await nextConfig.headers?.()) ?? [];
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

      expect(valuesOf(headers, "Content-Security-Policy")).toEqual([]);
      for (const key of [
        "X-Frame-Options",
        "Strict-Transport-Security",
        "X-Content-Type-Options",
        "Referrer-Policy",
      ]) {
        expect(valuesOf(headers, key)).toHaveLength(1);
      }
    },
  );

  it.each(["/", "/dashboard", "/brands/123"])(
    "given the page path %s > then exactly one CSP, frame-ancestors 'none'",
    async (pathname) => {
      const headers = await nextConfigHeadersFor(pathname);

      expect(valuesOf(headers, "Content-Security-Policy")).toEqual([
        "frame-ancestors 'none'",
      ]);
    },
  );
});
