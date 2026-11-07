import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

// The class gates' comment mask: it steps over strings, so `accept="image/*"`
// or a URL opens no comment, and a class quoted in prose is never judged.
import { maskComments } from "../../scripts/comment-mask.mjs";
import { contrastRatio, ggcColour, type Theme } from "./testing/themeColours";

/**
 * Placeholder text in the redesign comes from a ggc token pair that reads at
 * least 4.5:1 in both themes (#5705, S5). The board drew the browser's own
 * grey, `#757575`, which is 4.61:1 on the light field but 3.85:1 on the dark
 * one. This walks every redesign source file, so a text box added later with a
 * raw grey, or with a token too faint for its ground, fails here.
 *
 * A text box that sets no placeholder colour at all is caught too: Tailwind's
 * preflight then paints the placeholder at 50% of the text colour, which is
 * about 3.1:1 for `text-ggc-ink` on the light field (round 1 M2, the Member
 * filter search). Every raw `<input>` or `<textarea>` with a `placeholder=`
 * must name a placeholder colour in its class, directly or through the class
 * constant it uses.
 *
 * happy-dom loads no stylesheet, so the colours come from tokens.json through
 * `themeColours.ts`, which `ggcTokens.css.test.ts` pins to globals.css.
 */

const REDESIGN = __dirname;
const SRC = resolve(REDESIGN, "..");
const THEMES: readonly Theme[] = ["light", "dark"];
/** The grounds a redesign text box sits on. */
const GROUNDS = ["field", "surface", "surface-raised", "subtle"] as const;
const AA_TEXT = 4.5;

function sourceFiles(dir: string, files: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, files);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

/** Splits `dark:placeholder:text-x` at the colons outside brackets. */
function segments(token: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < token.length; i += 1) {
    const c = token[i];
    if (c === "[" || c === "(") depth += 1;
    else if (c === "]" || c === ")") depth -= 1;
    else if (c === ":" && depth === 0) {
      parts.push(token.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(token.slice(start));
  return parts;
}

/** `placeholder:text-…` with any other variants: a placeholder colour. */
function isPlaceholderColour(token: string): boolean {
  const parts = segments(token);
  const base = parts.pop() ?? "";
  return parts.includes("placeholder") && base.startsWith("text-");
}

/**
 * The class strings of a file: each quoted string, and each static part of a
 * template literal (split at `${…}`), as `check-dark-pairs.mjs` reads them.
 */
function classChunks(text: string): string[] {
  const chunks: string[] = [];
  for (const m of text.matchAll(/(["'])((?:\\.|(?!\1)[^\\\n])*)\1/g)) {
    chunks.push(m[2]);
  }
  for (const m of text.matchAll(/`((?:\\.|[^`\\])*)`/g)) {
    chunks.push(...m[1].split(/\$\{[^}]*\}/g));
  }
  return chunks;
}

type PlaceholderClass = {
  file: string;
  token: string;
  dark: boolean;
  /** A `dark:placeholder:` class sits in the same class string. */
  darkTwin: boolean;
};

/**
 * Every class that colours placeholder text in one file. A dark twin counts
 * only inside the same class string (round 1 L5): one `dark:placeholder:`
 * class elsewhere in the file says nothing about this text box.
 */
function placeholderClassesIn(
  source: string,
  file: string,
): { classes: PlaceholderClass[]; unplaced: string[] } {
  const text = maskComments(source);
  const classes: PlaceholderClass[] = [];
  for (const chunk of classChunks(text)) {
    const tokens = chunk.split(/\s+/).filter(isPlaceholderColour);
    const darkTwin = tokens.some((t) => segments(t).includes("dark"));
    for (const token of tokens) {
      classes.push({
        file,
        token,
        dark: segments(token).includes("dark"),
        darkTwin,
      });
    }
  }
  // Every placeholder class in the file must sit in a class string the walk
  // read, so a shape the chunker misses fails instead of going unjudged.
  const unplaced = [...new Set(text.split(/[\s"'`{}]+/))]
    .filter(isPlaceholderColour)
    .filter((token) => !classes.some((c) => c.token === token));
  return { classes, unplaced };
}

