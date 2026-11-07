import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { compareToBaseline, scanSource } from "./audit.mjs";

const SCRIPT = fileURLToPath(new URL("./audit.mjs", import.meta.url));
const GATE = fileURLToPath(
  new URL("../../apps/admin/scripts/check-design-set.mjs", import.meta.url),
);
const REPO = fileURLToPath(new URL("../../", import.meta.url));
const POLICY = JSON.parse(
  readFileSync(new URL("./policy.json", import.meta.url), "utf8"),
);
const run = (args, script = SCRIPT, env = process.env) =>
  spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env });
const tempDir = (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "design-tokens-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const POLICY_FILE = "scripts/design-tokens/policy.json";
/**
 * `--root` reads that checkout's own policy.json, so a fixture sets its own
 * ceilings: 0 for an app the test leaves out.
 */
const writePolicy = (root, policy) => {
  mkdirSync(path.join(root, path.dirname(POLICY_FILE)), { recursive: true });
  // One ceiling per line, as in the shipped policy, so a merge test sees the
  // lines git sees there.
  writeFileSync(
    path.join(root, POLICY_FILE),
    `${JSON.stringify(policy, null, 2)}\n`,
  );
};
const readPolicy = (root) =>
  JSON.parse(readFileSync(path.join(root, POLICY_FILE), "utf8"));
/** The ceiling line a refused rewrite asks for, as printed: `"app": { … }`. */
const askedCeiling = (result, app) => {
  const line = new RegExp(`^ {2}"${app}": (\\{.*\\})$`, "m").exec(
    result.stderr,
  )?.[1];
  assert.ok(line, `no ceiling line for ${app} in: ${result.stderr}`);
  return JSON.parse(line);
};
/** Sets one app's ceiling in a fixture's policy, the rest as it was. */
const setCeiling = (root, app, ceiling) => {
  const policy = readPolicy(root);
  writePolicy(root, { ...policy, ceilings: { ...policy.ceilings, [app]: ceiling } });
};
/** A throwaway repository holding the given files and a policy with these ceilings. */
const fixtureRepo = (t, files, ceilings = {}) => {
  const root = tempDir(t);
  writePolicy(root, { ceilings: { admin: 0, app: 0, ...ceilings } });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
};
const EMPTY_BASELINE = '{ "findings": [] }\n';
/** The findings of a baseline file, summed over every entry's count. */
const totalOf = (file) =>
  JSON.parse(readFileSync(file, "utf8")).findings.reduce(
    (s, e) => s + (e.count ?? 1),
    0,
  );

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
  const ART = "apps/app/src/components/EmptyIllustration.tsx";
  const policy = {
    tokenFiles: ["apps/app/src/theme/colorPalettes.ts"],
    allow: [
      {
        id: "partner",
        categories: ["color"],
        paths: [APP],
        values: ["#06c755"],
      },
      { id: "art", categories: ["color"], paths: [ART], values: ["#123456"] },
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
    'const c = { color: "#123456", fontSize: 13, borderColor: "#654321" };',
    ART,
    policy,
  );
  assert.deepEqual(withStatus(art), [
    "color:#123456:allowed",
    "color:#654321:uncovered",
    "fontSize:13:uncovered",
  ]);

  const elsewhere = scanSource('const c = "#123456";', ADMIN, policy);
  assert.deepEqual(withStatus(elsewhere), ["color:#123456:uncovered"]);
});

test("a policy names exact files, and every allow rule names both files and values", () => {
  const scan = (policy) => () => scanSource("", APP, policy);
  assert.throws(
    scan({ tokenFiles: ["apps/app/src/theme/**"] }),
    /tokenFiles must list exact file paths/,
  );
  assert.throws(
    scan({ allow: [{ id: "everywhere", values: ["#06C755"] }] }),
    /needs an id, paths and values/,
  );
  assert.throws(
    scan({ allow: [{ id: "whole-file", paths: [APP] }] }),
    /needs an id, paths and values/,
  );
  assert.throws(
    scan({
      allow: [{ id: "folder", paths: ["apps/app/**"], values: ["#06C755"] }],
    }),
    /must list exact file paths/,
  );
});

test("the shipped policy counts helpers, demo data and interface colours in mark or art files", () => {
  const status = (source, file) =>
    scanSource(source, file, POLICY).map((f) =>
      [f.category, f.value, f.status, f.rule].filter(Boolean).join(":"),
    );
  assert.deepEqual(
    status(
      "const s = { fontSize: 22 };",
      "apps/app/src/theme/sectionHeader.ts",
    ),
    ["fontSize:22:uncovered"],
  );
  assert.deepEqual(
    status('const c = "#00CC99";', "apps/app/src/theme/colorPalettes.ts"),
    ["color:#00CC99:tokenFile"],
  );
  assert.deepEqual(
    status('const glow = "#4285F4";', "apps/app/src/design/webDesignParity.ts"),
    ["color:#4285F4:uncovered"],
  );
  assert.deepEqual(
    status(
      'const f = "#1877F2";',
      "apps/app/src/components/SocialBrandIcons.tsx",
    ),
    ["color:#1877F2:allowed:partner-brand-colours"],
  );
  assert.deepEqual(
    status(
      'const luma = "#1F2421"; const youtube = "#FF0000";',
      "apps/app/src/screens/guide/settings/SettingsGuideCommunity.tsx",
    ),
    [
      "color:#1F2421:uncovered",
      "color:#FF0000:allowed:partner-mark-black-white-red",
    ],
  );
  assert.deepEqual(
    status(
      'const apple = "#3B3B3B";',
      "apps/app/src/components/ProfileSocialBrandIcons.tsx",
    ),
    ["color:#3B3B3B:uncovered"],
  );
  assert.deepEqual(
    status(
      'const ground = pickThemed(colors, "#E8F8F2", colors.primarySoft); const skin = "#D4A574";',
      "apps/app/src/components/golink/GoLinkGuidelineIllustrations.tsx",
    ),
    ["color:#D4A574:allowed:illustrations", "color:#E8F8F2:uncovered"],
  );
  assert.deepEqual(
    status(
      'const stop = "#00CC99";',
      "apps/app/src/components/QuestCoinIcon.tsx",
    ),
    ["color:#00CC99:uncovered"],
  );
});

test("the design-set split reads what the gate reads, so a class after a URL is not blocked", () => {
  const source = [
    'export const A = () => <a href="https://x.co" className="text-[11px]">x</a>;',
    'const label = "text-[11px]";',
  ].join("\n");
  assert.deepEqual(withStatus(scanSource(source, ADMIN)), [
    "fontSize:11:uncovered",
    "fontSize:11:designSet",
  ]);
});

test("the audit marks as design-set exactly what the design-set gate reports", (t) => {
  // One file run through the real gate and through the audit. The gate cannot
  // see a class after `https://` (it masks the rest of the line as a comment),
  // honours `design-ok:` on the line or within the five lines above, and splits
  // a template literal on `${...}`. The audit must agree line for line.
  const source = [
    'export const A = () => <a href="https://x.co" className="text-[11px]">x</a>;',
    'const label = "text-[11px] text-[#ff0000]";',
    "// design-ok: a reviewed exception",
    "",
    "",
    "",
    "",
    'const fiveBelow = "text-[13px]";',
    'const sixBelow = "text-[14px]";',
    "const tpl = `text-[12px] ${x} text-[#00ff00]`;",
    "/* text-[15px] in a comment */",
  ].join("\n");
  const fixture = path.join(tempDir(t), "Parity.tsx");
  writeFileSync(fixture, source);
  const gate = spawnSync(process.execPath, [GATE, fixture], {
    encoding: "utf8",
  });
  const fromGate = [
    ...gate.stderr.matchAll(/Parity\.tsx:(\d+) {2}(?:SIZE|COLOR)\[([^\s]+)\]/g),
  ]
    .map(([, line, token]) => {
      const inner = /^text-\[(.+)\]$/.exec(token)[1];
      return /^#/.test(inner)
        ? `${line}:color:${inner.toUpperCase()}`
        : `${line}:fontSize:${inner.replace(/px$/, "")}`;
    })
    .sort();
  const fromAudit = scanSource(source, ADMIN)
    .filter((f) => f.status === "designSet")
    .map((f) => `${f.line}:${f.category}:${f.value}`)
    .sort();
  assert.deepEqual(fromGate, [
    "10:color:#00FF00",
    "10:fontSize:12",
    "2:color:#FF0000",
    "2:fontSize:11",
    "9:fontSize:14",
  ]);
  assert.deepEqual(fromAudit, fromGate);
});

