#!/usr/bin/env node
/**
 * Counts design values written as literals instead of tokens in the customer
 * app (`apps/app`) and the admin (`apps/admin`): colours, font sizes, line
 * heights, spacing and corner radius (#3345). The CI ratchet planned in #3357
 * is meant to run this file unchanged, so the output is deterministic, the
 * report comes as JSON as well as Markdown, and only the baseline check
 * (`--check`) ever exits 1.
 *
 * WHERE. Files are found by walking each app's source folders, so a new file is
 * scanned without anyone listing it. Tests, test helpers and type declarations
 * are skipped. TypeScript and JavaScript are parsed with the TypeScript
 * compiler, so comments, regular expressions and JSX text never count and the
 * line of every finding is exact. In CSS, comments and `@theme` blocks (the
 * token definitions) are skipped, and `@apply` class lists are read.
 *
 * WHAT COUNTS.
 *   color       #rgb, #rgba, #rrggbb or #rrggbbaa, or rgb(), rgba(), hsl() or
 *               hsla() with literal numbers (Tailwind's `_` spacing included),
 *               anywhere in a string or in CSS. A three- or four-character
 *               value counts when it repeats one character (`#000`) or mixes
 *               digits and letters (`#0af`); `#2465` is an issue number and
 *               `#add` a word.
 *   fontSize    a number or length given to `fontSize`, `font-size:` in a
 *               string or CSS, and the Tailwind arbitrary class `text-[13px]`.
 *   lineHeight  the same for `lineHeight`, `line-height:` and `leading-[18px]`.
 *   spacing     the same for padding*, margin*, gap, rowGap and columnGap, and
 *               the Tailwind arbitrary classes p-[..], m-[..], gap-[..] and
 *               space-x-[..].
 *   radius      the same for border*Radius, `border-radius:` and rounded-[..].
 * Zero and percentages never count. A number reached through a conditional
 * (`a ? 12 : 14`) or a fallback (`size ?? 14`) counts once per number. A number
 * kept in a constant does not count, and neither do MUI shorthand keys (`p`,
 * `mt`), whose numbers are theme spacing steps.
 *
 * EVERY FINDING GETS ONE STATUS, the first that applies:
 *   tokenFile   the file is one of `tokenFiles` in policy.json (exact paths)
 *   suppressed  a `design-ok:` comment sits on the line or within the five
 *               lines above: the rule and window of the admin gate
 *               `apps/admin/scripts/check-design-set.mjs`
 *   allowed     a rule in policy.json `allow` matches it; every rule names
 *               both the files and the values it is for
 *   designSet   admin source only: the design-set gate already fails a new
 *               one. Read with the gate's own masking and chunk extraction
 *               and judged by its own `designSetViolations`
 *   uncovered   no check stops a new one
 *
 * Usage:
 *   node scripts/design-tokens/audit.mjs [--app app|admin] [--commit <sha>] [--json <file>|-]
 *   node scripts/design-tokens/audit.mjs [--app app|admin] --write-baseline <file>
 *   node scripts/design-tokens/audit.mjs [--app app|admin] --check <file>
 * The report prints Markdown; `--json -` prints only the JSON report. A
 * baseline holds the `uncovered` findings of the apps scanned, so keep one
 * baseline file per `--app`.
 *
 * Exit codes: 0 report printed or check clean; 1 `--check` found new or stale
 * entries; 2 bad arguments, policy or baseline.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import {
  bareClass,
  designSetViolations,
} from "../../apps/admin/scripts/design-set.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const POLICY_PATH = path.join(__dirname, "policy.json");

const APPS = {
  admin: { root: "apps/admin", scan: ["src"] },
  app: { root: "apps/app", scan: ["src", "app"] },
};
const CATEGORIES = ["color", "fontSize", "lineHeight", "spacing", "radius"];
const STATUSES = [
  "tokenFile",
  "suppressed",
  "allowed",
  "designSet",
  "uncovered",
];

const EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css"]);
const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  "coverage",
  "dist",
  "__tests__",
  "__mocks__",
  "test-support",
]);
const SKIP_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$|\.d\.ts$/;
const SUPPRESS_MARK = "design-ok:";
const SUPPRESS_LOOKBEHIND = 6; // the line itself plus five above
/** The files and folder the design-set gate scans; see check-design-set.mjs. */
const DESIGN_SET_SCOPE = /^apps\/admin\/src\/.*\.tsx?$/;

