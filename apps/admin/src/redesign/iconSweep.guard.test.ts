import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { parse } from "@typescript-eslint/parser";
import { describe, expect, it } from "vitest";

import { FRAME_ICON_PATHS, type FrameIconName } from "./frame/frameIcons";
import { FRAME_SECTIONS } from "./frame/frameNav";
import { boardHeaderPath } from "./testing/boardIcons";

/**
 * #5739 I1: a sweep of every redesign source file for the icon rules a render
 * test cannot see page by page.
 *
 * - An icon-only button or link (its only children are icons) has an
 *   accessible name. Decorative icons are `aria-hidden` (FrameIcon and
 *   DashboardIcon always are; frameIcons.test.tsx pins it), so the name must
 *   come from the control.
 * - Icons come from FrameIcon or DashboardIcon, one 24px viewBox and
 *   `currentColor`. A raw `<svg>` is a chart, in the few files listed, and is
 *   either hidden or a named image.
 * - A page header shows the icon its own approved board draws in the header
 *   tile; a page with no board of its own shows its menu line's icon (canvas
 *   tab 9), so the menu and the page it opens show one picture. Every header
 *   is read: one the rule cannot resolve fails, never passes unseen.
 * - The More actions button draws the dots, as the Button card says.
 * - No arrow, tick or cross is typed as text in place of an icon, except the
 *   marks a card draws as text.
 * - Every admin name in docs/design/icon-names.md is a real icon name.
 */
const REDESIGN = resolve(process.cwd(), "src/redesign");
const ICON_NAMES_DOC = resolve(
  process.cwd(),
  "../../docs/design/icon-names.md",
);

/** The files that may draw a raw `<svg>`: the two icon sets and the charts. */
const RAW_SVG_FILES = new Set([
  "frame/frameIcons.tsx",
  "dashboard/dashboardIcons.tsx",
  "dashboard/ConversionsChart.tsx",
  "executive-overview/ExecutiveSections.tsx",
  "member/MemberScoring.tsx",
]);

type BoardHeader = {
  icon: FrameIconName;
  /** The board file whose page head draws it; the test reads the tile there. */
  board: string;
  /**
   * The board draws a variant of the icon, not its exact path, and the header
   * keeps the icon until an open founder question decides.
   */
  variant?: string;
};

/**
 * Headers an approved board in docs/design/admin-redesign/canvas/project draws,
 * by H1: the board's header icon wins over the menu line. The test reads each
 * board's own tile, so a line here cannot claim a picture its board does not
 * draw.
 */
const BOARD_HEADER_ICONS: Readonly<Record<string, BoardHeader>> = {
  // Missing.dc.html (tab 5): the magnifier with a minus on a warning tile.
  "Missing conversions": { icon: "searchMinus", board: "Missing.dc.html" },
  // Fee.dc.html (tab 8): the receipt; the menu line draws a tag.
  "Fee structure": { icon: "receipt", board: "Fee.dc.html" },
  // Rewards.dc.html (tab 4): the gift on a plus tile; the menu line ("Give
  // rewards") draws coins.
  "Rewards and compensation": { icon: "gift", board: "Rewards.dc.html" },
  // Dashboard.dc.html (tab 7) draws a bar chart with centred bars (x 5, 12,
  // 19). Founder decision of 7 Nov 2026 (#5739 I2): that drawing is `chart`
  // everywhere, the menu line too.
  "Platform dashboard": { icon: "chart", board: "Dashboard.dc.html" },
  // Brands.dc.html (tab 6): the shop front, and the plus on Create brand.
  Brands: { icon: "store", board: "Brands.dc.html" },
  "Create brand": { icon: "plus", board: "Brands.dc.html" },
};

/** H1s that name their menu line in other words. */
const MENU_LINE_FOR_TITLE: Readonly<Record<string, string>> = {
  "Store orders": "Orders",
};

/**
 * Headers whose H1 is a record's name or a template, by file: they show the
 * menu line of the list they open from (a product's editor shows Products).
 */
