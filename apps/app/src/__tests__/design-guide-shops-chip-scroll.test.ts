import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * #1416 on the new page: a category far along the chip row (Travel) must open
 * with its chip in view, or the row reads as if "All" were picked. As on
 * today's category page the scroll is driven from the picked chip's onLayout
 * (layout offsets are unknown before it runs), and again on any re-layout,
 * until the member taps a chip, so tapping a chip on All shops never jumps the row.
 */
const source = readFileSync(resolve(__dirname, "../screens/guide/shops/ShopsGuide.tsx"), "utf8");

describe("ShopsGuide chip row · picked chip in view", () => {
  it("given the chip row > has a ref to scroll", () => {
    expect(source).toContain("ref={chipRow}");
    expect(source).toContain("chipRow.current?.scrollTo(");
  });

  it("given the picked chip's layout > scrolls it into view until a chip is tapped", () => {
    expect(source).toMatch(/onLayout=\{on \? \(event[^)]*\) => showPickedChip\(event\.nativeEvent\.layout\.x\) : undefined\}/);
    expect(source).toContain("if (chipTapped.current) return;");
    expect(source).toContain("chipTapped.current = true;");
  });
});
