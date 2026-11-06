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
const run = (args, script = SCRIPT) =>
  spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
const tempDir = (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "design-tokens-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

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
  const baseline = path.join(tempDir(t), "baseline.json");
  assert.equal(run(["--app", "admin", "--write-baseline", baseline]).status, 0);
  assert.equal(run(["--app", "admin", "--check", baseline]).status, 0);
  const written = JSON.parse(readFileSync(baseline, "utf8"));
  written.findings.push({
    file: "apps/admin/src/gone.tsx",
    category: "color",
    value: "#123456",
    count: 1,
  });
  writeFileSync(baseline, JSON.stringify(written));
  const stale = run(["--app", "admin", "--check", baseline]);
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /no longer match anything/);
});

test("bad input exits 2: an empty value, a baseline of the wrong shape, an unknown app", (t) => {
  const wrongShape = path.join(tempDir(t), "wrong-shape.json");
  writeFileSync(wrongShape, JSON.stringify({ findings: "none" }));
  assert.equal(run(["--check", ""]).status, 2);
  assert.equal(run(["--app", "admin", "--check", wrongShape]).status, 2);
  assert.equal(run(["--app", "web"]).status, 2);
});

test("the command still runs when started through a symlink", (t) => {
  const link = path.join(tempDir(t), "audit-link.mjs");
  symlinkSync(SCRIPT, link);
  const result = run(["--app", "web"], link);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--app must be one of admin, app/);
});

/** A throwaway repository holding the given files. */
const fixtureRepo = (t, files) => {
  const root = tempDir(t);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
};
const EMPTY_BASELINE = '{ "findings": [] }\n';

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
  const root = fixtureRepo(t, {
    [screen]: 'export const t = { color: "#123456" };\n',
  });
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
  const root = fixtureRepo(t, {
    "apps/app/src/screens/A.tsx":
      'export const t = { color: "#123456", padding: 12 };\nexport const u = { color: "#123456" };\n',
  });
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

test("rewriting a baseline that grows says so, so the growth is a decision", (t) => {
  const screen = "apps/app/src/screens/A.tsx";
  const root = fixtureRepo(t, {
    [screen]: 'export const t = { color: "#123456" };\n',
  });
  const baseline = path.join(root, "baseline.json");
  const rewrite = () =>
    run(["--root", root, "--app", "app", "--write-baseline", baseline]);
  writeFileSync(baseline, EMPTY_BASELINE);
  const grown = rewrite();
  assert.equal(grown.status, 0);
  assert.match(grown.stderr, /baseline grew from 0 to 1 finding/);

  writeFileSync(path.join(root, screen), "export {};\n");
  const shrunk = rewrite();
  assert.equal(shrunk.status, 0);
  assert.equal(shrunk.stderr, "");
  assert.match(shrunk.stdout, /from 1 to 0/);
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
  assert.equal(
    admin["lint:design-tokens"],
    "node ../../scripts/design-tokens/audit.mjs --app admin --check ../../scripts/design-tokens/baseline.admin.json",
  );

  const guard = readFileSync(
    path.join(REPO, "apps/app/src/__tests__/design-token-ratchet.test.ts"),
    "utf8",
  );
  assert.match(guard, /"--app",\s*"app",\s*"--check"/);
  assert.match(guard, /scripts\/design-tokens\/baseline\.app\.json/);

  const root = json("package.json").scripts;
  assert.match(
    root["test:delivery-scripts"],
    /(?:^| )scripts\/design-tokens\/audit\.test\.mjs(?: |$)/,
  );
  assert.equal(
    root["test:design-tokens"],
    "node --test scripts/design-tokens/audit.test.mjs",
  );
});
