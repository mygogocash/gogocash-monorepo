import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { parseLegalMarkdown } from "@mobile/legal/legalMarkdown";

const PRIVACY_NOTICE_DRAFT = resolve(
  __dirname,
  "../../../../docs/legal/thai-alignment/drafts/privacy-notice.bilingual.md",
);

describe("parseLegalMarkdown", () => {
  it("parses h1 / h2 / h3 headings with their levels", () => {
    const blocks = parseLegalMarkdown("# One\n\n## Two\n\n### Three");
    expect(blocks).toEqual([
      { kind: "heading", level: 1, text: "One" },
      { kind: "heading", level: 2, text: "Two" },
      { kind: "heading", level: 3, text: "Three" },
    ]);
  });

  it("parses horizontal rules", () => {
    const blocks = parseLegalMarkdown("intro\n\n---\n\ntail");
    expect(blocks).toEqual([
      { kind: "paragraph", text: "intro" },
      { kind: "hr" },
      { kind: "paragraph", text: "tail" },
    ]);
  });

  it("parses unordered bullet lists", () => {
    const blocks = parseLegalMarkdown("- alpha\n- beta\n- gamma");
    expect(blocks).toEqual([
      { kind: "list", items: ["alpha", "beta", "gamma"] },
    ]);
  });

  it("parses ordered lists preserving the starting number", () => {
    const blocks = parseLegalMarkdown("1. first\n2. second\n3. third");
    expect(blocks).toEqual([
      {
        kind: "orderedList",
        startNumber: 1,
        items: ["first", "second", "third"],
      },
    ]);
  });

  it("keeps a non-1 starting number on ordered lists (legal docs restart numbering per section)", () => {
    const blocks = parseLegalMarkdown("5. Fifth item\n6. Sixth item");
    expect(blocks).toEqual([
      {
        kind: "orderedList",
        startNumber: 5,
        items: ["Fifth item", "Sixth item"],
      },
    ]);
  });

  it("terminates ordered lists on a blank line and continues with the next block", () => {
    const blocks = parseLegalMarkdown("1. one\n2. two\n\nnext paragraph");
    expect(blocks).toEqual([
      { kind: "orderedList", startNumber: 1, items: ["one", "two"] },
      { kind: "paragraph", text: "next paragraph" },
    ]);
  });

  it("does not treat 1990. as an ordered-list marker inside a paragraph", () => {
    const blocks = parseLegalMarkdown("The Act B.E. 2562 (1990. AD) applies.");
    expect(blocks).toEqual([
      { kind: "paragraph", text: "The Act B.E. 2562 (1990. AD) applies." },
    ]);
  });

  it("keeps inline markdown (bold / link / code) as literal text in block content — inline is rendered downstream", () => {
    const blocks = parseLegalMarkdown(
      "See **[Privacy Policy](https://example/privacy)** and use `PACKAGE_USAGE_STATS`.",
    );
    expect(blocks).toEqual([
      {
        kind: "paragraph",
        text: "See **[Privacy Policy](https://example/privacy)** and use `PACKAGE_USAGE_STATS`.",
      },
    ]);
  });

  it("handles a bilingual document with English + Thai heading pair", () => {
    const source = "# Terms of Use\n\nintro en\n\n---\n\n# ข้อกำหนดการใช้งาน\n\nintro th";
    const blocks = parseLegalMarkdown(source);
    expect(blocks).toEqual([
      { kind: "heading", level: 1, text: "Terms of Use" },
      { kind: "paragraph", text: "intro en" },
      { kind: "hr" },
      { kind: "heading", level: 1, text: "ข้อกำหนดการใช้งาน" },
      { kind: "paragraph", text: "intro th" },
    ]);
  });

  it("returns an empty array for an empty document", () => {
    expect(parseLegalMarkdown("")).toEqual([]);
    expect(parseLegalMarkdown("\n\n\n")).toEqual([]);
  });

  it("parses a GFM pipe table with header, separator, and data rows", () => {
    const source = [
      "| # | Purpose | Basis |",
      "|---|---|---|",
      "| 1 | Create account | Contract |",
      "| 2 | Credit cashback | Contract |",
    ].join("\n");

    expect(parseLegalMarkdown(source)).toEqual([
      {
        kind: "table",
        headers: ["#", "Purpose", "Basis"],
        rows: [
          ["1", "Create account", "Contract"],
          ["2", "Credit cashback", "Contract"],
        ],
      },
    ]);
  });

  it("does not treat a lone pipe line as a table without a separator row", () => {
    expect(parseLegalMarkdown("| not a table | still a paragraph |")).toEqual([
      { kind: "paragraph", text: "| not a table | still a paragraph |" },
    ]);
  });

  it("parses purpose tables out of the counsel Privacy Notice draft", () => {
    const draft = readFileSync(PRIVACY_NOTICE_DRAFT, "utf8");
    const englishHalf = draft.split(/\n---\n/)[0] ?? draft;
    const tables = parseLegalMarkdown(englishHalf).filter(
      (block) => block.kind === "table",
    );
    const purpose = tables.find((table) => table.headers.includes("Purpose"));
    expect(purpose).toBeDefined();
    expect(purpose?.rows.length).toBeGreaterThanOrEqual(10);
  });
});

describe("parseLegalMarkdown — inline extraction helpers", () => {
  it("exposes extractInlineFragments splitting bold / link / code / plain text", async () => {
    const { extractInlineFragments } = await import("@mobile/legal/legalMarkdown");
    expect(
      extractInlineFragments(
        "See **[Privacy Policy](https://example/privacy)** and use `PACKAGE_USAGE_STATS` here.",
      ),
    ).toEqual([
      { kind: "text", text: "See " },
      {
        kind: "bold",
        children: [
          {
            kind: "link",
            text: "Privacy Policy",
            href: "https://example/privacy",
          },
        ],
      },
      { kind: "text", text: " and use " },
      { kind: "code", text: "PACKAGE_USAGE_STATS" },
      { kind: "text", text: " here." },
    ]);
  });

  it("returns a single text fragment when no inline markers are present", async () => {
    const { extractInlineFragments } = await import("@mobile/legal/legalMarkdown");
    expect(extractInlineFragments("plain text only")).toEqual([
      { kind: "text", text: "plain text only" },
    ]);
  });

  it("handles a bare bold segment without link nesting", async () => {
    const { extractInlineFragments } = await import("@mobile/legal/legalMarkdown");
    expect(extractInlineFragments("This is **important** text.")).toEqual([
      { kind: "text", text: "This is " },
      { kind: "bold", children: [{ kind: "text", text: "important" }] },
      { kind: "text", text: " text." },
    ]);
  });

  it("handles a bare inline link outside of bold", async () => {
    const { extractInlineFragments } = await import("@mobile/legal/legalMarkdown");
    expect(extractInlineFragments("Read [here](https://x.example/y).")).toEqual([
      { kind: "text", text: "Read " },
      { kind: "link", text: "here", href: "https://x.example/y" },
      { kind: "text", text: "." },
    ]);
  });

  it("allows secure legal destinations and rejects executable or insecure schemes", async () => {
    const { isSafeLegalHref } = await import("@mobile/legal/legalMarkdown");

    expect(isSafeLegalHref("https://gogocash.co/privacy-policy")).toBe(true);
    expect(isSafeLegalHref("mailto:dpo@gogocash.co")).toBe(true);
    expect(isSafeLegalHref("javascript:alert(1)")).toBe(false);
    expect(isSafeLegalHref("data:text/html,unsafe")).toBe(false);
    expect(isSafeLegalHref("http://gogocash.co/privacy-policy")).toBe(false);
  });
});
