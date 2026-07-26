import { describe, expect, it } from "vitest";
import { parseLegalMarkdown } from "@mobile/legal/legalMarkdown";
import { termOfUseMarkdown } from "@mobile/legal/termOfUseMarkdown";

describe("full landing-page terms markdown", () => {
  it("parses without crashing and yields a plausible block count", () => {
    const blocks = parseLegalMarkdown(termOfUseMarkdown);
    // 375 lines with ~50 sections should produce well over 100 blocks
    expect(blocks.length).toBeGreaterThan(100);
    // No block is malformed
    for (const b of blocks) {
      expect(["heading","hr","list","orderedList","paragraph"]).toContain(b.kind);
    }
  });

  it("captures all 22 ordered-list blocks (as counted by grep)", () => {
    const blocks = parseLegalMarkdown(termOfUseMarkdown);
    const orderedItems = blocks
      .filter((b): b is Extract<typeof b, {kind:"orderedList"}> => b.kind === "orderedList")
      .flatMap(b => b.items);
    expect(orderedItems.length).toBe(22);
  });
});
