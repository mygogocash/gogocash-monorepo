import { describe, expect, it } from "vitest";
import {
  cryptoRandomBase36,
  cryptoRandomHex,
  cryptoRandomInt,
  cryptoRandomToken,
  escapeRegExp,
  isSimpleEmail,
  safeExternalHref,
  safeMediaSrc,
  slugifyWithSeparator,
  trimEdgeChar,
  trimTrailingChar,
} from "./securityPrimitives";

describe("securityPrimitives", () => {
  it("generates unbiased bounded random integers and tokens", () => {
    for (let i = 0; i < 40; i += 1) {
      const n = cryptoRandomInt(32);
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThan(32);
    }
    expect(() => cryptoRandomInt(0)).toThrow(RangeError);
    expect(cryptoRandomToken("ABC", 12)).toMatch(/^[ABC]{12}$/);
    expect(cryptoRandomBase36(10)).toMatch(/^[0-9a-z]{10}$/);
    expect(cryptoRandomHex(16)).toMatch(/^[0-9a-f]{16}$/);
  });

  it("escapes regex metacharacters and trims edges in linear time", () => {
    const literal = "a.b+c*(d)[e]{f}^g$h|i\\j";
    expect(new RegExp(`^${escapeRegExp(literal)}$`).test(literal)).toBe(true);
    expect(trimEdgeChar("___hello_world___", "_")).toBe("hello_world");
    expect(trimTrailingChar("hello...", ".")).toBe("hello");
    expect(slugifyWithSeparator("  Super Admin (TH)!!  ", "_")).toBe(
      "super_admin_th",
    );
    expect(slugifyWithSeparator("---Shop--Name---", "-")).toBe("shop-name");
  });

  it("validates simple emails without catastrophic backtracking", () => {
    expect(isSimpleEmail("ops@gogocash.co")).toBe(true);
    expect(isSimpleEmail("invalid")).toBe(false);
    expect(isSimpleEmail("a@b")).toBe(false);
    expect(isSimpleEmail("a@.b")).toBe(false);
    expect(isSimpleEmail("a@b.")).toBe(false);
    expect(isSimpleEmail("a b@c.com")).toBe(false);
    expect(isSimpleEmail(`${"a.".repeat(5000)}@b`)).toBe(false);
  });

  it("validates external hrefs and media sources safely", () => {
    expect(safeExternalHref("https://gogocash.co/terms")).toBe(
      "https://gogocash.co/terms",
    );
    expect(safeExternalHref("mailto:support@gogocash.co")).toBe(
      "mailto:support@gogocash.co",
    );
    expect(safeExternalHref("javascript:alert(1)")).toBeNull();
    expect(
      safeExternalHref("data:text/html,<script>alert(1)</script>"),
    ).toBeNull();

    expect(safeMediaSrc("/api/admin/slip/123?v=1")).toBe(
      "/api/admin/slip/123?v=1",
    );
    expect(safeMediaSrc("//evil.example/x.png")).toBeNull();
    expect(safeMediaSrc("/\\evil.example/x.png")).toBeNull();
    expect(safeMediaSrc("blob:http://localhost:3000/abc-123")).toBe(
      "blob:http://localhost:3000/abc-123",
    );
    expect(safeMediaSrc("data:image/png;base64,iVBORw0KGgo=")).toBe(
      "data:image/png;base64,iVBORw0KGgo=",
    );
    expect(
      safeMediaSrc("data:image/png;base64,iVBORw0KGgo=", { allowData: false }),
    ).toBeNull();
    expect(safeMediaSrc("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(safeMediaSrc("javascript:alert(1)")).toBeNull();
  });
});
