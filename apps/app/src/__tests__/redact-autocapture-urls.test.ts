import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { redactAutocaptureUrls, redactUrlText } from "@mobile/analytics/redactAutocaptureUrls";

describe("autocapture URL redaction (analytics never carry destination URLs)", () => {
  it("redacts scheme, www and bare host/path links in element text", () => {
    expect(redactUrlText("https://s.shopee.co.th/7AbCdE?aff_sub=123")).toBe("[link]");
    expect(redactUrlText("Paste www.lazada.co.th/products/i1-s2.html here")).toBe(
      "Paste [link] here",
    );
    expect(redactUrlText("shopee.co.th/product/123/456")).toBe("[link]");
    expect(redactUrlText("Paste and Go")).toBe("Paste and Go");
    expect(redactUrlText("Cashback up to 5.5%")).toBe("Cashback up to 5.5%");
  });

  it("redacts $el_text, $elements_chain and $elements on $autocapture only", () => {
    const event = {
      event: "$autocapture",
      properties: {
        $el_text: "https://s.shopee.co.th/abc",
        $elements_chain: 'div:text="https://s.shopee.co.th/abc"nth-child="1"',
        $elements: [{ tag_name: "div", $el_text: "https://s.shopee.co.th/abc" }, { tag_name: "span" }],
        $current_url: "https://app.gogocash.co/golink",
      },
    };
    const out = redactAutocaptureUrls(event)!;
    expect(out.properties.$el_text).toBe("[link]");
    expect(out.properties.$elements_chain).toBe('div:text="[link]"nth-child="1"');
    expect((out.properties.$elements as { $el_text?: string }[])[0].$el_text).toBe("[link]");
    // The page URL is PostHog's own context, not element text: untouched.
    expect(out.properties.$current_url).toBe("https://app.gogocash.co/golink");
    // Other events pass through as the same object.
    const typed = { event: "golink_submitted", properties: { $el_text: "https://x.co/a" } };
    expect(redactAutocaptureUrls(typed)).toBe(typed);
    expect(redactAutocaptureUrls(null)).toBeNull();
  });

  it("is wired into the web client's before_send", () => {
    const source = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../analytics/createPostHogClient.web.ts"),
      "utf8",
    );
    expect(source).toContain("redactAutocaptureUrls(suppressVendorOptInEvent(event))");
  });
});
