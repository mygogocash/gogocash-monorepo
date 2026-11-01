import assert from "node:assert/strict";
import { test } from "node:test";

import { compareToBaseline, scanSource } from "./audit.mjs";

const APP = "apps/app/src/screens/Example.tsx";
const ADMIN = "apps/admin/src/components/Example.tsx";

const brief = (findings) =>
  findings.map((f) => `${f.line}:${f.category}:${f.value}`);
const withStatus = (findings) =>
  findings.map((f) => `${f.category}:${f.value}:${f.status}`);

test("counts a colour in a string, never one in a comment, a regex or an issue number", () => {
  const source = [
    'const a = { color: "#00cc99", border: "1px solid rgba(0, 0, 0, 0.4)" };',
    "// #FFFFFF in a line comment",
    "/* rgba(1, 2, 3, 0.5) in a block comment */",
    "const re = /#[0-9a-f]{6}/;",
    'const note = "tracked in (#2465), see #1331";',
    'const grey = "#999";',
    'const entity = "&#123;";',
    'const seven = "#1234567";',
  ].join("\n");
  assert.deepEqual(brief(scanSource(source, APP)), [
    "1:color:#00CC99",
    "1:color:rgba(0,0,0,0.4)",
    "6:color:#999",
  ]);
});

test("counts numbers given to font size, line height, spacing and radius, never zero", () => {
  const source = [
    "const styles = StyleSheet.create({",
    "  title: { fontSize: 17, lineHeight: 22, paddingHorizontal: 16, marginTop: -4, borderTopLeftRadius: 12 },",
    "  reset: { padding: 0, margin: 0, borderRadius: 0, gap: 0 },",
    "});",
  ].join("\n");
  assert.deepEqual(brief(scanSource(source, APP)), [
    "2:fontSize:17",
    "2:lineHeight:22",
    "2:radius:12",
    "2:spacing:-4",
    "2:spacing:16",
  ]);
});

test("follows conditionals and fallbacks, but not variables, member reads or MUI shorthand", () => {
  const source = [
    "const a = { fontSize: compact ? 13 : 15 };",
    "const b = { fontSize: size ?? 14 };",
    "const c = { fontSize: typography.body, lineHeight: LINE };",
    "const d = { p: 2, mt: 1, px: 3 };",
    'const e = { padding: "8px 16px", margin: "0px" };',
  ].join("\n");
  assert.deepEqual(brief(scanSource(source, APP)), [
    "1:fontSize:13",
    "1:fontSize:15",
    "2:fontSize:14",
    "5:spacing:8 16",
  ]);
});

test("reads JSX attributes and Tailwind arbitrary classes, not other arbitrary sizes", () => {
  const source = [
    'export const X = () => <Text fontSize={12} fill="#1F2421">x</Text>;',
    'const cls = "p-[10px] -mt-[3px] rounded-[10px] leading-[18px] text-[13px] bg-[#C9D8F5] w-[260px] p-4";',
  ].join("\n");
  assert.deepEqual(brief(scanSource(source, APP)), [
    "1:color:#1F2421",
    "1:fontSize:12",
    "2:color:#C9D8F5",
    "2:fontSize:13",
    "2:lineHeight:18",
    "2:radius:10",
    "2:spacing:-3",
    "2:spacing:10",
  ]);
});

test("in the admin, only a text-[...] class is already blocked by the design-set check", () => {
  const source =
    'const cls = "placeholder:text-[#757575] border-[#C9D8F5] text-[13px] p-[10px]";';
  assert.deepEqual(withStatus(scanSource(source, ADMIN)), [
    "color:#757575:designSet",
    "color:#C9D8F5:uncovered",
    "fontSize:13:designSet",
    "spacing:10:uncovered",
  ]);
  assert.deepEqual(
    scanSource(source, APP).map((f) => f.status),
    ["uncovered", "uncovered", "uncovered", "uncovered"],
  );
});

test("honours a design-ok: comment on the line or within the five lines above", () => {
  const source = [
    "// design-ok: the placeholder grey the board renders",
    "",
    "",
    "",
    "",
    'const fiveBelow = "#757575";',
    'const sixBelow = "#757576";',
  ].join("\n");
  assert.deepEqual(withStatus(scanSource(source, ADMIN)), [
    "color:#757575:suppressed",
    "color:#757576:uncovered",
  ]);
});

test("token files and allow rules come from the policy", () => {
  const policy = {
    tokenFiles: ["apps/app/src/theme/**"],
    allow: [
      { id: "partner", categories: ["color"], values: ["#06c755"] },
      {
        id: "art",
        categories: ["color"],
        paths: ["apps/app/src/components/*Illustration.tsx"],
      },
    ],
  };
  const token = scanSource(
    'const c = "#123456";',
    "apps/app/src/theme/colorPalettes.ts",
    policy,
  );
  assert.deepEqual(withStatus(token), ["color:#123456:tokenFile"]);

  const partner = scanSource('const line = "#06C755";', APP, policy);
  assert.deepEqual(
    partner.map((f) => [f.status, f.rule]),
    [["allowed", "partner"]],
  );

  const art = scanSource(
    'const c = { color: "#123456", fontSize: 13 };',
    "apps/app/src/components/EmptyIllustration.tsx",
    policy,
  );
  assert.deepEqual(withStatus(art), [
    "color:#123456:allowed",
    "fontSize:13:uncovered",
  ]);

  const deeper = scanSource(
    'const c = "#123456";',
    "apps/app/src/components/deeper/EmptyIllustration.tsx",
    policy,
  );
  assert.deepEqual(withStatus(deeper), ["color:#123456:uncovered"]);

  assert.throws(
    () => scanSource("", APP, { allow: [{ id: "everything" }] }),
    /needs an id and paths or values/,
  );
});

test("in CSS, @theme blocks are the tokens and everything else counts", () => {
  const css = [
    "@theme {",
    "  --color-brand-500: #465fff;",
    "  --text-sm: 14px;",
    "}",
    ".apexcharts-tooltip { background: #344054; padding: 12px 8px; border-radius: 0.75rem; }",
    "/* #ffffff in a comment */",
  ].join("\n");
  assert.deepEqual(brief(scanSource(css, "apps/admin/src/app/globals.css")), [
    "5:color:#344054",
    "5:radius:0.75rem",
    "5:spacing:12 8",
  ]);
});

test("the ratchet fails on new findings, reports fixed ones as stale, and ignores other apps", () => {
  const source = [
    'const a = { color: "#111111", padding: 8 };',
    'const b = { color: "#111111" };',
    "// design-ok: a reviewed exception",
    'const c = "#222222";',
  ].join("\n");
  const findings = scanSource(source, APP);
  const baseline = {
    findings: [
      { file: APP, category: "color", value: "#111111", count: 1 },
      { file: APP, category: "radius", value: "12", count: 2 },
      { file: ADMIN, category: "color", value: "#333333", count: 1 },
    ],
  };
  const { added, stale } = compareToBaseline(findings, baseline, ["apps/app"]);
  assert.deepEqual(brief(added), ["1:spacing:8", "2:color:#111111"]);
  assert.deepEqual(
    stale.map((s) => `${s.category}:${s.value}:${s.remaining}`),
    ["radius:12:2"],
  );

  const matching = {
    findings: [
      { file: APP, category: "color", value: "#111111", count: 2 },
      { file: APP, category: "spacing", value: "8", count: 1 },
    ],
  };
  assert.deepEqual(compareToBaseline(findings, matching, ["apps/app"]), {
    added: [],
    stale: [],
  });
});
