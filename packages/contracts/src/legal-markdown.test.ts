import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseLegalMarkdown } from "./legal-markdown.ts";

describe("parseLegalMarkdown", () => {
  it("parses h1 / h2 / h3 headings, ignores h4+ and unspaced #", () => {
    assert.deepEqual(
      parseLegalMarkdown(
        "# One\n\n##   Two\n\n### Three\n\n#### Four\n\n#NoSpace\n\n#",
      ),
      [
        { kind: "heading", level: 1, text: "One" },
        { kind: "heading", level: 2, text: "Two" },
        { kind: "heading", level: 3, text: "Three" },
        { kind: "paragraph", text: "#### Four" },
        { kind: "paragraph", text: "#NoSpace" },
        { kind: "paragraph", text: "#" },
      ],
    );
  });

  it("parses horizontal rules, lists, and ordered lists with exact numbering", () => {
    const blocks = parseLegalMarkdown(
      [
        "intro",
        "",
        "---",
        "",
        "- alpha",
        "- beta",
        "",
        "5. Fifth item",
        "6.   Sixth item",
        "",
        "The Act B.E. 2562 (1990. AD) applies.",
      ].join("\n"),
    );

    assert.deepEqual(blocks, [
      { kind: "paragraph", text: "intro" },
      { kind: "hr" },
      { kind: "list", items: ["alpha", "beta"] },
      {
        kind: "orderedList",
        startNumber: 5,
        items: ["Fifth item", "Sixth item"],
      },
      { kind: "paragraph", text: "The Act B.E. 2562 (1990. AD) applies." },
    ]);
  });

  it("preserves two-trailing-space hard line breaks in paragraphs and skips blank docs", () => {
    assert.deepEqual(parseLegalMarkdown(""), []);
    assert.deepEqual(parseLegalMarkdown("   \r\n\t\n "), []);
    assert.deepEqual(parseLegalMarkdown("line one  \nline two\nline three"), [
      { kind: "paragraph", text: "line one\nline two line three" },
    ]);
  });

  it("parses pipe tables with alignment colons and stops on invalid or duplicate separators", () => {
    const blocks = parseLegalMarkdown(
      [
        "| Left | Center | Right |",
        "| :--- | :---: | ---: |",
        "| a | b | c |",
        "|---|---|---|",
        "| d | e | f |",
      ].join("\n"),
    );

    assert.deepEqual(blocks, [
      {
        kind: "table",
        headers: ["Left", "Center", "Right"],
        rows: [["a", "b", "c"]],
      },
      { kind: "paragraph", text: "|---|---|---| | d | e | f |" },
    ]);

    assert.deepEqual(parseLegalMarkdown("|\n---|---"), [
      { kind: "table", headers: [""], rows: [] },
    ]);
    assert.deepEqual(parseLegalMarkdown("| only |\n|---|\n| row |"), [
      { kind: "paragraph", text: "| only | |---| | row |" },
    ]);
    assert.deepEqual(parseLegalMarkdown("| a | b |\n||---|---|\n| 1 | 2 |"), [
      { kind: "paragraph", text: "| a | b | ||---|---| | 1 | 2 |" },
    ]);
    assert.deepEqual(parseLegalMarkdown("| a | b |\n|---|---||\n| 1 | 2 |"), [
      { kind: "paragraph", text: "| a | b | |---|---|| | 1 | 2 |" },
    ]);
  });

  it("handles pathological CodeQL polynomial-ReDoS inputs in linear time", () => {
    const spaces60k = " ".repeat(60_000);
    const doubleSpaces30k = "  ".repeat(30_000);

    const adversarialCases: Array<{
      name: string;
      input: string;
      expected: ReturnType<typeof parseLegalMarkdown>;
    }> = [
      {
        name: "table separator starting with -|- and many spaces (invalid end)",
        input: `| h1 | h2 |\n-|-${spaces60k}x`,
        expected: [{ kind: "paragraph", text: `| h1 | h2 | -|-${spaces60k}x` }],
      },
      {
        name: "table separator starting with -|- and many spaces (valid)",
        input: `| h1 | h2 |\n-|-${spaces60k}`,
        expected: [{ kind: "table", headers: ["h1", "h2"], rows: [] }],
      },
      {
        name: "table row separator check with repeated pipes/dashes and spaces",
        input: `| h1 | h2 |\n|---|---|\n|${"-|-".repeat(5_000)}${spaces60k}x`,
        expected: [
          {
            kind: "table",
            headers: ["h1", "h2"],
            rows: [
              [
                "-",
                ...Array.from({ length: 4_999 }, () => "--"),
                `-${spaces60k}x`,
              ],
            ],
          },
        ],
      },
      {
        name: "heading with 60k spaces",
        input: `# ${doubleSpaces30k}Heading\n##${doubleSpaces30k}`,
        expected: [
          { kind: "heading", level: 1, text: "Heading" },
          { kind: "paragraph", text: "##" },
        ],
      },
      {
        name: "ordered list starting with 0. and 60k spaces",
        input: `0. ${doubleSpaces30k}First\n0. ${doubleSpaces30k}Second\n0.${doubleSpaces30k}`,
        expected: [
          { kind: "orderedList", startNumber: 0, items: ["First", "Second"] },
          { kind: "paragraph", text: "0." },
        ],
      },
      {
        name: "trailing-space hard-break check with 60k internal spaces",
        input: `prefix${spaces60k}x\nsuffix`,
        expected: [{ kind: "paragraph", text: `prefix${spaces60k}x suffix` }],
      },
    ];

    for (const testCase of adversarialCases) {
      const startedAt = performance.now();
      const result = parseLegalMarkdown(testCase.input);
      const elapsedMs = performance.now() - startedAt;
      assert.deepEqual(result, testCase.expected, testCase.name);
      assert.ok(
        elapsedMs < 250,
        `${testCase.name} took ${elapsedMs.toFixed(1)}ms (expected linear-time < 250ms)`,
      );
    }
  });
});
