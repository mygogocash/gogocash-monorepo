import { describe, expect, it } from "vitest";
import {
  cryptoRandomBase36,
  cryptoRandomHex,
  cryptoRandomInt,
  cryptoRandomToken,
  escapeHtml,
  escapeRegExp,
  isSimpleEmail,
  safeExternalHref,
  safeHttpUrl,
  safeHttpsUrl,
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
    expect(
      safeMediaSrc("blob:http://localhost:3000/abc-123", { allowBlob: false }),
    ).toBeNull();
    expect(safeMediaSrc("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(safeMediaSrc("javascript:alert(1)")).toBeNull();
  });

  it("only returns a blob URL made of URL-safe characters", () => {
    // CodeQL treats safeMediaSrc's result as free of markup (#9245), so a
    // blob: URL may not carry markup in its opaque path.
    expect(
      safeMediaSrc(
        "blob:https://admin.example.test/2b0e6e5e-4b7a-4d6a-9f0e-0b1f2a3c4d5e",
      ),
    ).toBe(
      "blob:https://admin.example.test/2b0e6e5e-4b7a-4d6a-9f0e-0b1f2a3c4d5e",
    );
    expect(safeMediaSrc("blob:<img src=x onerror=alert(1)>")).toBeNull();
    expect(safeMediaSrc('blob:https://a.test/x"><img src=x>')).toBeNull();
    expect(safeMediaSrc("blob:javascript:alert(1)")).toBeNull();
  });

  it("never returns a quote that could end an HTML attribute", () => {
    for (const value of [
      "https://a.test/x'onerror='alert(1)",
      "https://a.test/x?q='a'#'b'",
      "/x'y?z='1'#'f'",
      'https://a.test/x"y',
    ]) {
      const result = safeMediaSrc(value);
      expect(result).not.toBeNull();
      expect(result).not.toMatch(/['"<>]/);
    }
    expect(safeMediaSrc("https://a.test/x'y")).toBe("https://a.test/x%27y");
  });

  it("handles pathological trailing-delimiter inputs in linear time", () => {
    const slashes = `a${"/".repeat(30_000)}`;
    const hyphens = `${"-".repeat(20_000)}a${"-".repeat(20_000)}`;
    const started = performance.now();
    expect(trimTrailingChar(slashes, "/")).toBe("a");
    expect(trimEdgeChar(hyphens, "-")).toBe("a");
    expect(
      slugifyWithSeparator(`  ${"-".repeat(20_000)}Shop Name---  `, "-"),
    ).toBe("shop-name");
    expect(performance.now() - started).toBeLessThan(250);
  });

  it("escapes HTML special characters and validates https/http-only URLs", () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;",
    );

    expect(safeHttpsUrl("https://cdn.gogocash.co/logo.png")).toBe(
      "https://cdn.gogocash.co/logo.png",
    );
    expect(safeHttpsUrl("http://cdn.gogocash.co/logo.png")).toBeNull();
    expect(safeHttpsUrl("mailto:support@gogocash.co")).toBeNull();
    expect(safeHttpsUrl("/relative/logo.png")).toBeNull();
    expect(safeHttpsUrl("https://cdn.gogocash.co/\nlogo.png")).toBeNull();

    expect(safeHttpUrl("https://partner.example/rules")).toBe(
      "https://partner.example/rules",
    );
    expect(safeHttpUrl("http://partner.example/rules")).toBe(
      "http://partner.example/rules",
    );
    expect(safeHttpUrl("mailto:support@gogocash.co")).toBeNull();
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
  });
});