/** The ggc colour a placeholder class names, or why it cannot be measured. */
function tokenName(token: string): string | Error {
  const value = segments(token).pop()!.slice("text-".length);
  if (!value.startsWith("ggc-")) {
    return new Error(`${token} is not a ggc colour token`);
  }
  if (value.includes("/")) {
    return new Error(`${token} has an opacity, which cannot be measured`);
  }
  return value.slice("ggc-".length);
}

/** The text from `open` (a bracket or quote) to its match, quotes respected. */
function balanced(text: string, open: number): string {
  const pairs: Record<string, string> = { "{": "}", "(": ")", "[": "]" };
  const stack: string[] = [];
  let quote: string | null = null;
  for (let i = open; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i += 1;
      else if (c === quote) {
        quote = null;
        if (stack.length === 0) return text.slice(open, i + 1);
      }
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (pairs[c]) stack.push(pairs[c]);
    else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return text.slice(open, i + 1);
    }
  }
  return text.slice(open);
}

/** The opening tag of each raw `<input>` or `<textarea>`, attributes and all. */
function textBoxTags(text: string): { tag: string; line: number }[] {
  const tags: { tag: string; line: number }[] = [];
  for (const m of text.matchAll(/<(?:input|textarea)\b/g)) {
    let end = m.index + 1;
    while (end < text.length && text[end] !== ">") {
      const c = text[end];
      end =
        c === "{" || c === '"' || c === "'"
          ? end + balanced(text, end).length
          : end + 1;
    }
    tags.push({
      tag: text.slice(m.index, end + 1),
      line: text.slice(0, m.index).split("\n").length,
    });
  }
  return tags;
}

/** The value of `className=` in a tag: a quoted string, or a `{…}` body. */
function classNameValue(tag: string): string | null {
  const at = tag.search(/\sclassName=/);
  if (at === -1) return null;
  const open = tag.indexOf("=", at) + 1;
  const value = balanced(tag, open);
  return tag[open] === "{" ? value.slice(1, -1) : value;
}

/** Where an import specifier points, or null for a package. */
function moduleFile(from: string, specifier: string): string | null {
  const base = specifier.startsWith("@/")
    ? join(SRC, specifier.slice(2))
    : specifier.startsWith(".")
      ? resolve(dirname(from), specifier)
      : null;
  if (!base) return null;
  return (
    [".ts", ".tsx", "/index.ts", "/index.tsx"]
      .map((ext) => base + ext)
      .find((path) => existsSync(path)) ?? null
  );
}

type Read = (file: string) => string;

/**
 * The text a `NAME` or `NAME.prop` class constant stands for: its
 * initializer in this file, or in the module it is imported from (aliases
 * followed), expanded again for the constants it uses. Null when it cannot be
 * found, so an unknown class never passes.
 */
function constantText(
  name: string,
  prop: string | undefined,
  file: string,
  read: Read,
  seen: Set<string>,
): string | null {
  const key = `${file}#${name}`;
  if (seen.has(key)) return null;
  seen.add(key);
  const source = maskComments(read(file));
  const decl = new RegExp(`\\bconst\\s+${name}\\b[^=]*=\\s*`).exec(source);
  if (decl) {
    const start = decl.index + decl[0].length;
    const first = source[start];
    let init =
      first && "{([\"'`".includes(first)
        ? balanced(source, start)
        : source.slice(start, source.indexOf(";", start));
    if (prop) {
      const value = new RegExp(`\\b${prop}\\s*:\\s*`).exec(init);
      if (!value) return null;
      init = balanced(init, value.index + value[0].length);
    }
    return expandClass(init, file, read, seen);
  }
  for (const m of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
    for (const spec of m[1].split(",")) {
      const [orig, alias] = spec.trim().split(/\s+as\s+/);
      if ((alias ?? orig) !== name) continue;
      const target = moduleFile(file, m[2]);
      return target ? constantText(orig, prop, target, read, seen) : null;
    }
  }
  return null;
}

