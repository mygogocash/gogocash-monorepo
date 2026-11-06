import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ADMIN_SECURITY_HEADERS } from "./securityHeaders";

/**
 * On Railway the admin console sent no security headers at all — the only
 * header rules lived in firebase.json, and Firebase hosting is retired. These
 * are the ones that cannot break a page: framing, transport, sniffing and
 * referrer. A script CSP needs its own inventory and ships separately.
 */
describe("admin security headers", () => {
  const byKey = new Map(ADMIN_SECURITY_HEADERS.map((h) => [h.key, h.value]));

  it("refuses to be framed, by both the legacy and the CSP mechanism", () => {
    expect(byKey.get("X-Frame-Options")).toBe("DENY");
    expect(byKey.get("Content-Security-Policy")).toBe("frame-ancestors 'none'");
  });

  it("asks search engines to neither index, follow nor archive any admin response", () => {
    expect(byKey.get("X-Robots-Tag")).toBe("noindex, nofollow, noarchive");
  });

  it("pins HTTPS, disables MIME sniffing, and trims the referrer", () => {
    expect(byKey.get("Strict-Transport-Security")).toMatch(/max-age=\d{7,}/);
    expect(byKey.get("X-Content-Type-Options")).toBe("nosniff");
    expect(byKey.get("Referrer-Policy")).toBe(
      "strict-origin-when-cross-origin",
    );
  });

  it("is wired into next.config for every page and the backend proxy, and X-Powered-By is off", () => {
    const config = readFileSync(
      join(__dirname, "../../next.config.ts"),
      "utf8",
    );
    expect(config).toContain("ADMIN_SECURITY_HEADERS");
    expect(config).toMatch(/source:\s*"\/:path\*"/);
    expect(config).toMatch(/source:\s*"\/"/);
    expect(config).toMatch(/source:\s*"\/:path\(\(\?!api\/backend\/\)\.\+\)"/);
    expect(config).toMatch(/poweredByHeader:\s*false/);
  });
});
