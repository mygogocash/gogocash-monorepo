import { describe, expect, it } from "vitest";

import { parseLegalMarkdown } from "./legalMarkdown";

describe("parseLegalMarkdown", () => {
  it("parses the customer-supported bilingual block subset without HTML execution", () => {
    const blocks = parseLegalMarkdown(
      [
        "# Terms of Service / ข้อกำหนดการให้บริการ",
        "",
        "English **and** ไทย [support](https://gogocash.co/support)",
        "",
        "- First",
        "- ที่สอง",
        "",
        "| Version | Effective |",
        "|---|---|",
        "| 2.2 | 2 August 2026 |",
        "",
        "---",
        "",
        "<script>alert('x')</script>",
      ].join("\n"),
    );

    expect(blocks).toEqual([
      {
        kind: "heading",
        level: 1,
        text: "Terms of Service / ข้อกำหนดการให้บริการ",
      },
      {
        kind: "paragraph",
        text: "English **and** ไทย [support](https://gogocash.co/support)",
      },
      { kind: "list", items: ["First", "ที่สอง"] },
      {
        kind: "table",
        headers: ["Version", "Effective"],
        rows: [["2.2", "2 August 2026"]],
      },
      { kind: "hr" },
      { kind: "paragraph", text: "<script>alert('x')</script>" },
    ]);
  });

  it("returns no blocks for empty input and preserves ordered-list numbering semantics", () => {
    expect(parseLegalMarkdown(" \n\n")).toEqual([]);
    expect(parseLegalMarkdown("1. English\n2. ไทย")).toEqual([
      {
        kind: "orderedList",
        items: ["English", "ไทย"],
        startNumber: 1,
      },
    ]);
  });
});