const HEX =
  /(?<![A-Za-z0-9&#])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![A-Za-z0-9.-])/g;
/** `#2465` is an issue number and `#add` a word; `#000`, `#fff`, `#0af` count. */
const NOT_A_COLOR = /^#(?!(.)\1+$)(?:\d{3,4}|[a-f]{3,4})$/i;
const COLOR_FN =
  /(?<![A-Za-z0-9-])(?:rgba?|hsla?)\(\s*-?[\d.]+(?:%|deg)?[\s,_][^()]*\)/gi;
const NONZERO_LENGTH =
  /(?<![\w.#-])-?(?:\d*\.\d+|\d+\.?)(?:px|rem|em|pt)?(?![\w.%(])/g;
const CSS_APPLY = /@apply\s+([^;{}]+)/g;
const CSS_DECLARATION =
  /(?<![\w-])(font-size|line-height|(?:padding|margin)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?|gap|row-gap|column-gap|border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius)\s*:\s*([^;{}"'`\n]+)/gi;
const TAILWIND_LENGTH = [
  { category: "fontSize", pattern: /^text-\[(?:length:)?([^\]]+)\]$/ },
  { category: "lineHeight", pattern: /^leading-\[([^\]]+)\]$/ },
  {
    category: "spacing",
    pattern:
      /^-?(?:p[xytrblse]?|m[xytrblse]?|gap(?:-[xy])?|space-[xy])-\[([^\]]+)\]$/,
  },
  {
    category: "radius",
    pattern: /^rounded(?:-(?:[trblse]|tl|tr|br|bl|ss|se|es|ee))?-\[([^\]]+)\]$/,
  },
];
const LENGTH_ONLY = /^-?(?:\d*\.\d+|\d+\.?)(?:px|rem|em|pt)?$/;
const SPACING_PROP =
  /^(?:(?:padding|margin)(?:Top|Bottom|Left|Right|Horizontal|Vertical|Start|End|Inline|Block|InlineStart|InlineEnd|BlockStart|BlockEnd)?|gap|rowGap|columnGap)$/;
const RADIUS_PROP =
  /^border(?:(?:Top|Bottom)(?:Left|Right|Start|End)|(?:Start|End)(?:Start|End))?Radius$/;

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function byText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function categoryOfProperty(name) {
  const camel = name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  if (camel === "fontSize") return "fontSize";
  if (camel === "lineHeight") return "lineHeight";
  if (SPACING_PROP.test(camel)) return "spacing";
  if (RADIUS_PROP.test(camel)) return "radius";
  return null;
}

function categoryOfCssProperty(name) {
  const lower = name.toLowerCase();
  if (lower === "font-size") return "fontSize";
  if (lower === "line-height") return "lineHeight";
  if (lower.endsWith("radius")) return "radius";
  return "spacing";
}

function hasNonZeroLength(text) {
  for (const match of text.matchAll(NONZERO_LENGTH)) {
    if (Number.parseFloat(match[0]) !== 0) return true;
  }
  return false;
}

/** `13px` and `13` are the same value; a unit other than px is kept. */
function normaliseLength(text) {
  return String(text)
    .trim()
    .replace(/(\d)px\b/gi, "$1")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/** `#00cc99` reads as `#00CC99`; `rgba(0, 0, 0, 0.4)` as `rgba(0,0,0,0.4)`. */
function normaliseColor(text) {
  return text.startsWith("#")
    ? text.toUpperCase()
    : text
        .toLowerCase()
        .replace(/_/g, " ")
        .replace(/\s*([(),/])\s*/g, "$1")
        .replace(/\s+/g, " ");
}

/** Policy values are written by people; they compare as findings do. */
function normaliseValue(value) {
  const text = String(value).trim();
  return /^(?:#|(?:rgb|hsl)a?\()/i.test(text)
    ? normaliseColor(text)
    : normaliseLength(text);
}

/** The whitespace- or quote-delimited word around `index`. */
function wordAround(text, index) {
  const stop = /[\s"'`]/;
  let start = index;
  while (start > 0 && !stop.test(text[start - 1])) start -= 1;
  let end = index;
  while (end < text.length && !stop.test(text[end])) end += 1;
  return text.slice(start, end);
}

/**
 * Policy paths are exact files, because a folder pattern once made every style
 * helper in `src/theme/` a token file. An allow rule names both the files and
 * the values it is for, so it can neither wave a whole file through nor allow a
 * value everywhere.
 */
function compilePolicy(policy) {
  const exactFiles = (list, what) => {
    if (
      !Array.isArray(list) ||
      list.some((p) => typeof p !== "string" || /[*?]/.test(p))
    ) {
      throw new Error(`${what} must list exact file paths`);
    }
    return new Set(list);
  };
  const tokenFiles = exactFiles(policy.tokenFiles ?? [], "tokenFiles");
  const allow = (policy.allow ?? []).map((rule) => {
    if (!rule.id || !rule.paths?.length || !rule.values?.length) {
      throw new Error(
        `allow rule ${JSON.stringify(rule.id ?? null)} needs an id, paths and values`,
      );
    }
    return {
      id: rule.id,
      categories: rule.categories ? new Set(rule.categories) : null,
      paths: exactFiles(rule.paths, `allow rule ${JSON.stringify(rule.id)}`),
      values: new Set(rule.values.map(normaliseValue)),
    };
  });
  return { tokenFiles, allow };
}

/** Raw findings in one source string: `{ category, value, index, word }`. */
function rawFindings(source, file) {
  const found = [];
  const addColors = (text, offset) => {
    for (const pattern of [HEX, COLOR_FN]) {
      for (const match of text.matchAll(pattern)) {
        if (NOT_A_COLOR.test(match[0])) continue;
        found.push({
          category: "color",
          value: normaliseColor(match[0]),
          index: offset + match.index,
          word: wordAround(text, match.index),
        });
      }
    }
  };
  const addCssDeclarations = (text, offset) => {
    for (const match of text.matchAll(CSS_DECLARATION)) {
      if (!hasNonZeroLength(match[2])) continue;
      found.push({
        category: categoryOfCssProperty(match[1]),
        value: normaliseLength(match[2]),
        index: offset + match.index,
        word: null,
      });
    }
  };
  const addTailwind = (text, offset) => {
    for (const match of text.matchAll(/[^\s"'`]+/g)) {
      const { base } = bareClass(match[0]);
      for (const { category, pattern } of TAILWIND_LENGTH) {
        const inner = pattern.exec(base)?.[1];
        if (inner === undefined || !LENGTH_ONLY.test(inner)) continue;
        if (!hasNonZeroLength(inner)) continue;
        // `-mt-[3px]` is a margin of -3, the sign sits on the class.
        const sign = base.startsWith("-") ? "-" : "";
        found.push({
          category,
          value: `${sign}${normaliseLength(inner)}`,
          index: offset + match.index,
          word: match[0],
        });
      }
    }
  };

  if (path.extname(file) === ".css") {
    // Comments and `@theme` blocks (the token definitions) are blanked, with
    // every newline kept so line numbers stay exact.
    const blank = (text) => text.replace(/[^\n]/g, " ");
    let text = source.replace(/\/\*[\s\S]*?\*\//g, blank);
    for (
      let at = text.search(/@theme\b/);
      at !== -1;
      at = text.search(/@theme\b/)
    ) {
      let end = text.indexOf("{", at);
      for (let depth = 0; end !== -1 && end < text.length; end += 1) {
        if (text[end] === "{") depth += 1;
        else if (text[end] === "}" && (depth -= 1) === 0) break;
      }
      if (end === -1) end = text.length;
      text =
        text.slice(0, at) +
        blank(text.slice(at, end + 1)) +
        text.slice(end + 1);
    }
    addColors(text, 0);
    addCssDeclarations(text, 0);
    for (const match of text.matchAll(CSS_APPLY)) {
      addTailwind(match[1], match.index + match[0].indexOf(match[1]));
    }
    return found;
  }

  const ext = path.extname(file);
  const kind =
    ext === ".tsx"
      ? ts.ScriptKind.TSX
      : ext === ".ts"
        ? ts.ScriptKind.TS
        : ts.ScriptKind.JSX;
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );

  const literalValues = (expr) => {
    if (!expr) return [];
    if (
      ts.isParenthesizedExpression(expr) ||
      ts.isAsExpression(expr) ||
      ts.isSatisfiesExpression(expr) ||
      ts.isNonNullExpression(expr) ||
      ts.isTypeAssertionExpression(expr)
    ) {
      return literalValues(expr.expression);
    }
    if (ts.isConditionalExpression(expr)) {
      return [
        ...literalValues(expr.whenTrue),
        ...literalValues(expr.whenFalse),
      ];
    }
    if (
      ts.isBinaryExpression(expr) &&
      (expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        expr.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    ) {
      return [...literalValues(expr.left), ...literalValues(expr.right)];
    }
    if (ts.isNumericLiteral(expr)) {
      return [{ node: expr, value: Number(expr.text.replace(/_/g, "")) }];
    }
    if (
      ts.isPrefixUnaryExpression(expr) &&
      expr.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(expr.operand)
    ) {
      return [
        { node: expr, value: -Number(expr.operand.text.replace(/_/g, "")) },
      ];
    }
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
      return [{ node: expr, value: expr.text }];
    }
    return [];
  };

  const addProperty = (name, initializer) => {
    const category = name === null ? null : categoryOfProperty(name);
    if (!category) return;
    for (const { node, value } of literalValues(initializer)) {
      const counts =
        typeof value === "number"
          ? Number.isFinite(value) && value !== 0
          : hasNonZeroLength(value);
      if (!counts) continue;
      found.push({
        category,
        value: normaliseLength(value),
        index: node.getStart(sf),
        word: null,
      });
    }
  };

  const visit = (node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      const start = node.getStart(sf);
      const text = source.slice(start, node.end);
      addColors(text, start);
      addCssDeclarations(text, start);
      addTailwind(text, start);
    } else if (ts.isPropertyAssignment(node)) {
      const { name } = node;
      addProperty(
        ts.isIdentifier(name) || ts.isStringLiteralLike(name)
          ? name.text
          : null,
        node.initializer,
      );
    } else if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name)) {
      const init = node.initializer;
      addProperty(
        node.name.text,
        init && ts.isJsxExpression(init) ? init.expression : init,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

function lineOf(index, lineStarts) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= index) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function lineStartsOf(source) {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

/** A `design-ok:` comment on the line or within the five lines above. */
function suppressedAt(lines, line) {
  return lines
    .slice(Math.max(0, line - SUPPRESS_LOOKBEHIND), line)
    .some((text) => text.includes(SUPPRESS_MARK));
}

/*
 * maskComments and extractChunks are copied from
 * apps/admin/scripts/check-design-set.mjs, which exports nothing. They decide
 * what that gate can see, so "already blocked by the design-set check" must use
 * them rather than the parser: the gate masks everything after `https://` on a
 * line as a comment. A test keeps both copies equal to the gate's source.
 */
function maskComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) =>
    match.replace(/[^\n]/g, " "),
  );
}

function extractChunks(text) {
  const chunks = [];
  const quoted = /(["'])((?:\\.|(?!\1)[^\\\n])*)\1/g;
  for (let m; (m = quoted.exec(text));) {
    chunks.push({ value: m[2], index: m.index });
  }
  const template = /`((?:\\.|[^`\\])*)`/g;
  for (let m; (m = template.exec(text));) {
    const body = m[1];
    const start = m.index + 1;
    let cursor = 0;
    for (const part of body.split(/\$\{[^}]*\}/g)) {
      const at = body.indexOf(part, cursor);
      const offset = at === -1 ? cursor : at;
      chunks.push({ value: part, index: start + offset });
      cursor = offset + part.length;
    }
  }
  return chunks;
}

/** The chunks the design-set gate reports in one file, with their offsets. */
function gateFindings(source, file, lines, starts) {
  const flagged = [];
  for (const chunk of extractChunks(maskComments(source))) {
    const tokens = designSetViolations(chunk.value, { file }).map(
      (v) => v.token,
    );
    if (tokens.length === 0) continue;
    if (suppressedAt(lines, lineOf(chunk.index, starts))) continue;
    // A quoted chunk's index is its opening quote, so the span runs one past.
    const end = chunk.index + chunk.value.length + 1;
    flagged.push({ start: chunk.index, end, tokens: new Set(tokens) });
  }
  return flagged;
}

/**
 * Every finding in one file, each with its status. `file` is the path from
 * the repository root with forward slashes; it decides the parser, the
 * design-set scope, token files and allow rules.
 */
export function scanSource(source, file, policy = {}) {
  const compiled = compilePolicy(policy);
  const lines = source.split("\n");
  const isTokenFile = compiled.tokenFiles.has(file);
  const starts = lineStartsOf(source);
  const gate = DESIGN_SET_SCOPE.test(file)
    ? gateFindings(source, file, lines, starts)
    : [];
  const blockedByGate = (index, word) => {
    const { token } = bareClass(word);
    return gate.some(
      (c) => c.start <= index && index <= c.end && c.tokens.has(token),
    );
  };

  const statusOf = (category, value, index, line, word) => {
    if (isTokenFile) return { status: "tokenFile", rule: null };
    if (suppressedAt(lines, line)) return { status: "suppressed", rule: null };
    const hit = compiled.allow.find(
      (r) =>
        (!r.categories || r.categories.has(category)) &&
        r.paths.has(file) &&
        r.values.has(value),
    );
    if (hit) return { status: "allowed", rule: hit.id };
    if (word !== null && blockedByGate(index, word)) {
      return { status: "designSet", rule: null };
    }
    return { status: "uncovered", rule: null };
  };

  const findings = rawFindings(source, file).map(
    ({ category, value, index, word }) => {
      const line = lineOf(index, starts);
      return {
        file,
        line,
        category,
        value,
        ...statusOf(category, value, index, line, word),
      };
    },
  );

  return findings.sort(
    (a, b) =>
      a.line - b.line ||
      byText(a.category, b.category) ||
      byText(a.value, b.value),
  );
}

function fingerprint(f) {
  return `${f.file}\u0000${f.category}\u0000${f.value}`;
}

/**
 * The ratchet. Only `uncovered` findings are pinned: the design-set gate
 * already pins its own, and the other statuses are not drift. `roots` limits
 * the stale check to the apps that were scanned, so an admin-only run does
 * not report the customer app's baseline entries as fixed.
 */
export function compareToBaseline(findings, baseline, roots) {
  const known = new Map();
  for (const entry of baseline.findings ?? []) {
    const key = fingerprint(entry);
    known.set(key, (known.get(key) ?? 0) + (entry.count ?? 1));
  }
  const seen = new Map();
  const added = [];
  for (const f of findings) {
    if (f.status !== "uncovered") continue;
    const key = fingerprint(f);
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    if (count > (known.get(key) ?? 0)) added.push(f);
  }
  const stale = [];
  for (const entry of baseline.findings ?? []) {
    if (!roots.some((root) => entry.file.startsWith(`${root}/`))) continue;
    const key = fingerprint(entry);
    const remaining = (known.get(key) ?? 0) - (seen.get(key) ?? 0);
    if (remaining > 0 && !stale.some((s) => fingerprint(s) === key)) {
      stale.push({ ...entry, remaining });
    }
  }
  return { added, stale };
}

function walk(dir, files = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return files;
  }
  entries.sort((a, b) => byText(a.name, b.name));
  for (const ent of entries) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, files);
    else if (
      ent.isFile() &&
      EXTS.has(path.extname(ent.name)) &&
      !SKIP_FILE.test(ent.name)
    ) {
      files.push(full);
    }
  }
  return files;
}

/** `src/components/v2/X.tsx` reports under `src/components`. */
function folderOf(relToApp) {
  const parts = relToApp.split("/");
  return parts.length >= 3
    ? `${parts[0]}/${parts[1]}`
    : parts.slice(0, -1).join("/") || ".";
}

function emptyCounts() {
  return Object.fromEntries(STATUSES.map((s) => [s, 0]));
}

function buildReport(apps, results, commit, policy) {
  const report = {
    schema: "gogocash.design-token-audit/1",
    commit,
    policyVersion: policy.version ?? null,
    categories: CATEGORIES,
    statuses: STATUSES,
    apps: {},
    allowRules: Object.fromEntries((policy.allow ?? []).map((r) => [r.id, 0])),
    files: {},
  };
  for (const name of apps) {
    const { root } = APPS[name];
    const app = {
      filesScanned: 0,
      totals: Object.fromEntries(CATEGORIES.map((c) => [c, emptyCounts()])),
      driftFiles: Object.fromEntries(CATEGORIES.map((c) => [c, 0])),
      folders: {},
      values: {},
    };
    const values = Object.fromEntries(CATEGORIES.map((c) => [c, new Map()]));
    for (const { file, findings } of results) {
      if (!file.startsWith(`${root}/`)) continue;
      app.filesScanned += 1;
      const folder = folderOf(file.slice(root.length + 1));
      const drifted = new Set();
      for (const f of findings) {
        app.totals[f.category][f.status] += 1;
        if (f.rule) report.allowRules[f.rule] += 1;
        const perFile = (report.files[file] ??= {});
        const perCat = (perFile[f.category] ??= {});
        perCat[f.status] = (perCat[f.status] ?? 0) + 1;
        if (f.status === "designSet" || f.status === "uncovered") {
          drifted.add(f.category);
          const byFolder = (app.folders[folder] ??= Object.fromEntries(
            CATEGORIES.map((c) => [c, 0]),
          ));
          byFolder[f.category] += 1;
          values[f.category].set(
            f.value,
            (values[f.category].get(f.value) ?? 0) + 1,
          );
        }
      }
      for (const c of drifted) app.driftFiles[c] += 1;
    }
    app.folders = Object.fromEntries(
      Object.entries(app.folders).sort(([a], [b]) => byText(a, b)),
    );
    for (const c of CATEGORIES) {
      app.values[c] = [...values[c]].sort(
        ([va, na], [vb, nb]) => nb - na || byText(va, vb),
      );
    }
    report.apps[name] = app;
  }
  report.files = Object.fromEntries(
    Object.entries(report.files).sort(([a], [b]) => byText(a, b)),
  );
  return report;
}

const LABEL = {
  color: "Colour",
  fontSize: "Font size",
  lineHeight: "Line height",
  spacing: "Spacing",
  radius: "Radius",
};

function markdown(report) {
  const out = [];
  const drift = (t) => t.designSet + t.uncovered;
  out.push("# Design token drift audit", "");
  out.push(
    `Commit: ${report.commit ? `\`${report.commit}\`` : "not given (pass --commit)"}. ` +
      `Policy version: ${report.policyVersion ?? "none"}.`,
    "",
  );
  out.push("## Totals outside token files", "");
  out.push(
    "| App | Category | Found | design-ok | Allowed | Design-set check | Not covered | Drift | Files with drift |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const [name, app] of Object.entries(report.apps)) {
    for (const c of CATEGORIES) {
      const t = app.totals[c];
      const found = t.suppressed + t.allowed + t.designSet + t.uncovered;
      out.push(
        `| ${name} | ${LABEL[c]} | ${found} | ${t.suppressed} | ${t.allowed} | ` +
          `${t.designSet} | ${t.uncovered} | ${drift(t)} | ${app.driftFiles[c]} |`,
      );
    }
  }
  out.push("");
  for (const [name, app] of Object.entries(report.apps)) {
    const inTokens = CATEGORIES.reduce(
      (s, c) => s + app.totals[c].tokenFile,
      0,
    );
    out.push(
      `- ${name}: ${app.filesScanned} files scanned; ${inTokens} more values sit in token files and are not counted.`,
    );
  }
  out.push("", "## Drift by folder", "");
  out.push(
    "Drift is design-set check plus not covered.",
    "",
    "| App | Folder | Colour | Font size | Line height | Spacing | Radius | Total |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const [name, app] of Object.entries(report.apps)) {
    const rows = Object.entries(app.folders)
      .map(([folder, counts]) => ({
        folder,
        counts,
        total: CATEGORIES.reduce((s, c) => s + counts[c], 0),
      }))
      .sort((a, b) => b.total - a.total || byText(a.folder, b.folder));
    for (const { folder, counts, total } of rows) {
      out.push(
        `| ${name} | \`${folder}\` | ${CATEGORIES.map((c) => counts[c]).join(" | ")} | ${total} |`,
      );
    }
  }
  out.push(
    "",
    "## Most common drift values",
    "",
    "The 15 most common per category; the JSON report lists all.",
    "",
  );
  out.push("| App | Category | Values (count) |", "| --- | --- | --- |");
  for (const [name, app] of Object.entries(report.apps)) {
    for (const c of CATEGORIES) {
      const list = app.values[c]
        .slice(0, 15)
        .map(([v, n]) => `\`${v}\` ${n}`)
        .join(", ");
      out.push(`| ${name} | ${LABEL[c]} | ${list || "none"} |`);
    }
  }
  const rules = Object.entries(report.allowRules);
  if (rules.length > 0) {
    out.push(
      "",
      "## Allow-list hits",
      "",
      "| Rule | Findings |",
      "| --- | ---: |",
    );
    for (const [id, n] of rules) out.push(`| \`${id}\` | ${n} |`);
  }
  return `${out.join("\n")}\n`;
}

/** `{ findings: [{ file, category, value, count }] }`, as --write-baseline writes. */
function isBaseline(json) {
  return (
    Array.isArray(json?.findings) &&
    json.findings.every(
      (e) =>
        typeof e?.file === "string" &&
        CATEGORIES.includes(e.category) &&
        typeof e.value === "string" &&
        (e.count === undefined || (Number.isInteger(e.count) && e.count > 0)),
    )
  );
}

function usage(message) {
  console.error(`audit: ${message}`);
  console.error(
    "usage: node scripts/design-tokens/audit.mjs [--app app|admin] [--commit <sha>] " +
      "[--json <file>|-] [--write-baseline <file>] [--check <file>]",
  );
  return 2;
}

function main(argv) {
  const opts = {};
  const flags = new Set([
    "--app",
    "--commit",
    "--json",
    "--write-baseline",
    "--check",
  ]);
  for (let i = 0; i < argv.length; i += 2) {
    const value = argv[i + 1];
    if (!flags.has(argv[i]) || typeof value !== "string" || value === "") {
      return usage(`unknown or incomplete argument ${JSON.stringify(argv[i])}`);
    }
    opts[argv[i].slice(2)] = value;
  }
  if (opts.app !== undefined && !(opts.app in APPS)) {
    return usage(`--app must be one of ${Object.keys(APPS).join(", ")}`);
  }
  if (opts.check && opts["write-baseline"]) {
    return usage("--check and --write-baseline cannot be combined");
  }

  let policy;
  try {
    policy = JSON.parse(fs.readFileSync(POLICY_PATH, "utf8"));
    compilePolicy(policy);
  } catch (err) {
    console.error(
      `audit: cannot use ${toPosix(path.relative(REPO_ROOT, POLICY_PATH))}: ${err.message}`,
    );
    return 2;
  }

  let baseline = null;
  if (opts.check) {
    try {
      baseline = JSON.parse(fs.readFileSync(opts.check, "utf8"));
    } catch (err) {
      console.error(
        `audit: cannot read baseline ${opts.check}: ${err.message}`,
      );
      return 2;
    }
    if (!isBaseline(baseline)) {
      console.error(
        `audit: ${opts.check} is not a baseline; write one with --write-baseline`,
      );
      return 2;
    }
  }

  const apps = opts.app ? [opts.app] : Object.keys(APPS);
  const roots = apps.map((name) => APPS[name].root);
  const results = [];
  for (const name of apps) {
    const { root, scan } = APPS[name];
    for (const dir of scan) {
      for (const abs of walk(path.join(REPO_ROOT, root, dir))) {
        const file = toPosix(path.relative(REPO_ROOT, abs));
        results.push({
          file,
          findings: scanSource(fs.readFileSync(abs, "utf8"), file, policy),
        });
      }
    }
  }
  const all = results.flatMap((r) => r.findings);

  if (opts["write-baseline"]) {
    const tally = new Map();
    for (const f of all) {
      if (f.status !== "uncovered") continue;
      const key = fingerprint(f);
      const entry = tally.get(key);
      if (entry) entry.count += 1;
      else
        tally.set(key, {
          file: f.file,
          category: f.category,
          value: f.value,
          count: 1,
        });
    }
    const findings = [...tally.values()].sort(
      (a, b) =>
        byText(a.file, b.file) ||
        byText(a.category, b.category) ||
        byText(a.value, b.value),
    );
    fs.writeFileSync(
      opts["write-baseline"],
      `${JSON.stringify({ findings }, null, 2)}\n`,
    );
    const total = findings.reduce((s, e) => s + e.count, 0);
    console.log(
      `audit: baseline written with ${total} uncovered finding(s) across ${findings.length} fingerprint(s).`,
    );
    return 0;
  }

  if (baseline) {
    const { added, stale } = compareToBaseline(all, baseline, roots);
    if (added.length > 0) {
      console.error(
        "\nHard-coded design values that no check covered before:\n",
      );
      for (const f of added) {
        console.error(`  ${f.file}:${f.line}  ${f.category}  ${f.value}`);
      }
      console.error(
        `\n${added.length} new finding(s). Use a token, add a \`design-ok:\` comment ` +
          "saying why the literal is right, or propose an allow rule in policy.json.\n",
      );
    }
    if (stale.length > 0) {
      console.error("\nBaseline entries that no longer match anything:\n");
      for (const s of stale) {
        console.error(
          `  ${s.file}  ${s.category}  ${s.value}  x${s.remaining}`,
        );
      }
      console.error(
        `\n${stale.length} stale baseline entr(y/ies). Rewrite the baseline with ` +
          "--write-baseline and commit the smaller file.\n",
      );
    }
    if (added.length > 0 || stale.length > 0) return 1;
    const carried = (baseline.findings ?? [])
      .filter((e) => roots.some((root) => e.file.startsWith(`${root}/`)))
      .reduce((s, e) => s + (e.count ?? 1), 0);
    console.log(
      `audit: ${results.length} file(s) checked, no new drift; ${carried} known finding(s) still to migrate.`,
    );
    return 0;
  }

  const report = buildReport(apps, results, opts.commit ?? null, policy);
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (opts.json === "-") {
    process.stdout.write(json);
    return 0;
  }
  if (opts.json) fs.writeFileSync(opts.json, json);
  process.stdout.write(markdown(report));
  return 0;
}

/** Real paths, so a run through a symlink (`node /tmp/link.mjs`) still runs. */
function isMain() {
  try {
    return (
      fs.realpathSync(process.argv[1]) ===
      fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (isMain()) {
  process.exitCode = main(process.argv.slice(2));
}