const MENU_LINE_FOR_FILE: Readonly<Record<string, string>> = {
  "store-products/StoreProductEditor.tsx": "Products",
  "partner-apps/PartnerAppPage.tsx": "Partner apps",
  "markets/MarketCountryPage.tsx": "Markets",
  "create-brand/PendingReviewPage.tsx": "Brands",
  "brands/programPage/ProgramPage.tsx": "Brands",
  "brands/brandPage/BrandPage.tsx": "Brands",
};

/**
 * Headers with no board and no menu line, by H1: the profile menu's two pages,
 * outside the menu (#4354), which draws no icons. Each keeps the picture its
 * meaning has elsewhere in the frame.
 */
const HEADERS_OUTSIDE_THE_MENU: Readonly<Record<string, FrameIconName>> = {
  // One person, as on GoGoCash users and Admin users.
  Profile: "user",
  // The Settings section's picture on the rail.
  "Account settings": "sliders",
};

/**
 * Arrows, ticks and crosses typed as text. Such a glyph renders in a fallback
 * font (DM Sans has none), off the icon grid and outside the icon checks, so a
 * back arrow or a done mark is a FrameIcon. `→` and `×` are left out: they
 * read as words in sentences ("A → B", "1216 × 400 px").
 */
const ICON_GLYPHS = /[←↑↓✓✔✕✖✗✘]/gu;

/** The text marks a card or board itself draws as characters, by file. */
const CARD_TEXT_MARKS: Readonly<Record<string, string>> = {
  // None since #5739 I2: the step dots and the "Default" pill draw FrameIcon
  // `check` and `close` (founder decision of 7 Nov 2026).
};

/** Files whose lone "→" is a data separator the server sends, not a label. */
const ARROW_SEPARATOR_FILES = new Set(["refresh/refreshModel.ts"]);

/**
 * A forward arrow typed as the last thing a label says ("Open membership
 * admin →") or alone between two names. `A → B` inside a sentence stays: it
 * reads as the word "to".
 */
function typedForwardArrow(text: string): boolean {
  return /(^|\s)→\s*$/u.test(text);
}

type Node = {
  type: string;
  [key: string]: unknown;
};
type Attr = { name: string; value: Node | null };
type Found = { file: string; line: number; text: string };

function sourceFiles(dir = REDESIGN, ext = ".tsx"): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path, ext);
    return entry.name.endsWith(ext) &&
      !entry.name.endsWith(`.test${ext}`) &&
      !entry.name.endsWith(".d.ts")
      ? [path]
      : [];
  });
}

function walk(node: unknown, visit: (n: Node) => void) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  const n = node as Node;
  if (typeof n.type === "string") visit(n);
  for (const [key, value] of Object.entries(n)) {
    if (key === "parent" || key === "loc" || key === "range") continue;
    walk(value, visit);
  }
}

function jsxName(node: Node | undefined): string {
  if (!node) return "";
  if (node.type === "JSXIdentifier") return node.name as string;
  if (node.type === "JSXMemberExpression") {
    return `${jsxName(node.object as Node)}.${jsxName(node.property as Node)}`;
  }
  return "";
}

/** An element's tag: `button`, `FrameIcon`, `Icons.Close`. */
function tagOf(element: Node): string {
  return jsxName((element.openingElement as Node).name as Node);
}

function attributes(element: Node): { attrs: Attr[]; spread: boolean } {
  const opening = element.openingElement as Node;
  const list = (opening.attributes as Node[]) ?? [];
  return {
    attrs: list
      .filter((a) => a.type === "JSXAttribute")
      .map((a) => ({
        name: jsxName(a.name as Node),
        value: (a.value as Node | null) ?? null,
      })),
    spread: list.some((a) => a.type === "JSXSpreadAttribute"),
  };
}