test("the audit and the gate keep no reading code of their own", () => {
  // The comment masking, chunk extraction and `design-ok:` window live once,
  // in apps/admin/scripts/design-set.mjs, and both import them (#3357).
  for (const file of [SCRIPT, GATE]) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(
      text,
      /function (?:maskComments|extractChunks|isSuppressed|suppressedAt|lineOf)\(text/,
      `${path.basename(file)} defines its own reading function`,
    );
    assert.doesNotMatch(
      text,
      /["']design-ok:["']|SUPPRESS_LOOKBEHIND/,
      `${path.basename(file)} keeps its own design-ok window`,
    );
  }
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

test("in CSS, a custom property set in a :root or .dark rule is a token definition, like @theme; every other declaration counts", () => {
  // The admin's dark values (#4358) sit in `.dark`, pinned to tokens.json by
  // ggcTokens.css.test.ts, so a new dark token is not drift (#5662 round 4, M1).
  const css = [
    "@layer base {",
    "  .dark {",
    "    --color-ggc-x: #123456;",
    "    --ggc-shadow-y: 0 1px 2px rgba(0, 0, 0, 0.5);",
    "    --ggc-multi: var(",
    "      --a,",
    "      #abcdef",
    "    );",
    "    color: #fedcba;",
    "    --glyph: url(data:x;y), #777777;",
    '    --quoted: "a;b" #888888;',
    "  }",
    "}",
    ":root,\n.dark{ --color-z: #111111; padding: 12px }",
    ".dark .foo { color: #123456; --local: #222222; }",
    ".dark { .nested { --n: #333333; --n2: #999999; } --after: #666666; }",
    "html { --h: #444444; }",
    "@media (min-width: 1px) { :root { --m: #555555 } }",
  ].join("\n");
  assert.deepEqual(brief(scanSource(css, "apps/admin/src/app/globals.css")), [
    "9:color:#FEDCBA",
    "15:spacing:12",
    "16:color:#123456",
    "16:color:#222222",
    "17:color:#333333",
    "17:color:#999999",
    "18:color:#444444",
  ]);
});

test("the admin stylesheet's .dark token block counts nothing, and its other rules still count", () => {
  const file = "apps/admin/src/app/globals.css";
  const source = readFileSync(path.join(REPO, file), "utf8");
  const lines = source.split("\n");
  const start = lines.findIndex((l) => /^\s*\.dark\s*\{\s*$/.test(l)) + 1;
  const end = start + lines.slice(start).findIndex((l) => /^\s*\}\s*$/.test(l));
  assert.ok(start > 0 && end > start, "globals.css has a .dark token block");
  const tokens = lines
    .slice(start, end)
    .filter((l) => /^\s*--[\w-]+:.*(?:#[0-9a-f]{3,8}\b|rgba?\()/i.test(l));
  assert.ok(tokens.length >= 40, `${tokens.length} dark colour tokens`);
  const found = scanSource(source, file, POLICY);
  assert.deepEqual(
    found.filter((f) => f.line > start && f.line <= end + 1),
    [],
  );
  assert.ok(found.some((f) => f.line > end + 1), "the rest of the file counts");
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

test("CSS @apply class lists count, and so do their arbitrary colours", () => {
  const css =
    ".tip { @apply !mb-0 !text-[10px] rounded-[40px] border-[0.5px] bg-[rgb(0_0_0/0.5)]; }";
  assert.deepEqual(brief(scanSource(css, "apps/admin/src/app/globals.css")), [
    "1:color:rgb(0 0 0/0.5)",
    "1:fontSize:10",
    "1:radius:40",
  ]);
});

test("percentages never count, with or without decimals", () => {
  const source =
    'const s = { padding: "12.5%", margin: "50%", gap: "12.5px" };';
  assert.deepEqual(brief(scanSource(source, APP)), ["1:spacing:12.5"]);
});

test("rgb() written with Tailwind's underscores counts in a class", () => {
  const source = 'const cls = "bg-[rgb(0_0_0/0.5)] p-4";';
  assert.deepEqual(brief(scanSource(source, APP)), ["1:color:rgb(0 0 0/0.5)"]);
});

test("a short hex that reads as a word, or runs into a dot, is not a colour", () => {
  const source = [
    'const anchor = "#add";',
    'const word = "#cafe";',
    'const file = "#0af.svg";',
    'const white = "#fff";',
    'const mixed = "#0af";',
  ].join("\n");
  assert.deepEqual(brief(scanSource(source, APP)), [
    "4:color:#FFF",
    "5:color:#0AF",
  ]);
});

test("a short hex made only of letters or digits counts in a style value, never in prose or a link", () => {
  const source = [
    'const cls = "bg-[#abc] border-[#eef]/50 shadow-[0_0_0_1px_#cab] p-4";',
    'const s = { color: "#eef", fill: "#123", borderColor: dark ? "#abc" : "#fed" };',
    'export const X = () => <path fill="#cab" stopColor={"#bad"} />;',
    'const css = "color: #dad; border: 1px solid #bed";',
    'const link = { href: "#add", note: "see #2465 and #cafe" };',
    'const prose = "Status: #add, refs: #1234";',
    'const ref = "bg-[url(#add)] #fed";',
  ].join("\n");
  assert.deepEqual(brief(scanSource(source, APP)), [
    "1:color:#ABC",
    "1:color:#CAB",
    "1:color:#EEF",
    "2:color:#123",
    "2:color:#ABC",
    "2:color:#EEF",
    "2:color:#FED",
    "3:color:#BAD",
    "3:color:#CAB",
    "4:color:#BED",
    "4:color:#DAD",
  ]);
});

test("in CSS, a short hex made only of letters counts in a declaration, not in a selector", () => {
  const css = [
    "#add { color: #eef; }",
    ".border:hover #bad { border: 1px solid #cab }",
    "@media (min-width: 1px) { .b { background:#fed } }",
  ].join("\n");
  assert.deepEqual(brief(scanSource(css, "apps/admin/src/app/globals.css")), [
    "1:color:#EEF",
    "2:color:#CAB",
    "3:color:#FED",
  ]);
});

test("a short hex made only of letters or digits counts in a colour list, after &&, ?? or ||, in a colour variable and in a colour template", () => {
  const source = [
    'export const A = () => <LinearGradient colors={["#abc", "#fed"]} />;',
    'const chart = { colors: ["#cab", "#123"] };',
    'const s = { color: on && "#bad", borderColor: fallback ?? "#dad", outlineColor: x || "#eef" };',
    'const accent = "#ace"; const cardBorder = "#bed"; const label = "#add";',
    "const t = { border: `1px solid ${c} #fab`, fill: `#cab`, title: `see ${n} #add` };",
    'function Dot({ fill = "#fad", tint: dot = "#cad", href = "#bee" }) {}',
    "const p = { padding: compact && 8 };",
  ].join("\n");
  assert.deepEqual(brief(scanSource(source, APP)), [
    "1:color:#ABC",
    "1:color:#FED",
    "2:color:#123",
    "2:color:#CAB",
    "3:color:#BAD",
    "3:color:#DAD",
    "3:color:#EEF",
    "4:color:#ACE",
    "4:color:#BED",
    "5:color:#CAB",
    "5:color:#FAB",
    "6:color:#CAD",
    "6:color:#FAD",
    "7:spacing:8",
  ]);
});

test("a short hex in prose, a Markdown link or an unclosed bracket is not a colour", () => {
  const source = [
    'const a = "Fixed in [#2465](https://x) and [#add]";',
    'const b = "Pick a color: see #123 for details";',
    'const c = "Background: #1234 was the ticket";',
    'const d = "bg-[#abc p-4";',
    'const e = "[color:#cab] hover:fill-[#bad] [&>svg]:stroke-[#fed]";',
    'const f = "color: #dad; margin: 0";',
  ].join("\n");
  assert.deepEqual(brief(scanSource(source, APP)), [
    "5:color:#BAD",
    "5:color:#CAB",
    "5:color:#FED",
    "6:color:#DAD",
  ]);
});

test("a short hex made only of letters or digits counts as a parameter default, a colour helper's argument, a colour function's result, a palette entry and an assignment", () => {
  const source = [
    'function f(color = "#abc") {} const g = (fill = "#cab") => fill;',
    'const c = pickThemed(colors, "#eef", colors.surface); const d = withAlpha("#123", 0.5);',
    'function accentFor(x) { return x ? "#fed" : "#cab"; }',
    'const tintFor = (x) => "#fed"; const o = { get borderColor() { return "#bad"; } };',
    'const palette = { primary: "#abc" } as const; const colors = { light: { surface: "#eef" } };',
    'let color; color = "#dad"; s.borderColor = "#bed";',
    'const s = { iconFill: "#ace", BRAND_COLOR: "#123", "stop-color": "#fed" };',
    'const gradient = "linear-gradient(90deg, #abc 0%, var(--x, #fed) 100%)"; const border = "1px solid #bad !important";',
    'const e = brandMarkFill("#cad"); const h = theme.withAlpha("#bed", 0.2);',
    "const u = { border: `${w}px solid #fab` }; const v = { border: `1px solid${x}#bad` };",
    's["stroke"] = "#fab"; const p = { shadowFor: () => "#ace" }; const tint = ((x) => "#cab") as F;',
  ].join("\n");
  assert.deepEqual(brief(scanSource(source, APP)), [
    "1:color:#ABC",
    "1:color:#CAB",
    "2:color:#123",
    "2:color:#EEF",
    "3:color:#CAB",
    "3:color:#FED",
    "4:color:#BAD",
    "4:color:#FED",
    "5:color:#ABC",
    "5:color:#EEF",
    "6:color:#BED",
    "6:color:#DAD",
    "7:color:#123",
    "7:color:#ACE",
    "7:color:#FED",
    "8:color:#ABC",
    "8:color:#BAD",
    "8:color:#FED",
    "9:color:#BED",
    "9:color:#CAD",
    "10:color:#BAD",
    "10:color:#FAB",
    "11:color:#ACE",
    "11:color:#CAB",
    "11:color:#FAB",
  ]);
});

test("a short hex made only of letters or digits counts in a colour map, a class field and a colour constructor, through satisfies, ! and <T>, under an acronym and in every colour helper", () => {
  const source = [
    'export const statusColorMap = { ok: "#abc" }; export const COLORS_BY_STATUS = { ok: "#bcd" };',
    'export const TONE: Record<string, string> = { ok: "#cde" }; class T { color = "#def"; }',
    'export const c = new Color("#123"); export const BGColor = "#234";',
    'export const palette = { a: "#345" } satisfies Record<string, string>; export const accent = "#456"!;',
    'export const tint = <string>"#567";',
    'export const r = hexToRgba("#678", 0.5); export const s = toSvgStop("#789");',
  ].join("\n");
  // `<string>"#567"` parses only in a .ts file.
  assert.deepEqual(brief(scanSource(source, "apps/app/src/screens/colours.ts")), [
    "1:color:#ABC",
    "1:color:#BCD",
    "2:color:#CDE",
    "2:color:#DEF",
    "3:color:#123",
    "3:color:#234",
    "4:color:#345",
    "4:color:#456",
    "5:color:#567",
    "6:color:#678",
    "6:color:#789",
  ]);
  // A name whose last word is not a colour or a list of colours is not one.
  assert.deepEqual(
    brief(
      scanSource(
        'const colorScheme = "#123"; const fillRule = "#234"; const colorForm = "#345"; new Formatter("#456");',
        APP,
      ),
    ),
    [],
  );
});

test("in CSS, an outline declaration takes a colour", () => {
  assert.deepEqual(
    brief(scanSource(".a {\n  outline: 2px solid #abc;\n}\n", "apps/app/src/styles/focus.css")),
    ["2:color:#ABC"],
  );
});

test("a short hex made only of letters or digits is not a colour in prose under a colour name, after a word ending in fill, or in what another function takes or returns", () => {
  const source = [
    'const gradient = "Gradient #123 failed"; const colors = ["Pick #123", "and #456"];',
    'const s = { autofill: "#add" }; const prefill = "#add"; const strokeWidth = "#123";',
    'function issueRef() { return "#123"; } const anchor = () => "#add";',
    'ctx.fillText("#123", 0, 0); track("#add"); const labels = { primary: "#123" };',
    'const note = "see([#123]) and x[#456]"; let ref; ref = "#add";',
    'const palette = { title: "Pick #123" }; const accentFor = () => "Ask #add";',
  ].join("\n");
  assert.deepEqual(brief(scanSource(source, APP)), []);
});

test("a template reads as CSS from all its parts, and the ${ of an interpolation is not a selector", () => {
  const source = [
    "const a = `color: #abc ${x};`;",
    "const b = `a ${x} color: #cab ${y};`;",
    "const c = `see #123 ${x} or #add`;",
    "const d = `#add ${x} { color: red; }`;",
  ].join("\n");
  assert.deepEqual(brief(scanSource(source, APP)), [
    "1:color:#ABC",
    "2:color:#CAB",
  ]);
});

test("an allow rule with classNames false covers plain values, not the same value in a Tailwind class", () => {
  const policy = {
    allow: [
      {
        id: "chart",
        categories: ["color", "radius"],
        classNames: false,
        paths: [ADMIN],
        values: ["#3B82F6", "8"],
      },
    ],
  };
  const source = [
    'export const SERIES = ["#3B82F6"];',
    'const card = "border-l-[#3B82F6] bg-[#3B82F6]/[0.06] rounded-[8px]";',
    "const options = { borderRadius: 8 };",
  ].join("\n");
  assert.deepEqual(
    scanSource(source, ADMIN, policy).map(
      (f) => `${f.line}:${f.category}:${f.value}:${f.status}`,
    ),
    [
      "1:color:#3B82F6:allowed",
      "2:color:#3B82F6:uncovered",
      "2:color:#3B82F6:uncovered",
      "2:radius:8:uncovered",
      "3:radius:8:allowed",
    ],
  );
  assert.throws(
    () =>
      scanSource("", ADMIN, {
        allow: [{ ...policy.allow[0], classNames: "no" }],
      }),
    /classNames must be true or false/,
  );
});

test("the shipped chart rules allow the chart options, not the summary-card classes beside them", () => {
  const file = "apps/admin/src/constants/statisticsChartTheme.ts";
  const findings = scanSource(
    readFileSync(path.join(REPO, file), "utf8"),
    file,
    POLICY,
  );
  const at = (line) =>
    findings.filter((f) => f.line === line).map((f) => f.status);
  assert.deepEqual(at(6), ["allowed"]);
  assert.deepEqual(at(14), ["uncovered", "uncovered", "uncovered"]);
  assert.equal(
    findings.filter((f) => f.status === "allowed").length,
    4,
    "only the four series colours are chart options",
  );
});

test("the command exits 0 on a clean check and 1 on a stale baseline entry", (t) => {
  // A fixture, not the whole admin: three whole-tree scans here took 4.7 s and
  // shared the delivery job's CPU with tests that have a 3 s budget (#5662 H1).
  const page = "apps/admin/src/app/page.tsx";
  const root = fixtureRepo(
    t,
    { [page]: 'export const cls = "rounded-md border-[#C9D8F5] p-[10px]";\n' },
    { admin: 2 },
  );
  const baseline = path.join(root, "baseline.json");
  const args = ["--root", root, "--app", "admin"];
  assert.equal(run([...args, "--write-baseline", baseline]).status, 0);
  const clean = run([...args, "--check", baseline]);
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(clean.stderr, "");
  assert.equal(JSON.parse(readFileSync(baseline, "utf8")).findings.length, 2);

  // The colour is fixed and nothing new arrived: only the rewrite is left.
  writeFileSync(
    path.join(root, page),
    'export const cls = "rounded-md p-[10px]";\n',
  );
  const stale = run([...args, "--check", baseline]);
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /no longer match anything/);
  assert.match(stale.stderr, /npm run design-tokens:baseline/);
  assert.doesNotMatch(stale.stderr, /new finding|above first|move/);
});

test("bad input exits 2: an empty value, a baseline of the wrong shape, an unknown app", (t) => {
  const wrongShape = path.join(tempDir(t), "wrong-shape.json");
  writeFileSync(wrongShape, JSON.stringify({ findings: "none" }));
  assert.equal(run(["--check", ""]).status, 2);
  assert.equal(run(["--app", "admin", "--check", wrongShape]).status, 2);
  assert.equal(run(["--app", "web"]).status, 2);
  // A name every object inherits is still not an app.
  assert.equal(run(["--app", "toString"]).status, 2);
});

test("the command still runs when started through a symlink", (t) => {
  const link = path.join(tempDir(t), "audit-link.mjs");
  symlinkSync(SCRIPT, link);
  const result = run(["--app", "web"], link);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--app must be one of admin, app/);
});

test("--check fails on a new raw hex in a screen file in either app, and names it", (t) => {
  const root = fixtureRepo(t, {
    "apps/app/src/screens/NewScreen.tsx":
      'export const s = { flex: 1 };\nexport const t = { color: "#123456" };\n',
    "apps/admin/src/app/new/page.tsx":
      'export const cls = "rounded-md border-[#C9D8F5]";\n',
  });
  const baseline = path.join(root, "baseline.json");
  writeFileSync(baseline, EMPTY_BASELINE);

  const app = run(["--root", root, "--app", "app", "--check", baseline]);
  assert.equal(app.status, 1, app.stderr);
  assert.match(
    app.stderr,
    /apps\/app\/src\/screens\/NewScreen\.tsx:2 {2}color {2}#123456/,
  );
  assert.doesNotMatch(app.stderr, /apps\/admin/);

  const admin = run(["--root", root, "--app", "admin", "--check", baseline]);
  assert.equal(admin.status, 1, admin.stderr);
  assert.match(
    admin.stderr,
    /apps\/admin\/src\/app\/new\/page\.tsx:1 {2}color {2}#C9D8F5/,
  );
});

test("--check passes on the recorded findings, fails on one more, and lets a design-ok through", (t) => {
  const screen = "apps/app/src/screens/NewScreen.tsx";
  const root = fixtureRepo(
    t,
    { [screen]: 'export const t = { color: "#123456" };\n' },
    { app: 1 },
  );
  const baseline = path.join(root, "baseline.app.json");
  const check = () =>
    run(["--root", root, "--app", "app", "--check", baseline]);
  const write = run([
    "--root",
    root,
    "--app",
    "app",
    "--write-baseline",
    baseline,
  ]);
  assert.equal(write.status, 0, write.stderr);
  assert.equal(check().status, 0);

  writeFileSync(
    path.join(root, screen),
    'export const t = { color: "#123456" };\nexport const u = { borderColor: "#123456" };\n',
  );
  const more = check();
  assert.equal(more.status, 1);
  assert.match(more.stderr, /NewScreen\.tsx:2 {2}color {2}#123456/);

  writeFileSync(
    path.join(root, screen),
    'export const t = { color: "#123456" };\n// design-ok: the partner asked for this exact border\nexport const u = { borderColor: "#123456" };\n',
  );
  assert.equal(check().status, 0);
});

test("a baseline holds one finding per line, so a fixed value removes one line", (t) => {
  const root = fixtureRepo(
    t,
    {
      "apps/app/src/screens/A.tsx":
        'export const t = { color: "#123456", padding: 12 };\nexport const u = { color: "#123456" };\n',
    },
    { app: 3 },
  );
  const baseline = path.join(root, "baseline.json");
  assert.equal(
    run(["--root", root, "--app", "app", "--write-baseline", baseline]).status,
    0,
  );
  assert.equal(
    readFileSync(baseline, "utf8"),
    [
      "{",
      '  "findings": [',
      '    {"file":"apps/app/src/screens/A.tsx","category":"color","value":"#123456","count":2},',
      '    {"file":"apps/app/src/screens/A.tsx","category":"spacing","value":"12","count":1}',
      "  ]",
      "}",
      "",
    ].join("\n"),
  );
});

test("--write-baseline never grows a baseline under its ceiling: it refuses and leaves the file as it was", (t) => {
  const screen = "apps/app/src/screens/A.tsx";
  const root = fixtureRepo(
    t,
    { [screen]: 'export const t = { color: "#123456" };\n' },
    { app: 3 },
  );
  const baseline = path.join(root, "baseline.json");
  const rewrite = () =>
    run(["--root", root, "--app", "app", "--write-baseline", baseline]);
  // The ceiling has room for 3, but the baseline held 0 (#5662 round 3, M1:
  // the ceiling stays above the baseline between ratchet changes).
  writeFileSync(baseline, EMPTY_BASELINE);
  const grown = rewrite();
  assert.equal(grown.status, 1);
  assert.match(
    grown.stderr,
    /not written: the app baseline would grow from 0 to 1 finding\(s\)/,
  );
  assert.match(grown.stderr, /A baseline only shrinks/);
  assert.equal(readFileSync(baseline, "utf8"), EMPTY_BASELINE);

  // The previous total is the sum of the counts, not the number of entries.
  writeFileSync(
    path.join(root, screen),
    'export const t = { color: "#123456" };\n'.repeat(3),
  );
  const two = `${JSON.stringify({
    findings: [{ file: screen, category: "color", value: "#123456", count: 2 }],
  })}\n`;
  writeFileSync(baseline, two);
  const byCount = rewrite();
  assert.equal(byCount.status, 1);
  assert.match(byCount.stderr, /would grow from 2 to 3 finding\(s\)/);
  assert.equal(readFileSync(baseline, "utf8"), two);

  // Shrinking, or keeping the total, is always written.
  writeFileSync(path.join(root, screen), 'export const t = { color: "#123456" };\n'.repeat(2));
  const same = rewrite();
  assert.equal(same.status, 0, same.stderr);
  assert.equal(same.stderr, "");
  writeFileSync(path.join(root, screen), "export {};\n");
  const shrunk = rewrite();
  assert.equal(shrunk.status, 0);
  assert.equal(shrunk.stderr, "");
  assert.match(shrunk.stdout, /from 2 to 0/);
});

test("--write-baseline refuses to take a baseline over its ceiling in policy.json, and leaves the file as it was", (t) => {
  const ceiling = 2;
  const page = "apps/admin/src/app/page.tsx";
  const root = fixtureRepo(
    t,
    { [page]: 'export const c = { color: "#123456" };\n'.repeat(ceiling) },
    { admin: ceiling },
  );
  const baseline = path.join(root, "baseline.admin.json");
  const args = ["--root", root, "--app", "admin"];
  const atCeiling = run([...args, "--write-baseline", baseline]);
  assert.equal(atCeiling.status, 0, atCeiling.stderr);
  assert.equal(totalOf(baseline), ceiling);
  const before = readFileSync(baseline, "utf8");

  writeFileSync(
    path.join(root, page),
    'export const c = { color: "#123456" };\n'.repeat(ceiling + 1),
  );
  const over = run([...args, "--write-baseline", baseline]);
  assert.equal(over.status, 1);
  assert.match(
    over.stderr,
    new RegExp(
      `admin baseline would hold ${ceiling + 1} finding\\(s\\), over its ceiling of ${ceiling}`,
    ),
  );
  assert.equal(
    readFileSync(baseline, "utf8"),
    before,
    "the file is not rewritten",
  );
});

test("--check fails when a baseline holds more than its ceiling, even with no new finding", (t) => {
  const ceiling = 2;
  const page = "apps/admin/src/app/page.tsx";
  const root = fixtureRepo(
    t,
    { [page]: 'export const c = { color: "#123456" };\n'.repeat(ceiling + 1) },
    { admin: ceiling },
  );
  const baseline = path.join(root, "baseline.admin.json");
  writeFileSync(
    baseline,
    JSON.stringify({
      findings: [
        { file: page, category: "color", value: "#123456", count: ceiling + 1 },
      ],
    }),
  );
  const check = run(["--root", root, "--app", "admin", "--check", baseline]);
  assert.equal(check.status, 1);
  assert.doesNotMatch(check.stderr, /new finding|no longer match/);
  assert.match(
    check.stderr,
    new RegExp(
      `admin baseline holds ${ceiling + 1} finding\\(s\\), over its ceiling of ${ceiling}`,
    ),
  );
  // On main this follows two growths that merged with no conflict; the
  // message says so and how to recover (#5662 round 4, M2).
  assert.match(check.stderr, /two changes that each grew it merged/);
  assert.match(
    check.stderr,
    /npm run design-tokens:baseline` on the merged tree.*prints the ceiling line/s,
  );

  // Each app is held to its own ceiling: the customer app's entries in a
  // shared baseline never count against the admin's.
  writeFileSync(
    path.join(root, page),
    'export const c = { color: "#123456" };\n'.repeat(ceiling),
  );
  writeFileSync(
    baseline,
    JSON.stringify({
      findings: [
        { file: page, category: "color", value: "#123456", count: ceiling },
        { file: APP, category: "color", value: "#123456", count: 10 },
      ],
    }),
  );
  const own = run(["--root", root, "--app", "admin", "--check", baseline]);
  assert.equal(own.status, 0, own.stderr);
});

test("a baseline under its ceiling passes: a fix leaves policy.json alone, and the output names the ratchet, a gap of one included", (t) => {
  const screen = "apps/app/src/screens/A.tsx";
  const root = fixtureRepo(
    t,
    { [screen]: 'export const t = { color: "#123456" };\n'.repeat(2) },
    { app: 2 },
  );
  const baseline = path.join(root, "baseline.app.json");
  const args = ["--root", root, "--app", "app"];
  const ratchet =
    /ceilings\.app in scripts\/design-tokens\/policy\.json is 2, above the 1 finding\(s\) the app baseline holds\. Leave it alone in a fix.*a separate ratchet change lowers it to the baseline/;
  const first = run([...args, "--write-baseline", baseline]);
  assert.equal(first.status, 0, first.stderr);
  assert.doesNotMatch(first.stdout, /ceiling/);
  const atCeiling = run([...args, "--check", baseline]);
  assert.equal(atCeiling.status, 0, atCeiling.stderr);
  assert.doesNotMatch(atCeiling.stdout + atCeiling.stderr, /ceiling/);

  // One of the two is fixed and the baseline rewritten. The ceiling stays at
  // 2: two fixes that each lowered it to 1 would merge into a ceiling of 1
  // over a baseline of 0, and turn main red (#5662 round 3, M1).
  writeFileSync(
    path.join(root, screen),
    'export const t = { color: "#123456" };\n',
  );
  const rewrite = run([...args, "--write-baseline", baseline]);
  assert.equal(rewrite.status, 0, rewrite.stderr);
  assert.equal(rewrite.stderr, "");
  assert.match(rewrite.stdout, ratchet);
  const under = run([...args, "--check", baseline]);
  assert.equal(under.status, 0, under.stderr);
  assert.equal(under.stderr, "");
  assert.match(under.stdout, /no new drift; 1 known finding/);
  assert.match(under.stdout, ratchet);

  // The ratchet change itself: the ceiling comes down to the baseline.
  writePolicy(root, { ceilings: { admin: 0, app: 1 } });
  const lowered = run([...args, "--check", baseline]);
  assert.equal(lowered.status, 0, lowered.stderr);
  assert.equal(lowered.stderr, "");
  assert.doesNotMatch(lowered.stdout, /ceiling/);
});

/**
 * git in a fixture repository: no hooks, signing or editor from this machine,
 * and none of the GIT_* variables a pre-push hook sets for the real one.
 */
const git = (cwd, ...args) =>
  spawnSync(
    "git",
    [
      "-c",
      "user.name=audit-test",
      "-c",
      "user.email=audit-test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "merge.conflictStyle=merge",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      env: Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
      ),
    },
  );
const gitOk = (cwd, ...args) => {
  const result = git(cwd, ...args);
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
};
/** The fixture as the first commit on `main`. */
const commitAll = (root) => {
  gitOk(root, "init", "-q", "-b", "main");
  gitOk(root, "add", "-A");
  gitOk(root, "commit", "-q", "-m", "base");
};
const BASELINE_APP = "scripts/design-tokens/baseline.app.json";

test("two drift fixes merge with no conflict and leave the check green, and the gap they leave takes no new finding", (t) => {
  const screens = ["A", "B", "C", "D"].map(
    (n) => `apps/app/src/screens/${n}.tsx`,
  );
  const root = fixtureRepo(
    t,
    Object.fromEntries(
      screens.map((s) => [s, 'export const s = { color: "#123456" };\n']),
    ),
    { app: 4 },
  );
  const baseline = path.join(root, BASELINE_APP);
  const args = ["--root", root, "--app", "app"];
  const rewrite = () => run([...args, "--write-baseline", baseline]);
  assert.equal(rewrite().status, 0);
  commitAll(root);

  // Two PRs from the same main, each fixing one file as the output says:
  // rewrite the baseline, leave policy.json alone, check green.
  for (const [branch, screen] of [
    ["fix-a", screens[0]],
    ["fix-d", screens[3]],
  ]) {
    gitOk(root, "checkout", "-q", "-b", branch, "main");
    writeFileSync(path.join(root, screen), "export {};\n");
    const written = rewrite();
    assert.equal(written.status, 0, written.stderr);
    assert.match(written.stdout, /Leave it alone in a fix/);
    const own = run([...args, "--check", baseline]);
    assert.equal(own.status, 0, own.stderr);
    gitOk(root, "commit", "-q", "-a", "-m", branch);
  }
  gitOk(root, "checkout", "-q", "main");
  gitOk(root, "merge", "-q", "--no-ff", "--no-edit", "fix-a");
  gitOk(root, "merge", "-q", "--no-ff", "--no-edit", "fix-d");
  assert.equal(gitOk(root, "diff", "--name-only", "main~2", "HEAD", "--", POLICY_FILE), "");
  const merged = run([...args, "--check", baseline]);
  assert.equal(merged.status, 0, merged.stderr);
  assert.equal(merged.stderr, "");
  assert.equal(totalOf(baseline), 2);
  assert.match(merged.stdout, /is 4, above the 2 finding\(s\)/);

  // The gap of 2 under the ceiling takes no new literal through the rewrite
  // (#5662 round 2, M1), whatever the file on disk says first.
  writeFileSync(
    path.join(root, screens[0]),
    'export const s = { borderColor: "#654321" };\n',
  );
  const committed = readFileSync(baseline, "utf8");
  const grown = rewrite();
  assert.equal(grown.status, 1);
  assert.match(grown.stderr, /the app baseline would grow from 2 to 3 finding\(s\)/);
  assert.equal(readFileSync(baseline, "utf8"), committed);
  rmSync(baseline);
  const deleted = rewrite();
  assert.equal(deleted.status, 1, "a deleted file: the committed copy counts");
  assert.match(deleted.stderr, /would grow from 2 to 3/);
  assert.throws(() => readFileSync(baseline), /ENOENT/);
  writeFileSync(baseline, "<<<<<<< HEAD\n");
  const markers = rewrite();
  assert.equal(markers.status, 1, "conflict markers: the committed copy counts");
  assert.match(markers.stderr, /would grow from 2 to 3/);

  // Growth a reviewer agrees to (the audit itself counts more) sets the
  // ceiling line the refusal prints, in the same change. Under the ceiling
  // the cap stays where it is; only the stamp is new.
  writeFileSync(baseline, committed);
  const refused = rewrite();
  assert.equal(refused.status, 1);
  const asked = askedCeiling(refused, "app");
  assert.deepEqual(Object.keys(asked), ["max", "raisedFor"]);
  assert.equal(asked.max, 4);
  assert.match(asked.raisedFor, /^[0-9a-f]{12}$/);
  setCeiling(root, "app", asked);
  const agreed = rewrite();
  assert.equal(agreed.status, 0, agreed.stderr);
  assert.match(
    agreed.stderr,
    /the app baseline grew from 2 to 3 finding\(s\), which the raisedFor stamp on ceilings\.app agrees to/,
  );
  assert.equal(totalOf(baseline), 3);
  const check = run([...args, "--check", baseline]);
  assert.equal(check.status, 0, check.stderr);
});

/** One `#123456` in each named screen. */
const screensOf = (...names) =>
  Object.fromEntries(
    names.map((n) => [
      `apps/app/src/screens/${n}.tsx`,
      'export const s = { color: "#123456" };\n',
    ]),
  );
/** Main with these files, their baseline and an app ceiling of `ceiling`, committed. */
const growthRepo = (t, files, ceiling) => {
  const root = fixtureRepo(t, files, { app: ceiling });
  const baseline = path.join(root, BASELINE_APP);
  const args = ["--root", root, "--app", "app"];
  const rewrite = () => run([...args, "--write-baseline", baseline]);
  const check = () => run([...args, "--check", baseline]);
  assert.equal(rewrite().status, 0);
  commitAll(root);
  return { root, baseline, rewrite, check };
};

test("two agreed growths stamp different ceiling lines, so the second merge conflicts instead of leaving main over its ceiling", (t) => {
  const { root, baseline, rewrite, check } = growthRepo(
    t,
    screensOf("A", "H", "P", "Z"),
    4,
  );
  const stamps = [];
  for (const [branch, screen] of [
    ["grow-1", "D"],
    ["grow-2", "S"],
  ]) {
    gitOk(root, "checkout", "-q", "-b", branch, "main");
    writeFileSync(
      path.join(root, `apps/app/src/screens/${screen}.tsx`),
      'export const s = { color: "#abcdef" };\n',
    );
    // The edit both PRs used to make, "app": 4 to 5, no longer agrees to
    // anything: it is the one git merges as one (#5662 round 4, M2).
    setCeiling(root, "app", 5);
    const byHand = rewrite();
    assert.equal(byHand.status, 1, "a ceiling raised by hand agrees to nothing");
    assert.match(byHand.stderr, /would hold 5 finding\(s\), over its ceiling of 4|would grow from 4 to 5/);
    const asked = askedCeiling(byHand, "app");
    assert.equal(asked.max, 5);
    stamps.push(asked.raisedFor);
    setCeiling(root, "app", asked);
    const written = rewrite();
    assert.equal(written.status, 0, written.stderr);
    assert.equal(check().status, 0);
    gitOk(root, "add", "-A");
    gitOk(root, "commit", "-q", "-m", branch);
  }
  assert.notEqual(stamps[0], stamps[1]);

  gitOk(root, "checkout", "-q", "main");
  gitOk(root, "merge", "-q", "--no-ff", "--no-edit", "grow-1");
  const second = git(root, "merge", "-q", "--no-ff", "--no-edit", "grow-2");
  assert.notEqual(second.status, 0, "an identical ceiling line would merge into 6 over 5");
  assert.equal(
    gitOk(root, "diff", "--name-only", "--diff-filter=U"),
    `${POLICY_FILE}\n`,
    "the rows are far apart, so only the ceiling conflicts",
  );

  // The way out: keep main's ceiling and agree to the second growth on the
  // merged tree, which asks for a ceiling of 6.
  gitOk(root, "checkout", "--ours", "--", POLICY_FILE);
  assert.equal(totalOf(baseline), 6);
  const over = rewrite();
  assert.equal(over.status, 1);
  assert.match(over.stderr, /would hold 6 finding\(s\), over its ceiling of 5/);
  const asked = askedCeiling(over, "app");
  assert.equal(asked.max, 6);
  setCeiling(root, "app", asked);
  assert.equal(rewrite().status, 0);
  const merged = check();
  assert.equal(merged.status, 0, merged.stderr);
});

test("two growths that add the same value to the same file write different rows, so the second merge conflicts", (t) => {
  const screen = "apps/app/src/screens/A.tsx";
  const body = [
    "export const a = 1;",
    "export const b = 2;",
    'export const s = { color: "#123456" };',
    "export const c = 3;",
    "export const d = 4;",
  ];
  const { root, rewrite } = growthRepo(
    t,
    { [screen]: `${body.join("\n")}\n` },
    1,
  );
  const added = 'export const n = { color: "#abcdef" };';
  for (const [branch, lines] of [
    ["grow-top", [added, ...body]],
    ["grow-bottom", [...body, added]],
  ]) {
    gitOk(root, "checkout", "-q", "-b", branch, "main");
    writeFileSync(path.join(root, screen), `${lines.join("\n")}\n`);
    const refused = rewrite();
    assert.equal(refused.status, 1);
    setCeiling(root, "app", askedCeiling(refused, "app"));
    assert.equal(rewrite().status, 0);
    gitOk(root, "commit", "-q", "-a", "-m", branch);
  }
  gitOk(root, "checkout", "-q", "main");
  gitOk(root, "merge", "-q", "--no-ff", "--no-edit", "grow-top");
  const second = git(root, "merge", "-q", "--no-ff", "--no-edit", "grow-bottom");
  // The screen merges clean with two copies; one identical row would record one.
  assert.notEqual(second.status, 0, "a new row carries its file's hash");
  assert.match(
    gitOk(root, "diff", "--name-only", "--diff-filter=U"),
    new RegExp(BASELINE_APP.replace(/[./]/g, "\\$&")),
  );
});

test("a ceiling lowered or raised by hand agrees to no growth; the stamped line does, committed first or not, for that baseline only", (t) => {
  const { root, baseline, rewrite } = growthRepo(t, screensOf("A", "B"), 4);
  const committed = readFileSync(baseline, "utf8");
  writeFileSync(
    path.join(root, "apps/app/src/screens/C.tsx"),
    'export const s = { color: "#abcdef" };\n',
  );
  // A ratchet change (4 to 3) is not a vote for the new literal beside it.
  setCeiling(root, "app", 3);
  const lowered = rewrite();
  assert.equal(lowered.status, 1);
  assert.match(lowered.stderr, /would grow from 2 to 3 finding\(s\)/);
  assert.equal(readFileSync(baseline, "utf8"), committed);
  const asked = askedCeiling(lowered, "app");
  assert.equal(asked.max, 3);

  // The right stamp under a max below the new total is still over the cap.
  setCeiling(root, "app", { ...asked, max: 2 });
  const under = rewrite();
  assert.equal(under.status, 1);
  assert.match(under.stderr, /would hold 3 finding\(s\), over its ceiling of 2/);
  assert.deepEqual(askedCeiling(under, "app"), asked);

  // The stamped line, committed before the rewrite (#5662 round 4, L2).
  setCeiling(root, "app", asked);
  gitOk(root, "commit", "-q", "-a", "-m", "agree to the growth first");
  const agreed = rewrite();
  assert.equal(agreed.status, 0, agreed.stderr);
  assert.equal(totalOf(baseline), 3);

  // The stamp names that baseline, so it agrees to nothing more.
  writeFileSync(
    path.join(root, "apps/app/src/screens/D.tsx"),
    'export const s = { color: "#abcdef" };\n',
  );
  const more = rewrite();
  assert.equal(more.status, 1);
  assert.match(more.stderr, /over its ceiling of 3/);
  const next = askedCeiling(more, "app");
  assert.equal(next.max, 4);
  assert.notEqual(next.raisedFor, readPolicy(root).ceilings.app.raisedFor);

  // Nor to the same literal fixed and then written again elsewhere in its
  // file: the new row carries the file's new hash, and so does the stamp.
  rmSync(path.join(root, "apps/app/src/screens/D.tsx"));
  writeFileSync(path.join(root, "apps/app/src/screens/C.tsx"), "export {};\n");
  assert.equal(rewrite().status, 0, "the fix shrinks the baseline to 2");
  writeFileSync(
    path.join(root, "apps/app/src/screens/C.tsx"),
    'export const n = 1;\nexport const s = { color: "#abcdef" };\n',
  );
  const back = rewrite();
  assert.equal(back.status, 1, "the stamp agreed to the first copy only");
  assert.match(back.stderr, /would grow from 2 to 3 finding\(s\)/);
});

test("a rewrite run from a git hook reads the fixture's own commit, not the repository GIT_DIR names", (t) => {
  // pre-push sets GIT_DIR for the real checkout; a fixture is its own repo.
  const { root, baseline } = growthRepo(t, screensOf("A"), 1);
  const other = fixtureRepo(t, { [BASELINE_APP]: EMPTY_BASELINE });
  commitAll(other);
  rmSync(baseline);
  const env = { ...process.env, GIT_DIR: path.join(other, ".git") };
  const hooked = run(
    ["--root", root, "--app", "app", "--write-baseline", baseline],
    SCRIPT,
    env,
  );
  assert.equal(hooked.status, 0, `the fixture's committed 1, not the other 0: ${hooked.stderr}`);
  assert.equal(totalOf(baseline), 1);
});

test("a fixture inside another checkout never reads that checkout's commit", (t) => {
  const outer = tempDir(t);
  writeFileSync(path.join(outer, "baseline.json"), EMPTY_BASELINE);
  commitAll(outer);
  const root = path.join(outer, "fixture");
  writePolicy(root, { ceilings: { admin: 0, app: 1 } });
  mkdirSync(path.join(root, "apps/app/src/screens"), { recursive: true });
  writeFileSync(
    path.join(root, "apps/app/src/screens/A.tsx"),
    'export const s = { color: "#123456" };\n',
  );
  // No baseline file in the fixture: there is no previous one, so a first
  // write under the ceiling goes through. Read from the outer repository,
  // `baseline.json` (0) would refuse it as growth.
  const first = run([
    "--root",
    root,
    "--app",
    "app",
    "--write-baseline",
    path.join(root, "baseline.json"),
  ]);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(totalOf(path.join(root, "baseline.json")), 1);
});

test("two fixes of the same entry conflict on its line instead of merging into a count that is too high", (t) => {
  const screen = "apps/app/src/screens/A.tsx";
  const other = "apps/app/src/screens/B.tsx";
  const line = (n) => `export const s${n} = { color: "#123456" };`;
  const root = fixtureRepo(
    t,
    {
      [screen]: `${[1, 2, 3].map(line).join("\n")}\n`,
      [other]: 'export const p = { padding: 12 };\n',
    },
    { app: 4 },
  );
  const baseline = path.join(root, BASELINE_APP);
  const args = ["--root", root, "--app", "app"];
  const rewrite = () => run([...args, "--write-baseline", baseline]);
  assert.equal(rewrite().status, 0);
  commitAll(root);
  const rowOf = (file) =>
    readFileSync(baseline, "utf8")
      .split("\n")
      .find((row) => row.includes(`"file":"${file}"`));
  const otherRow = rowOf(other);

  // Each PR fixes a different copy, so both lower the count from 3 to 2.
  const rows = {};
  for (const [branch, keep] of [
    ["fix-1", [2, 3]],
    ["fix-3", [1, 2]],
  ]) {
    gitOk(root, "checkout", "-q", "-b", branch, "main");
    writeFileSync(path.join(root, screen), `${keep.map(line).join("\n")}\n`);
    assert.equal(rewrite().status, 0);
    rows[branch] = rowOf(screen);
    assert.match(rows[branch], /"count":2,"sourceHash":"[0-9a-f]{8}"/);
    assert.equal(rowOf(other), otherRow, "an unchanged entry keeps its line");
    gitOk(root, "commit", "-q", "-a", "-m", branch);
  }
  assert.notEqual(rows["fix-1"], rows["fix-3"]);

  gitOk(root, "checkout", "-q", "main");
  gitOk(root, "merge", "-q", "--no-ff", "--no-edit", "fix-1");
  const second = git(root, "merge", "-q", "--no-ff", "--no-edit", "fix-3");
  assert.notEqual(second.status, 0, "an identical count line would merge into 2 over 1 copy");
  assert.equal(
    gitOk(root, "diff", "--name-only", "--diff-filter=U"),
    `${BASELINE_APP}\n`,
  );
  // The way out: rewrite the merged tree. It reads the committed copy (2),
  // so it may only shrink, and writes 1.
  const resolved = rewrite();
  assert.equal(resolved.status, 0, resolved.stderr);
  const check = run([...args, "--check", baseline]);
  assert.equal(check.status, 0, check.stderr);
  assert.equal(totalOf(baseline), 2, "one copy in A.tsx and the padding in B.tsx");
});

test("a check or rewrite with no ceiling for a scanned app exits 2 and writes nothing", (t) => {
  const root = fixtureRepo(t, {
    "apps/admin/src/app/page.tsx": 'export const c = { color: "#123456" };\n',
  });
  writePolicy(root, { ceilings: { app: 0 } });
  const baseline = path.join(root, "baseline.admin.json");
  const args = ["--root", root, "--app", "admin"];
  const write = run([...args, "--write-baseline", baseline]);
  assert.equal(write.status, 2);
  assert.match(
    write.stderr,
    /has no ceiling for admin; add one under "ceilings"/,
  );
  assert.throws(() => readFileSync(baseline), /ENOENT/);
  writeFileSync(baseline, EMPTY_BASELINE);
  const check = run([...args, "--check", baseline]);
  assert.equal(check.status, 2);
  assert.match(check.stderr, /has no ceiling for admin/);
  // The customer app has its ceiling, so its own run goes on.
  const app = run(["--root", root, "--app", "app", "--check", baseline]);
  assert.equal(app.status, 0, app.stderr);
});

test("a rewrite of both apps refuses when either one would go over its ceiling or grow", (t) => {
  const page = "apps/admin/src/app/page.tsx";
  const root = fixtureRepo(
    t,
    {
      [page]: 'export const c = { color: "#123456" };\n'.repeat(2),
      "apps/app/src/screens/A.tsx": 'export const t = { color: "#123456" };\n',
    },
    { admin: 1, app: 1 },
  );
  const baseline = path.join(root, "baseline.json");
  const both = () => run(["--root", root, "--write-baseline", baseline]);
  const over = both();
  assert.equal(over.status, 1);
  assert.match(
    over.stderr,
    /admin baseline would hold 2 finding\(s\), over its ceiling of 1/,
  );
  assert.doesNotMatch(over.stderr, /the app baseline/);
  assert.throws(() => readFileSync(baseline), /ENOENT/);

  // Each app is held to its own previous total in a shared file: the admin
  // keeps its 2, the customer app would grow from 0 to 1.
  writePolicy(root, { ceilings: { admin: 2, app: 1 } });
  const held = `${JSON.stringify({
    findings: [{ file: page, category: "color", value: "#123456", count: 2 }],
  })}\n`;
  writeFileSync(baseline, held);
  const grow = both();
  assert.equal(grow.status, 1);
  assert.match(grow.stderr, /the app baseline would grow from 0 to 1 finding\(s\)/);
  assert.doesNotMatch(grow.stderr, /the admin baseline/);
  assert.equal(readFileSync(baseline, "utf8"), held);
  // The stamp covers the app's own rows only, so the app's own run asks for
  // the same line as the run of both.
  const own = run([
    "--root",
    root,
    "--app",
    "app",
    "--write-baseline",
    baseline,
  ]);
  assert.equal(own.status, 1);
  assert.deepEqual(askedCeiling(own, "app"), askedCeiling(grow, "app"));
  assert.doesNotMatch(grow.stderr, /^ {2}"admin":/m);
});

test("a policy ceiling is a whole number, or a whole max with a raisedFor stamp, for a known app", () => {
  const stamp = "0123456789ab";
  for (const ceilings of [
    { admin: -1 },
    { admin: 1.5 },
    { admin: "3" },
    { web: 3 },
    [1],
    [],
    null,
    { admin: { max: 3 } },
    { admin: { raisedFor: stamp } },
    { admin: { max: -1, raisedFor: stamp } },
    { admin: { max: 3, raisedFor: "0123456789" } },
    { admin: { max: 3, raisedFor: "0123456789AB" } },
    { admin: { max: 3, raisedFor: stamp, by: "me" } },
    { admin: [3, stamp] },
  ]) {
    assert.throws(
      () => scanSource("", APP, { ceilings }),
      /ceilings/,
      JSON.stringify(ceilings),
    );
  }
  assert.doesNotThrow(() => scanSource("", APP, { ceilings: { admin: 0 } }));
  assert.doesNotThrow(() =>
    scanSource("", APP, { ceilings: { admin: { max: 3, raisedFor: stamp } } }),
  );
});

test("the shipped policy gives each app a ceiling at or above its baseline", () => {
  // At or above, not equal: a fix leaves the ceiling alone and a separate
  // ratchet change lowers it, so two fixes never edit the same line of
  // policy.json (#5662 round 3, M1).
  for (const app of ["admin", "app"]) {
    const total = totalOf(
      path.join(REPO, `scripts/design-tokens/baseline.${app}.json`),
    );
    const ceiling = POLICY.ceilings?.[app];
    const max = typeof ceiling === "object" ? ceiling?.max : ceiling;
    assert.ok(Number.isInteger(max), `${app} has a ceiling`);
    assert.ok(total <= max, `${app}: ${total} over ${max}`);
  }
});

test("tests, test helpers, mocks and type declarations are never scanned", (t) => {
  const literal = 'export const s = { color: "#123456" };\n';
  const root = fixtureRepo(t, {
    "apps/app/src/screens/A.test.tsx": literal,
    "apps/app/src/__tests__/helper.ts": literal,
    "apps/app/src/test-support/render.tsx": literal,
    "apps/app/src/__mocks__/theme.ts": literal,
    "apps/app/src/types/theme.d.ts": `declare const c: "#123456";\n${literal}`,
  });
  const baseline = path.join(root, "baseline.json");
  writeFileSync(baseline, EMPTY_BASELINE);
  const check = run(["--root", root, "--app", "app", "--check", baseline]);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /0 file\(s\) checked/);
});

test("a baseline entry with a count of 0 is not a baseline", (t) => {
  const baseline = path.join(tempDir(t), "zero.json");
  writeFileSync(
    baseline,
    JSON.stringify({
      findings: [{ file: APP, category: "color", value: "#123456", count: 0 }],
    }),
  );
  const check = run(["--app", "app", "--check", baseline]);
  assert.equal(check.status, 2);
  assert.match(check.stderr, /is not a baseline/);
});

test("in the admin, a text-[...] class in a .ts file is the design-set check's too", () => {
  assert.deepEqual(
    withStatus(
      scanSource(
        'export const cls = "text-[#757575] border-[#C9D8F5]";\n',
        "apps/admin/src/lib/classes.ts",
      ),
    ),
    ["color:#757575:designSet", "color:#C9D8F5:uncovered"],
  );
});

test("a new finding names the baseline rewrite only when it looks like a move: same category and value, from a file that is gone", (t) => {
  const from = "apps/app/src/screens/Old.tsx";
  const to = "apps/app/src/screens/New.tsx";
  const OLD =
    'export const t = { color: "#123456", padding: 16 };\nexport const u = { color: "#123456" };\n';
  const root = fixtureRepo(t, { [from]: OLD }, { app: 3 });
  const baseline = path.join(root, "baseline.app.json");
  const args = ["--root", root, "--app", "app"];
  assert.equal(run([...args, "--write-baseline", baseline]).status, 0);
  const files = (old, next) => {
    rmSync(path.join(root, from), { force: true });
    rmSync(path.join(root, to), { force: true });
    if (old !== null) writeFileSync(path.join(root, from), old);
    if (next !== null) writeFileSync(path.join(root, to), next);
    return run([...args, "--check", baseline]);
  };
  const FIX_FIRST = /fix the new finding\(s\) above first/;

  // A brand-new value: the fix is a token, never a rewrite.
  const added = files(
    `${OLD}export const v = { borderColor: "#654321" };\n`,
    null,
  );
  assert.equal(added.status, 1);
  assert.match(added.stderr, /Old\.tsx:3 {2}color {2}#654321/);
  assert.doesNotMatch(added.stderr, /design-tokens:baseline|--write-baseline/);

  // The file moves whole: every new finding is a move, a count of 2 included.
  const moved = files(null, OLD);
  assert.equal(moved.status, 1);
  assert.match(moved.stderr, /New\.tsx:1 {2}color {2}#123456/);
  assert.match(
    moved.stderr,
    /\n3 of them match a stale entry .* looks like a move/s,
  );
  assert.match(moved.stderr, /npm run design-tokens:baseline/);
  assert.doesNotMatch(moved.stderr, FIX_FIRST);

  // A swap: one colour is fixed in Old.tsx, which is still there, and the
  // same colour is new in New.tsx. A rewrite would keep the total and the
  // ceiling, so it is new drift (#5662 round 2, M1).
  const swap = files(
    'export const t = { padding: 16 };\nexport const u = { color: "#123456" };\n',
    'export const w = { color: "#123456" };\n',
  );
  assert.equal(swap.status, 1);
  assert.match(swap.stderr, /New\.tsx:1 {2}color {2}#123456/);
  assert.doesNotMatch(swap.stderr, /move/);
  assert.match(swap.stderr, FIX_FIRST);

  // Old.tsx is gone, but a value or a category that differs is not a move.
  const otherValue = files(
    null,
    'export const t = { color: "#654321", padding: 16 };\n',
  );
  assert.match(otherValue.stderr, /\n1 of them match a stale entry/);
  assert.match(otherValue.stderr, FIX_FIRST);
  const otherCategory = files(
    null,
    'export const t = { color: "#123456", borderRadius: 16 };\n',
  );
  assert.match(otherCategory.stderr, /\n1 of them match a stale entry/);
  assert.match(otherCategory.stderr, FIX_FIRST);

  // A gone entry covers as many new findings as its count, not every copy.
  const copies = files(null, `${OLD}export const v = { color: "#123456" };\n`);
  assert.match(copies.stderr, /\n3 of them match a stale entry/);
  assert.match(copies.stderr, FIX_FIRST);
});

test("a stale entry next to a new finding says to fix the new one before rewriting", (t) => {
  const screen = "apps/app/src/screens/A.tsx";
  const root = fixtureRepo(
    t,
    { [screen]: 'export const t = { color: "#123456" };\n' },
    { app: 1 },
  );
  const baseline = path.join(root, "baseline.app.json");
  const args = ["--root", root, "--app", "app"];
  assert.equal(run([...args, "--write-baseline", baseline]).status, 0);
  writeFileSync(
    path.join(root, screen),
    'export const t = { color: "#654321" };\n',
  );
  const both = run([...args, "--check", baseline]);
  assert.equal(both.status, 1);
  assert.match(both.stderr, /no longer match anything/);
  assert.match(both.stderr, /fix the new finding\(s\) above first/);
});

test("the whole tree passes on each app's recorded baseline", () => {
  for (const app of ["admin", "app"]) {
    const result = run([
      "--app",
      app,
      "--check",
      path.join(REPO, `scripts/design-tokens/baseline.${app}.json`),
    ]);
    assert.equal(result.stderr, "", `${app}: ${result.stderr}`);
    assert.equal(result.status, 0);
  }
});

test("CI runs the check: the admin lint:ci, the app test suite and the delivery suite", () => {
  const json = (file) =>
    JSON.parse(readFileSync(path.join(REPO, file), "utf8"));
  const admin = json("apps/admin/package.json").scripts;
  assert.match(admin["lint:ci"], /npm run lint:design-tokens(?: |$)/);
  assert.match(admin.lint, /npm run lint:design-tokens(?: |$)/);
  // Both apps: the audit reads every file through the admin's design-set.mjs,
  // and a change to that file alone runs only the admin jobs (#5662 L4).
  assert.equal(
    admin["lint:design-tokens"],
    "node ../../scripts/design-tokens/audit.mjs --app admin --check ../../scripts/design-tokens/baseline.admin.json" +
      " && node ../../scripts/design-tokens/audit.mjs --app app --check ../../scripts/design-tokens/baseline.app.json",
  );

  const guard = readFileSync(
    path.join(REPO, "apps/app/src/__tests__/design-token-ratchet.test.ts"),
    "utf8",
  );
  assert.match(guard, /"--app",\s*"app",\s*"--check"/);
  assert.match(guard, /scripts\/design-tokens\/baseline\.app\.json/);
  // `--root` also picks that checkout's policy.json, so CI never passes it.
  assert.doesNotMatch(guard, /--root/);

  const root = json("package.json").scripts;
  // This suite scans whole trees in child processes. It runs after the other
  // delivery tests, not in the same parallel run, where it starved a test
  // with a 3 s budget on the 4-vCPU runner (#5662 H1).
  const [others, ...rest] = root["test:delivery-scripts"].split(" && ");
  assert.match(others, /^node --test scripts\//);
  assert.doesNotMatch(others, /design-tokens/);
  assert.deepEqual(rest, ["node --test scripts/design-tokens/audit.test.mjs"]);
  assert.equal(
    root["test:design-tokens"],
    "node --test scripts/design-tokens/audit.test.mjs",
  );
});
