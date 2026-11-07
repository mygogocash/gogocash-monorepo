#!/usr/bin/env node
/**
 * Counts design values written as literals instead of tokens in the customer
 * app (`apps/app`) and the admin (`apps/admin`): colours, font sizes, line
 * heights, spacing and corner radius (#3345). It is also the CI ratchet (#3357):
 * the admin `lint:ci` and the customer app's test suite run `--check` against
 * one baseline per app (`baseline.admin.json`, `baseline.app.json`), so a new
 * literal fails and a fixed one must leave the baseline. The output is
 * deterministic, the report comes as JSON as well as Markdown, and only the
 * baseline check (`--check`) ever exits 1.
 *
 * WHERE. Files are found by walking each app's source folders, so a new file is
 * scanned without anyone listing it. Tests, test helpers and type declarations
 * are skipped. TypeScript and JavaScript are parsed with the TypeScript
 * compiler, so comments, regular expressions and JSX text never count and the
 * line of every finding is exact. In CSS, comments, `@theme` blocks and the
 * custom properties a `:root` or `.dark` rule sets (the token definitions) are
 * skipped, and `@apply` class lists are read.
 *
 * WHAT COUNTS.
 *   color       #rgb, #rgba, #rrggbb or #rrggbbaa, or rgb(), rgba(), hsl() or
 *               hsla() with literal numbers (Tailwind's `_` spacing included),
 *               anywhere in a string or in CSS. A three- or four-character
 *               value counts anywhere when it repeats one character (`#000`)
 *               or mixes digits and letters (`#0af`). One made only of digits
 *               or only of letters counts only in a style value: a Tailwind
 *               arbitrary value (`bg-[#abc]`, not the link `[#2465](…)`), a
 *               CSS colour declaration in CSS or in a string with a `;` or a
 *               `{` (`color: #eef;`, not the selector `#add {` or the prose
 *               "a color: see #123"), or a colour's value that reads as a
 *               style value, not prose (see isColourValue: `fill="#cab"`,
 *               `colors={["#abc"]}`, `const accent = "#abc"`,
 *               `pickThemed(colors, "#eef", …)`, `tintFor = () => "#fed"`,
 *               `palette = { primary: "#abc" }`, a template given to
 *               `border`); elsewhere `#2465` is an issue number and `#add` a
 *               word or a link.
 *   fontSize    a number or length given to `fontSize`, `font-size:` in a
 *               string or CSS, and the Tailwind arbitrary class `text-[13px]`.
 *   lineHeight  the same for `lineHeight`, `line-height:` and `leading-[18px]`.
 *   spacing     the same for padding*, margin*, gap, rowGap and columnGap, and
 *               the Tailwind arbitrary classes p-[..], m-[..], gap-[..] and
 *               space-x-[..].
 *   radius      the same for border*Radius, `border-radius:` and rounded-[..].
 * Zero and percentages never count. A number reached through a conditional
 * (`a ? 12 : 14`), a fallback (`size ?? 14`) or `&&` (`compact && 8`) counts
 * once per number. A number
 * kept in a constant does not count, and neither do MUI shorthand keys (`p`,
 * `mt`), whose numbers are theme spacing steps.
 *
 * EVERY FINDING GETS ONE STATUS, the first that applies:
 *   tokenFile   the file is one of `tokenFiles` in policy.json (exact paths)
 *   suppressed  a `design-ok:` comment sits on the line or within the five
 *               lines above: the admin gate's own `isSuppressed`, imported
 *               from `apps/admin/scripts/design-set.mjs`
 *   allowed     a rule in policy.json `allow` matches it; every rule names
 *               both the files and the values it is for, and a rule with
 *               `"classNames": false` leaves out values in Tailwind classes
 *   designSet   admin source only: the design-set gate already fails a new
 *               one. Read through the gate's own `designSetChunks` (comment
 *               masking, chunk extraction, judging, `design-ok:`)
 *   uncovered   no check stops a new one
 *
 * Usage:
 *   node scripts/design-tokens/audit.mjs [--app app|admin] [--commit <sha>] [--json <file>|-]
 *   node scripts/design-tokens/audit.mjs [--app app|admin] --write-baseline <file>
 *   node scripts/design-tokens/audit.mjs [--app app|admin] --check <file>
 * The report prints Markdown; `--json -` prints only the JSON report. A
 * baseline holds the `uncovered` findings of the apps scanned, one per line,
 * so keep one baseline file per `--app`. `ceilings` in policy.json caps each
 * app's baseline total, and a fix leaves it alone, so two fixes never edit the
 * same line; a separate ratchet change lowers it (both commands print the
 * number). `--check` fails over a ceiling. `--write-baseline` refuses to go
 * over a ceiling, or over the previous baseline's total for an app (the file,
 * or the copy committed at HEAD when the file is gone or holds conflict
 * markers), and prints the ceiling line that agrees to it:
 * `{ "max": N, "raisedFor": "<stamp of that exact baseline>" }`. Growth is a
 * policy change a reviewer sees, and two growths write different lines, so
 * the second merge conflicts instead of leaving main over its ceiling. A count
 * that changes, or a new entry, carries its file's hash, so two fixes of one
 * entry conflict in git instead of merging into a count that is too high. A
 * new finding is called a move only when a stale entry of its category and
 * value comes from a file that no longer exists. `--root <dir>` scans another
 * checkout with that checkout's own policy.json (the tests use fixtures).
 *
 * Exit codes: 0 report printed, check clean or baseline written; 1 `--check`
 * found new or stale entries or a baseline over its ceiling, or
 * `--write-baseline` would go over a ceiling or grow a baseline without the
 * stamped ceiling line; 2 bad
 * arguments, policy or baseline, or no ceiling for a scanned app.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import {
  bareClass,
  designSetChunks,
  isSuppressed,
} from "../../apps/admin/scripts/design-set.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
/** The policy's place in a checkout; `--root` reads that checkout's own. */
const POLICY_REL = path
  .relative(REPO_ROOT, path.join(__dirname, "policy.json"))
  .split(path.sep)
  .join("/");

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
/** The files and folder the design-set gate scans; see check-design-set.mjs. */
const DESIGN_SET_SCOPE = /^apps\/admin\/src\/.*\.tsx?$/;