/** A string an attribute holds: `"x"`, `{"x"}` or `{X}` with `const X = "x"`. */
function stringValue(
  value: Node | null,
  constants: ReadonlyMap<string, string>,
): string | null {
  if (!value) return null;
  if (value.type === "Literal" && typeof value.value === "string") {
    return value.value;
  }
  if (value.type === "JSXExpressionContainer") {
    const inner = value.expression as Node;
    if (inner.type === "Literal" && typeof inner.value === "string") {
      return inner.value;
    }
    if (inner.type === "Identifier") {
      return constants.get(inner.name as string) ?? null;
    }
    if (inner.type === "TemplateLiteral") {
      const quasis = inner.quasis as Node[];
      return ((quasis[0]?.value as { cooked: string })?.cooked ?? "") + "…";
    }
  }
  return null;
}

/** String constants a file declares, or imports from a sibling module. */
function fileConstants(ast: Node, file: string): Map<string, string> {
  const constants = new Map<string, string>();
  walk(ast, (n) => {
    if (n.type !== "VariableDeclarator") return;
    const id = n.id as Node;
    const init = n.init as Node | null;
    if (id.type === "Identifier" && init?.type === "Literal") {
      if (typeof init.value === "string") {
        constants.set(id.name as string, init.value);
      }
    }
  });
  for (const statement of (ast.body as Node[]) ?? []) {
    if (statement.type !== "ImportDeclaration") continue;
    const from = (statement.source as Node).value as string;
    if (!from.startsWith(".")) continue;
    const base = resolve(dirname(file), from);
    const target = [`${base}.ts`, `${base}.tsx`].find((p) => existsSync(p));
    if (!target) continue;
    const text = readFileSync(target, "utf8");
    for (const spec of (statement.specifiers as Node[]) ?? []) {
      if (spec.type !== "ImportSpecifier") continue;
      const imported = (spec.imported as Node).name as string;
      const found = new RegExp(
        `export const ${imported}\\s*=\\s*"([^"]+)"`,
      ).exec(text);
      if (found) constants.set((spec.local as Node).name as string, found[1]);
    }
  }
  return constants;
}

const ICON_ELEMENT = /(^|\.)(FrameIcon|DashboardIcon|svg|\w+Icon)$/;

/** True when a JSX child is an icon, or a condition that picks between icons. */
function isIconChild(child: Node): boolean {
  if (child.type === "JSXElement") {
    return ICON_ELEMENT.test(tagOf(child));
  }
  if (child.type === "JSXExpressionContainer") {
    const inner = child.expression as Node;
    if (inner.type === "ConditionalExpression") {
      return [inner.consequent, inner.alternate].every((b) =>
        isIconChild({ type: "JSXExpressionContainer", expression: b }),
      );
    }
    if (inner.type === "LogicalExpression") {
      return isIconChild({
        type: "JSXExpressionContainer",
        expression: inner.right,
      });
    }
    if (inner.type === "JSXElement") return isIconChild(inner);
  }
  return false;
}

function isBlank(child: Node): boolean {
  if (child.type === "JSXText") return !(child.value as string).trim();
  return (
    child.type === "JSXExpressionContainer" &&
    (child.expression as Node).type === "JSXEmptyExpression"
  );
}

type Scanned = { file: string; ast: Node; constants: Map<string, string> };

const SCANNED: Scanned[] = sourceFiles().map((path) => {
  const source = readFileSync(path, "utf8");
  const ast = parse(source, {
    jsx: true,
    loc: true,
    range: true,
    sourceType: "module",
    ecmaVersion: "latest",
  }) as unknown as Node;
  return {
    file: relative(REDESIGN, path),
    ast,
    constants: fileConstants(ast, path),
  };
});

const lineOf = (n: Node) =>
  (n.loc as { start: { line: number } } | undefined)?.start.line ?? 0;

function elements(
  name: (tag: string) => boolean,
): Array<Scanned & { el: Node }> {
  const out: Array<Scanned & { el: Node }> = [];
  for (const scanned of SCANNED) {
    walk(scanned.ast, (n) => {
      if (n.type === "JSXElement" && name(tagOf(n))) {
        out.push({ ...scanned, el: n });
      }
    });
  }
  return out;
}