/**
 * A class expression with every upper-case constant it names replaced by its
 * text, so the placeholder colour a shared constant carries is seen.
 */
function expandClass(
  expression: string,
  file: string,
  read: Read,
  seen = new Set<string>(),
): string {
  const literals: string[] = [];
  const code = expression
    .replace(/`((?:\\.|[^`\\])*)`/g, (_match, body: string) => {
      const holes: string[] = [];
      literals.push(
        body.replace(/\$\{([^}]*)\}/g, (_hole, inner: string) => {
          holes.push(inner);
          return " ";
        }),
      );
      return ` ${holes.join(" ")} `;
    })
    .replace(/"[^"]*"|'[^']*'/g, (match) => {
      literals.push(match.slice(1, -1));
      return " ";
    });
  const expanded = [...code.matchAll(/\b([A-Z][A-Z0-9_]*)(?:\.(\w+))?/g)].map(
    ([, name, prop]) => constantText(name, prop, file, read, seen) ?? "",
  );
  return [...literals, ...expanded].join(" ");
}

/**
 * Raw text boxes in one file that show a placeholder and set no placeholder
 * colour, as `file:line`. Tailwind then draws it at 50% of the text colour.
 */
function uncolouredPlaceholders(
  source: string,
  file: string,
  read: Read,
): string[] {
  const where = relative(REDESIGN, file);
  return textBoxTags(maskComments(source))
    .filter(({ tag }) => /\splaceholder=/.test(tag))
    .filter(({ tag }) => {
      const value = classNameValue(tag);
      if (value === null) return true;
      const classes = expandClass(value, file, read).split(/\s+/);
      return !classes.some(isPlaceholderColour);
    })
    .map(({ line }) => `${where}:${line}`);
}

const readSource: Read = (file) => readFileSync(file, "utf8");

describe("placeholder text in the redesign", () => {
  const walked = sourceFiles(REDESIGN).map((file) =>
    placeholderClassesIn(readSource(file), relative(REDESIGN, file)),
  );
  const classes = walked.flatMap((w) => w.classes);

  it("finds the text boxes it judges, so the walk is not empty", () => {
    const files = new Set(classes.map((c) => c.file));
    for (const file of [
      "frame/FrameTopBar.tsx",
      "ui/FilterBar.tsx",
      "withdraw/WithdrawPanelParts.tsx",
      "member/MemberDrill.tsx",
      "member/MemberFilters.tsx",
      "commission/CommissionPage.tsx",
    ]) {
      expect(files).toContain(file);
    }
    expect(walked.flatMap((w) => w.unplaced)).toEqual([]);
  });

  it("uses a ggc token pair at least 4.5:1 on every ground in both themes", () => {
    const failures: string[] = [];
    for (const { file, token, dark, darkTwin } of classes) {
      const name = tokenName(token);
      if (name instanceof Error) {
        failures.push(`${file}: ${name.message}`);
        continue;
      }
      const themes = dark
        ? ["dark" as const]
        : darkTwin
          ? ["light" as const]
          : THEMES;
      for (const theme of themes) {
        for (const ground of GROUNDS) {
          const ratio = contrastRatio(
            ggcColour(name, theme),
            ggcColour(ground, theme),
          );
          if (ratio < AA_TEXT) {
            failures.push(
              `${file}: ${token} on ${ground} in ${theme} is ${ratio.toFixed(2)}:1`,
            );
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  it("gives every raw input and textarea that shows a placeholder a placeholder colour", () => {
    const failures = sourceFiles(REDESIGN).flatMap((file) =>
      uncolouredPlaceholders(readSource(file), file, readSource),
    );
    expect(failures).toEqual([]);
  });

  it("the placeholder pair, ink-faint on the field, reads at least 4.5:1 in both themes", () => {
    // Measured: 5.44:1 in light (#626c67 on #ffffff), 6.03:1 in dark
    // (#8e9994 on #151917). The board's #757575 is 4.61:1 and 3.85:1.
    for (const theme of THEMES) {
      expect(
        contrastRatio(ggcColour("ink-faint", theme), ggcColour("field", theme)),
      ).toBeGreaterThanOrEqual(AA_TEXT);
    }
    expect(contrastRatio("#757575", ggcColour("field", "dark"))).toBeLessThan(
      AA_TEXT,
    );
  });
});

/** The walks above, run on samples whose verdict is known. */
describe("placeholder walk > samples", () => {
  const file = join(REDESIGN, "sample/Sample.tsx");
  const only = (source: string) => () => source;

  it("reports a raw input with a placeholder and no placeholder colour", () => {
    const source = [
      "export function Search() {",
      "  return (",
      "    <input",
      '      placeholder="Name, email or ID"',
      "      // a comment with an apostrophe: the board's search",
      '      className="font-ggc text-ggc-body text-ggc-ink bg-transparent"',
      "    />",
      "  );",
      "}",
    ].join("\n");

    expect(uncolouredPlaceholders(source, file, only(source))).toEqual([
      "sample/Sample.tsx:3",
    ]);
  });

  it("reports a raw text box with a placeholder and no className at all", () => {
    const source = [
      'export const Bare = () => <input placeholder="Search" />;',
      'export const Note = () => <textarea placeholder="Why" rows={3} />;',
      'export const Quiet = () => <input type="checkbox" />;',
    ].join("\n");

    expect(uncolouredPlaceholders(source, file, only(source))).toEqual([
      "sample/Sample.tsx:1",
      "sample/Sample.tsx:2",
    ]);
  });

  it("accepts a placeholder colour written inline, through a constant, or through an object property", () => {
    const source = [
      'const BASE = "h-9 placeholder:text-ggc-ink-faint";',
      "const FULL = `${BASE} w-full`;",
      'const LOOK = { box: "text-ggc-ink placeholder:text-ggc-ink-faint", other: "" };',
      "export function Boxes() {",
      "  return (",
      "    <>",
      '      <input placeholder="a" className="placeholder:text-ggc-ink-faint" />',
      '      <input placeholder="b" className={`${FULL} px-3`} />',
      '      <textarea placeholder="c" className={LOOK.box} />',
      '      <input type="checkbox" className="h-4 w-4" />',
      "    </>",
      "  );",
      "}",
    ].join("\n");

    expect(uncolouredPlaceholders(source, file, only(source))).toEqual([]);
  });

  it("reports a text box whose constant cannot be found, or names the wrong property", () => {
    const source = [
      'const LOOK = { box: "text-ggc-ink", hint: "placeholder:text-ggc-ink-faint" };',
      'export const A = () => <input placeholder="a" className={MISSING} />;',
      'export const B = () => <input placeholder="b" className={LOOK.box} />;',
    ].join("\n");

    expect(uncolouredPlaceholders(source, file, only(source))).toEqual([
      "sample/Sample.tsx:2",
      "sample/Sample.tsx:3",
    ]);
  });

  it("pairs a dark placeholder twin within its own class string only", () => {
    const source = [
      'const A = "placeholder:text-ggc-ink-faint dark:placeholder:text-ggc-ink-muted";',
      'const B = "placeholder:text-ggc-ink-disabled";',
    ].join("\n");

    const { classes: found } = placeholderClassesIn(source, "Sample.tsx");

    expect(found).toEqual([
      expect.objectContaining({
        token: "placeholder:text-ggc-ink-faint",
        darkTwin: true,
      }),
      expect.objectContaining({
        token: "dark:placeholder:text-ggc-ink-muted",
        dark: true,
      }),
      expect.objectContaining({
        token: "placeholder:text-ggc-ink-disabled",
        darkTwin: false,
      }),
    ]);
  });
});