const HEX =
  /(?<![A-Za-z0-9&#])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![A-Za-z0-9.-])/g;
/**
 * `#2465` is an issue number and `#add` a word, so a short value made only of
 * digits or only of letters counts only in a style value (see inStyleValue);
 * `#000`, `#fff` and `#0af` count anywhere.
 */
const AMBIGUOUS_HEX = /^#(?!(.)\1+$)(?:\d{3,4}|[a-f]{3,4})$/i;
/** A CSS property that takes a colour, followed by its value so far. */
const CSS_COLOUR_VALUE =
  /(?<![\w-])(?:[a-z-]*color|background|border(?:-[a-z]+)*|outline|fill|stroke|(?:box|text)-shadow|column-rule|text-decoration)\s*:[^;{}]*$/i;
/** The words that make a name a colour's, matched on whole words (see wordsOf). */
const COLOUR_WORDS =
  "colou?rs?|accents?|tints?|tones?|fill|stroke|background|gradients?|outline|shadow|palettes?|border(?: (?:top|right|bottom|left|block|inline))?(?: (?:start|end))?";
/** What may follow a colour word in the name of a set of colours: `statusColorMap`, `COLORS_BY_STATUS`. */
const COLOUR_SET_TAIL =
  "(?: (?:maps?|lookups?|tables?|scales?|sets?|lists?|records?)| (?:by|for|of) [a-z0-9]+(?: [a-z0-9]+)*)?";
/**
 * A property, attribute, variable, parameter, class field or helper whose
 * value is a colour ends in a colour word, or in a colour word and the name of
 * a set of them: `color`, `stopColor`, `stop-color`, `BRAND_COLOR`, `BGColor`,
 * `cardBorder`, `iconFill`, `palette`, `TONE`, `statusColorMap`,
 * `COLORS_BY_STATUS`. Never `autofill`, `strokeWidth`, `colorScheme`, `href`
 * or `title`.
 */
const COLOUR_NAME = new RegExp(
  `(?:^| )(?:${COLOUR_WORDS})${COLOUR_SET_TAIL}$`,
);
/** A function whose result is a colour has a colour word anywhere: `tintFor`, `colorForStatus`. */
const COLOUR_FUNCTION = new RegExp(`(?:^| )(?:${COLOUR_WORDS})(?: |$)`);
/** Helpers that take colours but carry no colour word in their name. */
const COLOUR_HELPERS = new Set([
  "pickThemed",
  "withAlpha",
  "alpha",
  "hexToRgba",
  "toRgba",
  "toSvgStop",
]);
/** What may sit beside the colours in a style value: `1px solid #abc`. */
const CSS_VALUE_WORD =
  /^(?:px|rem|em|pt|deg|solid|dashed|dotted|double|groove|ridge|inset|outset|none|transparent|currentcolor|inherit|initial|unset|to|top|right|bottom|left|center|at|circle|ellipse|closest-side|closest-corner|farthest-side|farthest-corner|important)$/i;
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

/** The whitespace- or quote-delimited word around `index`, and where it starts. */
function wordAround(text, index) {
  const stop = /[\s"'`]/;
  let start = index;
  while (start > 0 && !stop.test(text[start - 1])) start -= 1;
  let end = index;
  while (end < text.length && !stop.test(text[end])) end += 1;
  return { word: text.slice(start, end), start };
}

/**
 * Inside the brackets of a Tailwind arbitrary value: `bg-[#abc]`,
 * `hover:shadow-[0_0_1px_#abc]`, or an arbitrary property `[color:#abc]`. The
 * bracket must close and follow a utility name, so the Markdown link
 * `[#2465](…)` and the note `[#add]` are not classes.
 */
function inArbitraryValue(text, index) {
  const { word, start } = wordAround(text, index);
  const before = word.slice(0, index - start);
  const open = before.lastIndexOf("[");
  if (open === -1 || open < before.lastIndexOf("]")) return false;
  if (word.indexOf("]", index - start) === -1) return false;
  return (
    /[a-z0-9]-$/i.test(before.slice(0, open)) ||
    /^\[[a-z-]+:/i.test(before.slice(open))
  );
}

/**
 * A value that can only be a colour: in a Tailwind arbitrary value, or the
 * whole value of a colour property (`styleValue`), or after a CSS colour
 * property in CSS or in a string that reads as CSS (`cssLike`: it has a `;`
 * or a `{`), so `color: #eef;` counts and the selector `#add {` and the prose
 * "Pick a color: see #123" do not. Never a `url(#id)` reference.
 */
function inStyleValue(text, index, { styleValue, cssLike }) {
  const before = text.slice(Math.max(0, index - 200), index);
  if (/url\(\s*["']?$/i.test(before)) return false;
  if (styleValue || inArbitraryValue(text, index)) return true;
  if (!cssLike || !CSS_COLOUR_VALUE.test(before)) return false;
  return /[{;}]/.exec(text.slice(index))?.[0] !== "{";
}

/** `a && b` gives `b` when it gives a value; `a` is the condition. */
function isAndValue(parent, child) {
  return (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
    parent.right === child
  );
}

function isFallback(node) {
  return (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  );
}

function nameText(name) {
  return name && (ts.isIdentifier(name) || ts.isStringLiteralLike(name))
    ? name.text
    : null;
}

/** `cardBorderTop` reads "card border top", `BRAND_COLOR` "brand color", `stop-color` "stop color". */
function wordsOf(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .replace(/[\s_-]+/g, " ")
    .trim()
    .toLowerCase();
}

function isColourName(name) {
  return name !== null && COLOUR_NAME.test(wordsOf(name));
}

/** `x`, `s.borderColor` or `s["fill"]`: the name an assignment writes to. */
function assignedName(target) {
  if (ts.isIdentifier(target)) return target.text;
  if (ts.isPropertyAccessExpression(target)) return target.name.text;
  if (ts.isElementAccessExpression(target)) {
    return nameText(target.argumentExpression);
  }
  return null;
}

/** The name a function is known by: its own, or the variable or property holding it. */
function functionName(fn) {
  if (fn.name) return nameText(fn.name);
  let child = fn;
  let parent = fn.parent;
  while (
    ts.isParenthesizedExpression(parent) ||
    ts.isAsExpression(parent) ||
    ts.isSatisfiesExpression(parent)
  ) {
    child = parent;
    parent = parent.parent;
  }
  return (ts.isVariableDeclaration(parent) ||
    ts.isPropertyAssignment(parent)) &&
    parent.initializer === child
    ? nameText(parent.name)
    : null;
}

/**
 * Whether `node` is a colour's value, through parentheses, casts,
 * conditionals, fallbacks, `&&` and array items: the value of a colour-named
 * property, JSX attribute, variable, parameter, class field, destructured
 * default or assignment (`fill="#cab"`, `colors={["#abc"]}`,
 * `accent = "#abc"`); any entry of an object kept under a colour name
 * (`palette = { primary: "#abc" }`, `statusColorMap = { ok: "#abc" }`); an
 * argument of a colour helper or constructor (`pickThemed(colors, "#eef", …)`,
 * `brandMarkFill("#abc")`, `new Color("#abc")`); or the result of a function
 * with a colour word in its name (`tintFor = () => "#fed"`).
 */
function isColourValue(node) {
  let child = node;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isTypeAssertionExpression(parent) ||
      ts.isJsxExpression(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      (ts.isConditionalExpression(parent) && child !== parent.condition) ||
      isFallback(parent) ||
      isAndValue(parent, child)
    ) {
      child = parent;
      continue;
    }
    if (ts.isPropertyAssignment(parent) && parent.initializer === child) {
      // `colors = { light: { surface: "#eef" } }`: the object's name decides.
      return (
        isColourName(nameText(parent.name)) || isColourValue(parent.parent)
      );
    }
    if (ts.isJsxAttribute(parent)) {
      return ts.isIdentifier(parent.name) && isColourName(parent.name.text);
    }
    if (
      (ts.isVariableDeclaration(parent) ||
        ts.isParameter(parent) ||
        ts.isPropertyDeclaration(parent)) &&
      parent.initializer === child
    ) {
      return isColourName(nameText(parent.name));
    }
    // `{ tint: dotTint = "#abc" }` reads the property `tint`.
    if (ts.isBindingElement(parent) && parent.initializer === child) {
      return isColourName(nameText(parent.propertyName ?? parent.name));
    }
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      parent.right === child
    ) {
      return isColourName(assignedName(parent.left));
    }
    // `pickThemed(colors, "#eef")`, `new Color("#abc")`.
    if (
      (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
      parent.expression !== child
    ) {
      const callee = ts.isPropertyAccessExpression(parent.expression)
        ? parent.expression.name.text
        : ts.isIdentifier(parent.expression)
          ? parent.expression.text
          : null;
      return COLOUR_HELPERS.has(callee) || isColourName(callee);
    }
    // `return "#fed"`, or an arrow function's body.
    let fn = null;
    if (ts.isReturnStatement(parent)) {
      fn = ts.findAncestor(parent, ts.isFunctionLike);
    } else if (ts.isArrowFunction(parent) && parent.body === child) {
      fn = parent;
    }
    const name = fn ? functionName(fn) : null;
    return name !== null && COLOUR_FUNCTION.test(wordsOf(name));
  }
  return false;
}

/**
 * A style value, not prose: with its colours, lengths, CSS functions and
 * custom properties taken out, only CSS keywords are left. `1px solid #abc`
 * and `linear-gradient(90deg, #abc 0%, var(--x, #fed))` read as values;
 * "Gradient #123 failed" and "Pick #123" do not.
 */
function readsAsStyleValue(text) {
  return text
    .replace(HEX, " ")
    .replace(COLOR_FN, " ")
    .replace(/--[\w-]+/g, " ")
    .replace(/[a-z-]+\(/gi, " ")
    .replace(/-?(?:\d*\.\d+|\d+\.?)(?:%|[a-z]+)?/gi, " ")
    .split(/[\s(),/!]+/)
    .every((word) => word === "" || CSS_VALUE_WORD.test(word));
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
    if (rule.classNames !== undefined && typeof rule.classNames !== "boolean") {
      throw new Error(
        `allow rule ${JSON.stringify(rule.id)}: classNames must be true or false`,
      );
    }
    return {
      id: rule.id,
      categories: rule.categories ? new Set(rule.categories) : null,
      // false: the rule covers plain values only, so the same value written
      // in a Tailwind class (`bg-[#3B82F6]`) in the same file still counts.
      classNames: rule.classNames !== false,
      paths: exactFiles(rule.paths, `allow rule ${JSON.stringify(rule.id)}`),
      values: new Set(rule.values.map(normaliseValue)),
    };
  });
  // Each app's cap on its baseline total: a whole number, or, after a growth a
  // reviewer agreed to, `{ "max": N, "raisedFor": "<stamp>" }` as the refused
  // rewrite printed it (see stampOf). Read as `{ max, raisedFor }`.
  const raw = policy.ceilings === undefined ? {} : policy.ceilings;
  const isWhole = (n) => Number.isInteger(n) && n >= 0;
  const ceilingOf = (value) => {
    if (isWhole(value)) return { max: value, raisedFor: null };
    const stamped =
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.keys(value).sort().join(",") === "max,raisedFor" &&
      isWhole(value.max) &&
      typeof value.raisedFor === "string" &&
      STAMP.test(value.raisedFor);
    return stamped ? { max: value.max, raisedFor: value.raisedFor } : null;
  };
  const ceilings = {};
  const entries =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? Object.entries(raw)
      : null;
  for (const [app, value] of entries ?? []) {
    ceilings[app] = Object.hasOwn(APPS, app) ? ceilingOf(value) : null;
  }
  if (entries === null || Object.values(ceilings).includes(null)) {
    throw new Error(
      `ceilings must give each app (${Object.keys(APPS).join(", ")}) a whole number of findings, ` +
        'or { "max": <whole number>, "raisedFor": "<12 hex digits>" }',
    );
  }
  return { tokenFiles, allow, ceilings };
}

/** A raise's stamp: 12 lowercase hex digits. */
const STAMP = /^[0-9a-f]{12}$/;

/**
 * The stamp of one app's rows in a baseline, exactly as written (`sourceHash`
 * included). A growth is agreed only when that app's ceiling carries the stamp
 * of the baseline it grows to, so two growths from one main write different
 * ceiling lines and the second merge conflicts. A raise by hand to the same
 * number would merge as one edit and leave main over its ceiling (#5662 round
 * 4, M2), and a stamp agrees to that one baseline and nothing after it.
 */
function stampOf(rows) {
  return crypto
    .createHash("sha256")
    .update(rows.map((e) => JSON.stringify(e)).join("\n"))
    .digest("hex")
    .slice(0, 12);
}

/** A rule whose selectors are all `:root` or `.dark`: a theme's token block. */
const TOKEN_BLOCK = /^(?::root|\.dark)(?:\s*,\s*(?::root|\.dark))*$/;

/**
 * CSS with the custom properties a token block sets blanked: `--name: value;`
 * directly inside a rule spelled `:root` or `.dark` (in any `@layer` or
 * `@media`) defines a token, as `@theme` does. The admin's dark values sit in
 * such a block (#4358), pinned to tokens.json by ggcTokens.css.test.ts, so a
 * new dark token is not drift (#5662 round 4, M1). Every other declaration in
 * the block, and every custom property in any other rule (`.dark .x`, a rule
 * nested in the block, `html`), still counts. Newlines are kept.
 */
function blankTokenDeclarations(css, blank) {
  let text = css;
  for (let open = css.indexOf("{"); open !== -1; open = css.indexOf("{", open + 1)) {
    const from =
      Math.max(
        css.lastIndexOf("{", open - 1),
        css.lastIndexOf("}", open - 1),
        css.lastIndexOf(";", open - 1),
      ) + 1;
    if (!TOKEN_BLOCK.test(css.slice(from, open).trim())) continue;
    // Walk the block's own declarations: split on `;` outside brackets and
    // strings, skip nested rules, stop at the block's `}`.
    let start = open + 1;
    let depth = 0;
    let parens = 0;
    let quote = null;
    const declaration = (end) => {
      if (/^\s*--[\w-]+\s*:/.test(css.slice(start, end))) {
        text = text.slice(0, start) + blank(css.slice(start, end)) + text.slice(end);
      }
    };
    for (let at = open + 1; at < css.length; at += 1) {
      const c = css[at];
      if (quote) {
        if (c === "\\") at += 1;
        else if (c === quote) quote = null;
      } else if (c === '"' || c === "'") quote = c;
      else if (c === "(") parens += 1;
      else if (c === ")") parens = Math.max(0, parens - 1);
      else if (parens > 0) continue;
      else if (c === "{") depth += 1;
      else if (c === "}") {
        if (depth === 0) {
          declaration(at);
          break;
        }
        depth -= 1;
        if (depth === 0) start = at + 1;
      } else if (c === ";" && depth === 0) {
        declaration(at + 1);
        start = at + 1;
      }
    }
  }
  return text;
}

/**
 * Raw findings in one source string: `{ category, value, index, word, inClass }`.
 * `inClass` marks a value written in a Tailwind class, which an allow rule with
 * `classNames: false` does not cover.
 */
function rawFindings(source, file) {
  const found = [];
  const addColors = (text, offset, context) => {
    for (const pattern of [HEX, COLOR_FN]) {
      for (const match of text.matchAll(pattern)) {
        if (
          AMBIGUOUS_HEX.test(match[0]) &&
          !inStyleValue(text, match.index, context)
        ) {
          continue;
        }
        found.push({
          category: "color",
          value: normaliseColor(match[0]),
          index: offset + match.index,
          word: wordAround(text, match.index).word,
          inClass: inArbitraryValue(text, match.index),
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
        inClass: false,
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
          inClass: true,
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
    text = blankTokenDeclarations(text, blank);
    addColors(text, 0, { styleValue: false, cssLike: true });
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
    if (isFallback(expr)) {
      return [...literalValues(expr.left), ...literalValues(expr.right)];
    }
    if (isAndValue(expr, expr.right)) return literalValues(expr.right);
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
        inClass: false,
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
      // A template part's text stops before the `${` that opens the next
      // interpolation, so that brace never reads as a CSS block.
      const opensInterpolation =
        ts.isTemplateHead(node) || ts.isTemplateMiddle(node);
      const text = source.slice(start, node.end - (opensInterpolation ? 2 : 0));
      // A template's parts are judged as one string: whose value it is, and
      // whether it reads as CSS.
      const whole = ts.isTemplateHead(node)
        ? node.parent
        : ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
          ? node.parent.parent
          : node;
      const content = ts.isTemplateExpression(whole)
        ? [whole.head, ...whole.templateSpans.map((s) => s.literal)]
            .map((part) => part.text)
            .join(" ")
        : whole.text;
      addColors(text, start, {
        styleValue: isColourValue(whole) && readsAsStyleValue(content),
        cssLike: /[;{]/.test(content),
      });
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

/**
 * The chunks the design-set gate reports in one file, with their offsets. The
 * gate's own reading (`designSetChunks`) decides what it can see: it masks
 * everything after `https://` on a line as a comment, so "already blocked by
 * the design-set check" must not use the parser.
 */
function gateFindings(source, file) {
  return designSetChunks(source, { file }).map((chunk) => ({
    start: chunk.index,
    // A quoted chunk's index is its opening quote, so the span runs one past.
    end: chunk.index + chunk.value.length + 1,
    tokens: new Set(chunk.violations.map((v) => v.token)),
  }));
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
  const gate = DESIGN_SET_SCOPE.test(file) ? gateFindings(source, file) : [];
  const blockedByGate = (index, word) => {
    const { token } = bareClass(word);
    return gate.some(
      (c) => c.start <= index && index <= c.end && c.tokens.has(token),
    );
  };

  const statusOf = ({ category, value, index, word, inClass }, line) => {
    if (isTokenFile) return { status: "tokenFile", rule: null };
    if (isSuppressed(lines, line)) return { status: "suppressed", rule: null };
    const hit = compiled.allow.find(
      (r) =>
        (!r.categories || r.categories.has(category)) &&
        (r.classNames || !inClass) &&
        r.paths.has(file) &&
        r.values.has(value),
    );
    if (hit) return { status: "allowed", rule: hit.id };
    if (word !== null && blockedByGate(index, word)) {
      return { status: "designSet", rule: null };
    }
    return { status: "uncovered", rule: null };
  };

  const findings = rawFindings(source, file).map((raw) => {
    const line = lineOf(raw.index, starts);
    return {
      file,
      line,
      category: raw.category,
      value: raw.value,
      ...statusOf(raw, line),
    };
  });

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

/**
 * `{ findings: [{ file, category, value, count, sourceHash? }] }`, as
 * --write-baseline writes. `sourceHash` is only for git (see formatBaseline);
 * the check never reads it.
 */
function isBaseline(json) {
  return (
    Array.isArray(json?.findings) &&
    json.findings.every(
      (e) =>
        typeof e?.file === "string" &&
        CATEGORIES.includes(e.category) &&
        typeof e.value === "string" &&
        (e.count === undefined || (Number.isInteger(e.count) && e.count > 0)) &&
        (e.sourceHash === undefined || typeof e.sourceHash === "string"),
    )
  );
}

/**
 * One finding per line, so fixing a value removes or edits one line of the
 * baseline and a review reads the diff at a glance. Fixes in entries that are
 * not next to each other touch separate lines and merge; git takes changes to
 * neighbouring lines as one change, so fixes of two neighbours conflict, and a
 * rewrite on the merged tree resolves it. Two fixes of different copies in
 * one entry would both write the same lower count, which git merges as one
 * change into a count that is too high; so a changed count carries the hash
 * of the file it was counted in (`sourceHash`), the two lines differ, and the
 * second merge conflicts instead (#5662 round 3). A new entry carries it too,
 * so two growths that add one value to one file conflict as well (round 4).
 */
function formatBaseline(findings) {
  if (findings.length === 0) return '{\n  "findings": []\n}\n';
  const rows = findings.map((e) => `    ${JSON.stringify(e)}`).join(",\n");
  return `{\n  "findings": [\n${rows}\n  ]\n}\n`;
}

/**
 * `file` as committed at HEAD of the git checkout at `repoRoot`, or null:
 * outside git, outside that checkout, or not committed. The GIT_* variables a
 * hook sets for another repository are left out, so a fixture is read as itself.
 */
function committedText(repoRoot, file) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  const git = (...args) =>
    execFileSync("git", ["-C", repoRoot, ...args], {
      encoding: "utf8",
      env,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  try {
    const root = fs.realpathSync(repoRoot);
    const top = fs.realpathSync(git("rev-parse", "--show-toplevel").trim());
    const abs = path.resolve(file);
    const target = toPosix(
      path.relative(
        root,
        path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs)),
      ),
    );
    // A fixture inside another checkout is not that checkout.
    if (top !== root || target.startsWith("../") || path.isAbsolute(target)) {
      return null;
    }
    return git("show", `HEAD:${target}`);
  } catch {
    return null;
  }
}

/**
 * The baseline about to be rewritten: the file on disk, or, when that is gone
 * or no longer a baseline (deleted, or left with conflict markers by a merge),
 * the copy committed at HEAD. Null when there is neither.
 */
function previousBaseline(file, repoRoot) {
  const reads = [
    () => fs.readFileSync(file, "utf8"),
    () => committedText(repoRoot, file),
  ];
  for (const read of reads) {
    try {
      const json = JSON.parse(read());
      if (isBaseline(json)) return json;
    } catch {
      // Missing or unreadable: try the next source.
    }
  }
  return null;
}

/** The stdout note for a baseline under its ceiling; nothing to do in a fix. */
function ratchetNote({ name, ceiling, total }) {
  return (
    `audit: ceilings.${name} in ${POLICY_REL} is ${ceiling}, above the ${total} finding(s) ` +
    `the ${name} baseline holds. Leave it alone in a fix, so two fixes never edit the ` +
    "same line; a separate ratchet change lowers it to the baseline."
  );
}

function usage(message) {
  console.error(`audit: ${message}`);
  console.error(
    "usage: node scripts/design-tokens/audit.mjs [--app app|admin] [--commit <sha>] " +
      "[--json <file>|-] [--write-baseline <file>] [--check <file>] [--root <dir>]",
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
    "--root",
  ]);
  for (let i = 0; i < argv.length; i += 2) {
    const value = argv[i + 1];
    if (!flags.has(argv[i]) || typeof value !== "string" || value === "") {
      return usage(`unknown or incomplete argument ${JSON.stringify(argv[i])}`);
    }
    opts[argv[i].slice(2)] = value;
  }
  if (opts.app !== undefined && !Object.hasOwn(APPS, opts.app)) {
    return usage(`--app must be one of ${Object.keys(APPS).join(", ")}`);
  }
  if (opts.check && opts["write-baseline"]) {
    return usage("--check and --write-baseline cannot be combined");
  }

  const repoRoot = opts.root ? path.resolve(opts.root) : REPO_ROOT;
  let policy;
  let ceilings;
  try {
    policy = JSON.parse(
      fs.readFileSync(path.join(repoRoot, POLICY_REL), "utf8"),
    );
    ({ ceilings } = compilePolicy(policy));
  } catch (err) {
    console.error(`audit: cannot use ${POLICY_REL}: ${err.message}`);
    return 2;
  }
  const apps = opts.app ? [opts.app] : Object.keys(APPS);
  if (opts.check || opts["write-baseline"]) {
    const missing = apps.filter((name) => !Object.hasOwn(ceilings, name));
    if (missing.length > 0) {
      console.error(
        `audit: ${POLICY_REL} has no ceiling for ${missing.join(", ")}; add one under "ceilings"`,
      );
      return 2;
    }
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

  const roots = apps.map((name) => APPS[name].root);
  /** Each scanned app's total in a list of baseline entries, with its ceiling. */
  const totalsOf = (entries) =>
    apps.map((name) => ({
      name,
      ceiling: ceilings[name].max,
      raisedFor: ceilings[name].raisedFor,
      total: entries
        .filter((e) => e.file.startsWith(`${APPS[name].root}/`))
        .reduce((s, e) => s + (e.count ?? 1), 0),
    }));
  const results = [];
  for (const name of apps) {
    const { root, scan } = APPS[name];
    for (const dir of scan) {
      for (const abs of walk(path.join(repoRoot, root, dir))) {
        const file = toPosix(path.relative(repoRoot, abs));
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

    const previous = previousBaseline(opts["write-baseline"], repoRoot);

    // A count that changed, or a new entry, carries the hash of its file (see
    // formatBaseline); an unchanged entry keeps its line as it was.
    const was = new Map();
    for (const e of previous?.findings ?? []) {
      const key = fingerprint(e);
      const seen = was.get(key);
      was.set(key, {
        count: (seen?.count ?? 0) + (e.count ?? 1),
        sourceHash: seen ? undefined : e.sourceHash,
      });
    }
    const hashes = new Map();
    for (const entry of findings) {
      const before = was.get(fingerprint(entry));
      // A first baseline has nothing to merge with, so it carries no hashes.
      if (!before && !previous) continue;
      if (before && before.count === entry.count) {
        if (before.sourceHash !== undefined) {
          entry.sourceHash = before.sourceHash;
        }
        continue;
      }
      if (!hashes.has(entry.file)) {
        hashes.set(
          entry.file,
          crypto
            .createHash("sha256")
            .update(fs.readFileSync(path.join(repoRoot, entry.file)))
            .digest("hex")
            .slice(0, 8),
        );
      }
      entry.sourceHash = hashes.get(entry.file);
    }

    // The ceiling is a cap that a fix leaves alone, so between ratchet changes
    // it sits above the baseline. The previous baseline is what stops a rewrite
    // from filling that gap: a rewrite may only shrink an app's total or keep
    // it (a move) (#5662 round 3, M1). Growth, or a total over the ceiling,
    // takes the ceiling line this refusal prints, stamped with the exact
    // baseline it agrees to, so two growths conflict in git (round 4, M2).
    // Nothing is compared with HEAD, so committing that line first is fine.
    const totals = totalsOf(findings);
    const previousTotals = previous ? totalsOf(previous.findings) : null;
    const refused = [];
    const agreed = [];
    totals.forEach((t, i) => {
      const from = previousTotals?.[i].total ?? null;
      const over = t.total > t.ceiling;
      if (!over && (from === null || t.total <= from)) return;
      const stamp = stampOf(
        findings.filter((e) => e.file.startsWith(`${APPS[t.name].root}/`)),
      );
      if (!over && t.raisedFor === stamp) agreed.push({ ...t, from });
      else refused.push({ ...t, from, over, stamp });
    });
    if (refused.length > 0) {
      for (const { name, ceiling, total, from, over } of refused) {
        console.error(
          over
            ? `audit: not written: the ${name} baseline would hold ${total} finding(s), over its ceiling of ${ceiling} in ${POLICY_REL}.`
            : `audit: not written: the ${name} baseline would grow from ${from} to ${total} finding(s).`,
        );
      }
      console.error(
        "A baseline only shrinks. Fix the new finding instead: use a token, add a " +
          "`design-ok:` comment saying why the literal is right, or propose an allow " +
          "rule in policy.json. Growth takes a policy change a reviewer agrees to: when " +
          "the audit itself counts more, set these ceilings in the same change and " +
          `rewrite again (in ${POLICY_REL}):`,
      );
      for (const { name, ceiling, total, stamp } of refused) {
        console.error(
          `  "${name}": { "max": ${Math.max(ceiling, total)}, "raisedFor": "${stamp}" }`,
        );
      }
      console.error(
        "The stamp names this exact baseline, so two changes that each grow one " +
          "conflict in git instead of merging over the ceiling. A ceiling raised by " +
          "hand agrees to nothing.",
      );
      return 1;
    }

    fs.writeFileSync(opts["write-baseline"], formatBaseline(findings));
    const total = findings.reduce((s, e) => s + e.count, 0);
    const before = previousTotals?.reduce((s, t) => s + t.total, 0) ?? null;
    console.log(
      `audit: baseline written with ${total} uncovered finding(s) across ${findings.length} fingerprint(s)` +
        (before === null ? "." : `, from ${before} to ${total}.`),
    );
    for (const { name, from, total: appTotal } of agreed) {
      console.error(
        `audit: the ${name} baseline grew from ${from} to ${appTotal} finding(s), which the ` +
          `raisedFor stamp on ceilings.${name} agrees to. A reviewer must agree to every new entry.`,
      );
    }
    for (const t of totals) {
      if (t.total < t.ceiling) console.log(ratchetNote(t));
    }
    return 0;
  }

  if (baseline) {
    const { added, stale } = compareToBaseline(all, baseline, roots);
    // A move or a rename takes a finding out of a file that no longer exists
    // and into another; only then is rewriting the baseline the fix. Each
    // stale count covers one new finding of its category and value, so a fix
    // in one file plus a new copy in another is new drift (#5662 round 2, M1).
    const gone = new Map();
    for (const s of stale) {
      if (fs.existsSync(path.join(repoRoot, s.file))) continue;
      const key = `${s.category}\u0000${s.value}`;
      gone.set(key, (gone.get(key) ?? 0) + s.remaining);
    }
    const moved = added.filter((f) => {
      const key = `${f.category}\u0000${f.value}`;
      const left = gone.get(key) ?? 0;
      gone.set(key, left - 1);
      return left > 0;
    });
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
      if (moved.length > 0) {
        console.error(
          `${moved.length} of them match a stale entry with the same category and value ` +
            "from a file that no longer exists, which looks like a move or a rename. If " +
            "it is one, rewrite the baseline with `npm run design-tokens:baseline` and " +
            "commit it with the move.\n",
        );
      }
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
          "`npm run design-tokens:baseline` and commit it" +
          (added.length > moved.length
            ? ", but fix the new finding(s) above first: a rewrite now would record them.\n"
            : `; leave ${POLICY_REL} alone. After a merge that conflicted in the ` +
              "baseline, rewrite it the same way instead of keeping both sides.\n"),
      );
    }
    const totals = totalsOf(baseline.findings ?? []);
    const over = totals.filter((t) => t.total > t.ceiling);
    for (const { name, ceiling, total } of over) {
      console.error(
        `\nThe ${name} baseline holds ${total} finding(s), over its ceiling of ${ceiling} ` +
          `in ${POLICY_REL}. A baseline only shrinks: take the new entries out and fix ` +
          "them. Raise a ceiling only in a change a reviewer agrees to. On main this " +
          "means two changes that each grew it merged with no conflict, which a " +
          "ceiling or baseline edited by hand allows. To recover, fix the extra " +
          "entries, or run `npm run design-tokens:baseline` on the merged tree: it " +
          "prints the ceiling line a reviewer must agree to.\n",
      );
    }
    if (added.length + stale.length + over.length > 0) return 1;
    const carried = totals.reduce((s, t) => s + t.total, 0);
    console.log(
      `audit: ${results.length} file(s) checked, no new drift; ${carried} known finding(s) still to migrate.`,
    );
    // Under the ceiling is the normal state between ratchet changes: a fix
    // leaves policy.json alone, so two fixes never edit the same line and
    // merge into a ceiling the merged baseline is under (#5662 round 3, M1).
    for (const t of totals) {
      if (t.total < t.ceiling) console.log(ratchetNote(t));
    }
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
