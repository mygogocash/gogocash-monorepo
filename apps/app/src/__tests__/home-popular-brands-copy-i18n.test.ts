import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

/*
 * Home's brand grid is titled "Popular brands" (owner, 2026-10-22). Translation
 * is keyed by the English text, so this pins the reviewed Thai and Vietnamese
 * the heading reuses from the search screen. A reword without th and vi would
 * silently show English to those members.
 */
describe("Home > Popular brands heading > translations", () => {
  it("translates to Thai", () => {
    expect(translateCopy("Popular brands", "th")).toBe("แบรนด์ยอดนิยม");
  });

  it("translates to Vietnamese", () => {
    expect(translateCopy("Popular brands", "vi")).toBe("Thương hiệu phổ biến");
  });
});
