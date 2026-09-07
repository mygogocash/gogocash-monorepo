import { describe, expect, it } from "vitest";

import { isValidGoLinkUrl, looksLikeGoLinkBrandName } from "@mobile/features/golink";
import { readClipboardResult } from "@mobile/lib/clipboard";

/*
 * Member report, 2026-09-03: typing a brand name into GoGoLink produced
 * "Please paste a valid product or shop link" — which reads as "your link is
 * broken" to someone who never had a link. These pin the narrow discriminator
 * added for that, and the fact that it does NOT loosen validation.
 */
describe("looksLikeGoLinkBrandName", () => {
  it("given a bare brand word > then it is a brand name", () => {
    expect(looksLikeGoLinkBrandName("agoda")).toBe(true);
    expect(looksLikeGoLinkBrandName("Shopee")).toBe(true);
    expect(looksLikeGoLinkBrandName("central world")).toBe(true);
    expect(looksLikeGoLinkBrandName("H&M")).toBe(true);
  });

  it("given Thai or Vietnamese script > then it is still a brand name", () => {
    // Thai vowel signs and tone marks are combining MARKS, not letters. A
    // letters-only class silently rejected every Thai brand name and handed
    // Thai members the invalid-link message instead. Caught by this test.
    expect(looksLikeGoLinkBrandName("ลาซาด้า")).toBe(true);
    expect(looksLikeGoLinkBrandName("เซ็นทรัล")).toBe(true);
    expect(looksLikeGoLinkBrandName("Điện Máy Xanh")).toBe(true);
    // Decomposed (NFD) Vietnamese, which is what some keyboards emit.
    expect(looksLikeGoLinkBrandName("Điện Máy Xanh".normalize("NFD"))).toBe(true);
  });

  it("given anything link-shaped > then it is a failed LINK, not a brand name", () => {
    // These must keep the existing invalid-link message; a typo'd URL is not a
    // brand-name mistake and pointing the member at search would be wrong.
    expect(looksLikeGoLinkBrandName("lazada.co.th")).toBe(false);
    expect(looksLikeGoLinkBrandName("https://broken")).toBe(false);
    expect(looksLikeGoLinkBrandName("shopee.com/x")).toBe(false);
    expect(looksLikeGoLinkBrandName("a@b")).toBe(false);
    expect(looksLikeGoLinkBrandName("x?y=1")).toBe(false);
  });

  it("given empty or absurdly long input > then it is not a brand name", () => {
    expect(looksLikeGoLinkBrandName("")).toBe(false);
    expect(looksLikeGoLinkBrandName("   ")).toBe(false);
    expect(looksLikeGoLinkBrandName("a".repeat(41))).toBe(false);
  });

  it("does NOT make brand names valid GoGoLink URLs", () => {
    // golink-feature-parity.test.ts pins this contract; the anti-spoof host
    // gates in golinkResolve depend on a real dotted hostname.
    expect(isValidGoLinkUrl("agoda")).toBe(false);
    expect(isValidGoLinkUrl("shopee")).toBe(false);
  });
});

/*
 * A blocked clipboard is not an empty one. `readFromClipboard` collapses both
 * to null, which is why a member who HAD copied a link was told to "paste a
 * product or shop link first".
 */
describe("readClipboardResult", () => {
  it("given readable text > then ok", async () => {
    const result = await readClipboardResult({
      webClipboard: { readText: () => "https://example.com/p" },
    });
    expect(result).toEqual({ status: "ok", text: "https://example.com/p" });
  });

  it("given a readable but empty web clipboard > then empty, not unavailable", async () => {
    const result = await readClipboardResult({
      webClipboard: { readText: () => "   " },
    });
    expect(result.status).toBe("empty");
    expect(result.text).toBeNull();
  });

  it("given the web read rejects and native cannot answer > then unavailable", async () => {
    const result = await readClipboardResult({
      webClipboard: {
        readText: () => {
          throw new Error("NotAllowedError");
        },
      },
      nativeReader: async () => null,
    });
    expect(result.status).toBe("unavailable");
  });

  it("given the native reader throws > then unavailable", async () => {
    const result = await readClipboardResult({
      nativeReader: async () => {
        throw new Error("module missing");
      },
    });
    expect(result.status).toBe("unavailable");
  });

  it("given no web clipboard and an empty native one > then empty, not unavailable", async () => {
    // Native with genuinely nothing copied. Reporting "blocked" here would be a
    // different lie in the other direction.
    const result = await readClipboardResult({
      webClipboard: undefined,
      nativeReader: async () => "",
    });
    expect(result.status).toBe("empty");
  });

  it("never rejects", async () => {
    await expect(
      readClipboardResult({
        webClipboard: {
          readText: () => {
            throw new Error("boom");
          },
        },
        nativeReader: async () => {
          throw new Error("boom");
        },
      }),
    ).resolves.toEqual({ status: "unavailable", text: null });
  });
});