const MENU_ICONS = new Map(
  FRAME_SECTIONS.flatMap((section) =>
    section.groups.flatMap((group) =>
      group.items.map((item) => [item.label, item.icon] as const),
    ),
  ),
);

/** The icon-only buttons and links in one parsed file that have no accessible name. */
function unnamedIconOnly(ast: Node): Array<{ line: number; text: string }> {
  const found: Array<{ line: number; text: string }> = [];
  walk(ast, (n) => {
    if (n.type !== "JSXElement") return;
    const tag = tagOf(n);
    if (!["button", "a", "Link"].includes(tag)) return;
    const children = ((n.children as Node[]) ?? []).filter((c) => !isBlank(c));
    if (children.length === 0 || !children.every(isIconChild)) return;
    const { attrs, spread } = attributes(n);
    const named = attrs.some(
      (a) => a.name === "aria-label" || a.name === "aria-labelledby",
    );
    if (!named) {
      found.push({
        line: lineOf(n),
        text: `<${tag}>${spread ? " (spread props)" : ""}`,
      });
    }
  });
  return found;
}

describe("icon sweep of src/redesign (#5739 I1)", () => {
  it("given every source file > then the sweep parsed them all", () => {
    expect(SCANNED.length).toBeGreaterThan(300);
  });

  it("given an icon-only button or link > then it has an accessible name", () => {
    const found = SCANNED.flatMap(({ file, ast }) =>
      unnamedIconOnly(ast).map((hit) => `${file}:${hit.line} ${hit.text}`),
    );
    expect(found).toEqual([]);
  });

  it("given the sweep's own reading > then it finds an icon-only button with no name, and passes one with a name", () => {
    const check = (code: string) =>
      unnamedIconOnly(
        parse(code, { jsx: true, loc: true, range: true }) as unknown as Node,
      ).map((hit) => hit.text);
    expect(
      check(`<button onClick={f}><FrameIcon name="close" /></button>`),
    ).toEqual(["<button>"]);
    expect(
      check(
        `<Link href="/">{open ? <FrameIcon name="eye" /> : <EyeIcon />}</Link>`,
      ),
    ).toEqual(["<Link>"]);
    expect(
      check(`<button aria-label="Close"><FrameIcon name="close" /></button>`),
    ).toEqual([]);
    expect(
      check(`<button><FrameIcon name="plus" /> Add brand</button>`),
    ).toEqual([]);
  });

  it("given a raw <svg> > then it sits only in the icon sets and the charts, hidden or named", () => {
    const offenders: Found[] = [];
    for (const { file, el } of elements((tag) => tag === "svg")) {
      const { attrs } = attributes(el);
      const value = (name: string) =>
        stringValue(
          attrs.find((a) => a.name === name)?.value ?? null,
          new Map(),
        );
      const hidden = value("aria-hidden") === "true";
      const named =
        value("role") === "img" && attrs.some((a) => a.name === "aria-label");
      if (!RAW_SVG_FILES.has(file) || !(hidden || named)) {
        offenders.push({ file, line: lineOf(el), text: "<svg>" });
      }
    }
    expect(offenders).toEqual([]);
  });

  it("given a page header > then it shows its own board's header icon, else its menu line's icon", () => {
    const wrong: string[] = [];
    const unread: string[] = [];
    let checked = 0;
    for (const { file, el, constants } of elements(
      (tag) => tag === "PageHeader",
    )) {
      const { attrs } = attributes(el);
      const title = stringValue(
        attrs.find((a) => a.name === "title")?.value ?? null,
        constants,
      );
      const icon = stringValue(
        attrs.find((a) => a.name === "icon")?.value ?? null,
        new Map(),
      );
      const expected = title
        ? (BOARD_HEADER_ICONS[title]?.icon ??
          MENU_ICONS.get(MENU_LINE_FOR_TITLE[title] ?? title) ??
          HEADERS_OUTSIDE_THE_MENU[title] ??
          MENU_ICONS.get(MENU_LINE_FOR_FILE[file] ?? ""))
        : MENU_ICONS.get(MENU_LINE_FOR_FILE[file] ?? "");
      if (!icon || !expected) {
        // Listed, never skipped: every header resolves to one picture, or the
        // test fails and names it.
        unread.push(
          `${file}:${lineOf(el)} "${title ?? "(not a fixed string)"}" draws ${icon ?? "(not a fixed name)"}`,
        );
        continue;
      }
      checked += 1;
      if (icon !== expected) {
        wrong.push(
          `${file}:${lineOf(el)} "${title}" draws ${icon}, wants ${expected}`,
        );
      }
    }
    expect(wrong).toEqual([]);
    expect(unread).toEqual([]);
    // Every header was read: a sweep that matched nothing would pass too.
    expect(checked).toBeGreaterThan(90);
  });

  it("given the header rule's own lists > then each line still names a real header and menu line", () => {
    const headers = elements((tag) => tag === "PageHeader");
    const files = new Set(headers.map(({ file }) => file));
    const titles = new Set(
      headers.map(({ el, constants }) =>
        stringValue(
          attributes(el).attrs.find((a) => a.name === "title")?.value ?? null,
          constants,
        ),
      ),
    );
    for (const [file, line] of Object.entries(MENU_LINE_FOR_FILE)) {
      expect(files, file).toContain(file);
      expect(MENU_ICONS.has(line), `${file} → ${line}`).toBe(true);
    }
    for (const title of Object.keys(HEADERS_OUTSIDE_THE_MENU)) {
      expect(titles, title).toContain(title);
      expect(MENU_ICONS.has(title), `${title} has a menu line`).toBe(false);
    }
  });

  it("given a header the rule says its board draws > then that board's own tile draws that picture", () => {
    for (const [title, { icon, board, variant }] of Object.entries(
      BOARD_HEADER_ICONS,
    )) {
      const drawn = boardHeaderPath(board, title);
      if (variant) {
        // A recorded variant must still be what the board draws, and still
        // differ from the icon: either changing ends the open question.
        expect(drawn, `${board} "${title}"`).toBe(variant);
        expect(drawn, `${board} "${title}"`).not.toBe(FRAME_ICON_PATHS[icon]);
      } else {
        expect(drawn, `${board} "${title}"`).toBe(FRAME_ICON_PATHS[icon]);
      }
    }
  });

  it("given the board reader > then it reads a written-out tile and a tile from a header object", () => {
    // Written out before the H1, and from data (`icon: I.store … title`).
    expect(boardHeaderPath("Missing.dc.html", "Missing conversions")).toBe(
      FRAME_ICON_PATHS.searchMinus,
    );
    expect(boardHeaderPath("Brands.dc.html", "Brands")).toBe(
      FRAME_ICON_PATHS.store,
    );
    expect(() => boardHeaderPath("Brands.dc.html", "No such page")).toThrow(
      /no page head/,
    );
  });

  it("given the board and menu icons the header rule reads > then each is a real icon name", () => {
    for (const icon of [
      ...Object.values(BOARD_HEADER_ICONS).map((entry) => entry.icon),
      ...MENU_ICONS.values(),
    ]) {
      expect(Object.keys(FRAME_ICON_PATHS)).toContain(icon);
    }
  });

  it("given a More actions button > then it draws the dots, never the menu lines", () => {
    const wrong: string[] = [];
    for (const { file, el } of elements((tag) => tag === "IconButton")) {
      const { attrs } = attributes(el);
      const label = attrs.find((a) => a.name === "label")?.value ?? null;
      const icon = stringValue(
        attrs.find((a) => a.name === "icon")?.value ?? null,
        new Map(),
      );
      const text = stringValue(label, new Map()) ?? "";
      if (/^More\b/.test(text) && icon !== "more") {
        wrong.push(`${file}:${lineOf(el)} "${text}" draws ${icon}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("given text in a redesign source file > then no arrow, tick or cross stands in for an icon, except a card's own marks", () => {
    const found = new Map<string, Set<string>>();
    const sources = [
      ...SCANNED.map(({ file, ast }) => ({ file, ast })),
      ...sourceFiles(REDESIGN, ".ts").map((path) => ({
        file: relative(REDESIGN, path),
        ast: parse(readFileSync(path, "utf8"), {
          loc: true,
          range: true,
          sourceType: "module",
          ecmaVersion: "latest",
        }) as unknown as Node,
      })),
    ];
    for (const { file, ast } of sources) {
      walk(ast, (n) => {
        const text =
          n.type === "JSXText" ||
          (n.type === "Literal" && typeof n.value === "string")
            ? (n.value as string)
            : n.type === "TemplateElement"
              ? (n.value as { cooked: string | null }).cooked
              : null;
        for (const [glyph] of text?.matchAll(ICON_GLYPHS) ?? []) {
          found.set(file, (found.get(file) ?? new Set()).add(glyph));
        }
      });
    }
    const drawn = Object.fromEntries(
      [...found].map(([file, glyphs]) => [file, [...glyphs].sort().join("")]),
    );
    const allowed = Object.fromEntries(
      Object.entries(CARD_TEXT_MARKS).map(([file, glyphs]) => [
        file,
        [...glyphs].sort().join(""),
      ]),
    );
    // Equal both ways: a new glyph fails, and so does a mark the list keeps
    // after its card stops drawing it.
    expect(drawn).toEqual(allowed);
  });

  it("given the forward-arrow reading > then it flags a trailing or lone arrow and passes one inside a sentence", () => {
    expect(typedForwardArrow("Open membership admin →")).toBe(true);
    expect(typedForwardArrow("→")).toBe(true);
    expect(typedForwardArrow("  →  ")).toBe(true);
    expect(typedForwardArrow("Before → after")).toBe(false);
    expect(typedForwardArrow("pending→approved")).toBe(false);
  });

  it("given text in a redesign source file > then no forward arrow ends a label or stands alone", () => {
    const found: string[] = [];
    const sources = [
      ...SCANNED.map(({ file, ast }) => ({ file, ast })),
      ...sourceFiles(REDESIGN, ".ts").map((path) => ({
        file: relative(REDESIGN, path),
        ast: parse(readFileSync(path, "utf8"), {
          loc: true,
          range: true,
          sourceType: "module",
          ecmaVersion: "latest",
        }) as unknown as Node,
      })),
    ];
    for (const { file, ast } of sources) {
      walk(ast, (n) => {
        if (n.type === "TemplateLiteral") {
          // Only the tail: "A → ${b}" is a sentence, "${a} →" is a label.
          const quasis = n.quasis as Node[];
          const tail = (quasis[quasis.length - 1].value as { cooked: string })
            .cooked;
          if (typedForwardArrow(tail)) found.push(`${file}:${lineOf(n)}`);
          return;
        }
        const text =
          n.type === "JSXText" ||
          (n.type === "Literal" && typeof n.value === "string")
            ? (n.value as string)
            : null;
        if (
          text !== null &&
          !ARROW_SEPARATOR_FILES.has(file) &&
          typedForwardArrow(text)
        ) {
          found.push(`${file}:${lineOf(n)} ${JSON.stringify(text.trim())}`);
        }
      });
    }
    expect(found).toEqual([]);
  });

  it("given docs/design/icon-names.md > then every admin name it lists is a FrameIcon name", () => {
    const rows = readFileSync(ICON_NAMES_DOC, "utf8")
      .split("\n")
      .filter(
        (line) => /^\| [A-Z]/.test(line) && !line.startsWith("| Concept"),
      );
    expect(rows.length).toBeGreaterThan(5);
    for (const row of rows) {
      const admin = row.split("|")[4] ?? "";
      for (const [, name] of admin.matchAll(/`(\w+)`/g)) {
        expect(Object.keys(FRAME_ICON_PATHS), row).toContain(name);
      }
    }
  });
});
