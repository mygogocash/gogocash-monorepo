/**
 * #5708 S20: the "Widths and themes" guide page and the agent-contract concept
 * match the code. The card's own text said the width harness runs at four
 * widths while the code runs six, so every number, command and file a page
 * names is tied to the code here:
 *
 * - a figure the code derives (the harness widths, the axe widths, the
 *   breakpoints) is built from the code and must appear in the page as built;
 * - a figure that is a literal in one file (the 1440px column break, the 440px
 *   panel) is a row in `FACTS`: the phrase the page uses, the file, and the
 *   pattern that file must still hold;
 * - every `npm run` script a page names exists, and every file it names in
 *   code font exists.
 *
 * `toolPageMap.doc.test.ts` does the same for the WebMCP tool-to-page map.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { THEME_INIT_SCRIPT } from "@/lib/themeInitScript";

import {
  AXE_VIEWPORTS,
  AXE_WCAG_21_A_AA_TAGS,
} from "../../e2e/width-harness/axe";
import {
  WIDTH_HARNESS_PROJECTS,
  WIDTH_HARNESS_VIEWPORTS,
} from "../../e2e/width-harness/model";

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);

const WIDTHS_DOC = "docs/design/admin-redesign/guide/widths-and-themes.md";
const CONTRACT_DOC = "knowledge/admin/agent-contract.md";

/** The page's text, or null while the page does not exist. */
function readIfThere(path: string): string | null {
  const file = resolve(REPO_ROOT, path);
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

const read = (path: string) => readFileSync(resolve(REPO_ROOT, path), "utf8");

const widths = readIfThere(WIDTHS_DOC);
const contract = readIfThere(CONTRACT_DOC);

/** `a, b and c`, as the pages write a list of figures. */
function list(items: readonly (string | number)[]): string {
  return items.length < 2
    ? items.join("")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

const GLOBALS = read("apps/admin/src/app/globals.css");

/** The breakpoints the pages name, with the values `globals.css` sets. */
const BREAKPOINTS = ["sm", "md", "lg", "xl", "2xl"].map((name) => {
  const match = new RegExp(`--breakpoint-${name}: (\\d+)px;`).exec(GLOBALS);
  expect(match, `globals.css sets --breakpoint-${name}`).toBeTruthy();
  return `\`${name}\` ${match?.[1]}`;
});

/** One literal in the code that the widths page states, and where it lives. */
type Fact = readonly [
  what: string,
  phrase: string,
  file: string,
  pattern: RegExp,
];

const SRC = "apps/admin/src";
const FACTS: readonly Fact[] = [
  [
    "the top bar is one row below 640px",
    "Below 640px",
    `${SRC}/redesign/frame/phoneWindow.ts`,
    /\(max-width: 639px\)/,
  ],
  [
    "the bottom dock is drawn below 768px only",
    "Below 768px",
    `${SRC}/redesign/frame/FrameDock.tsx`,
    /\bmd:hidden\b/,
  ],
  [
    "a dock button is at least 48px tall",
    "48px",
    `${SRC}/redesign/frame/FrameDock.tsx`,
    /\bmin-h-12\b/,
  ],
  [
    "the dock's height is published for everything fixed to the bottom",
    "`--admin-dock-height`",
    `${SRC}/redesign/frame/AdminFrame.tsx`,
    /--admin-dock-height/,
  ],
  [
    "the rail alone is drawn from 768 to 1023px",
    "768 to 1023px",
    `${SRC}/redesign/frame/AdminFrame.tsx`,
    /\bmd:flex lg:hidden\b/,
  ],
  [
    "the rail and the section menu are drawn from 1024px",
    "1024px and up",
    `${SRC}/redesign/frame/AdminFrame.tsx`,
    /\bhidden h-dvh lg:flex\b/,
  ],
  [
    "a side panel fills the window below 768px",
    "full-screen sheet",
    `${SRC}/redesign/ui/DetailPanelDock.tsx`,
    /max-md:fixed max-md:inset-0/,
  ],
  [
    "the sheet's way back is named Back to the list",
    "Back to the list",
    `${SRC}/redesign/ui/DetailPanelSheet.tsx`,
    /aria-label="Back to the list"/,
  ],
  [
    "a low-priority column is hidden below 1440px",
    "Below 1440px",
    `${SRC}/redesign/ui/DataTable.tsx`,
    /max-\[1440px\]:hidden/,
  ],
  [
    "an open docked panel keeps its strip clear from 1760px",
    "1760px and up",
    `${SRC}/redesign/frame/frameNav.ts`,
    /min-\[1760px\]/,
  ],
  [
    "the side panel is 440px wide",
    "440px",
    `${SRC}/app/globals.css`,
    /--spacing-ggc-panel-width: 440px;/,
  ],
  [
    "a reading page stops at 1040px",
    "1040px",
    `${SRC}/redesign/ui/PageContainer.tsx`,
    /max-w-\[1040px\]/,
  ],
  [
    "the day and night switch is a 44px button",
    "44px",
    `${SRC}/redesign/frame/FrameThemeSwitch.tsx`,
    /\bh-11 w-11\b/,
  ],
  [
    "the switch names what a press does",
    "Switch to dark mode",
    `${SRC}/redesign/frame/FrameThemeSwitch.tsx`,
    /"Switch to dark mode"/,
  ],
  [
    "the switch names what a press does, in dark",
    "Switch to light mode",
    `${SRC}/redesign/frame/FrameThemeSwitch.tsx`,
    /"Switch to light mode"/,
  ],
  [
    "the saved choice is the `theme` key in localStorage",
    "`theme`",
    `${SRC}/lib/themeStorage.ts`,
    /getItem\("theme"\)/,
  ],
  [
    "a press on the switch saves the choice",
    "saves",
    `${SRC}/context/ThemeContext.tsx`,
    /localStorage\.setItem\("theme", next\)/,
  ],
  [
    "Account settings shows the same theme in a group named Appearance",
    "Appearance",
    `${SRC}/redesign/account/AppearanceToggle.tsx`,
    /aria-label="Appearance"/,
  ],
  [
    "the dark variant reads the `dark` class on html, not the computer's media query",
    "`dark` class",
    `${SRC}/app/globals.css`,
    /@custom-variant dark \(&:where\(\.dark, \.dark \*\)\);/,
  ],
  [
    "the dim behind a dialog is ink in light",
    "`#1f2421`",
    `${SRC}/app/globals.css`,
    /--color-ggc-scrim: #1f2421;/,
  ],
  [
    "the dim behind a dialog is black in dark",
    "`#000000`",
    `${SRC}/app/globals.css`,
    /--color-ggc-scrim: #000000;/,
  ],
  [
    "a filled mint button keeps dark text in dark",
    "`#0b0f0d`",
    `${SRC}/app/globals.css`,
    /--color-ggc-on-accent: #0b0f0d;/,
  ],
];

describe("the Widths and themes guide page (#5708 S20)", () => {
  it("exists", () => {
    expect(widths, `${WIDTHS_DOC} exists`).not.toBeNull();
  });

  it("names the breakpoints as globals.css sets them", () => {
    expect(widths).toContain(`${list(BREAKPOINTS)} px`);
  });

  it("names the six widths the width harness runs at, in both themes", () => {
    const harness = list(WIDTH_HARNESS_VIEWPORTS.map((v) => v.width));
    expect(widths).toContain(`${harness} px`);
    expect(widths).toContain(`\`${WIDTH_HARNESS_PROJECTS[0]}\``);
    expect(widths).toContain(
      `\`${WIDTH_HARNESS_PROJECTS[WIDTH_HARNESS_PROJECTS.length - 1]}\``,
    );
  });

  it("names the widths the axe sweep runs at", () => {
    expect(widths).toContain(`${list(AXE_VIEWPORTS.map((v) => v.width))} px`);
  });

  it("says the saved choice is read before the computer's setting", () => {
    // The page says it in words; the first-paint script is where it happens.
    expect(widths).toContain("`THEME_INIT_SCRIPT`");
    expect(THEME_INIT_SCRIPT).toContain("localStorage.getItem('theme')");
    expect(THEME_INIT_SCRIPT).toContain("prefers-color-scheme:dark");
    expect(THEME_INIT_SCRIPT.indexOf("localStorage")).toBeLessThan(
      THEME_INIT_SCRIPT.indexOf("prefers-color-scheme"),
    );
  });

  it.each(FACTS)("%s", (_what, phrase, file, pattern) => {
    expect(widths, `the page says ${phrase}`).toContain(phrase);
    expect(read(file), `${file} holds ${pattern}`).toMatch(pattern);
  });
});

describe("the agent-contract concept (#5708 S20)", () => {
  it("exists", () => {
    expect(contract, `${CONTRACT_DOC} exists`).not.toBeNull();
  });

  it("names the axe tags and the widths the Playwright sweep runs", () => {
    for (const tag of AXE_WCAG_21_A_AA_TAGS) {
      expect(contract).toContain(`\`${tag}\``);
    }
    expect(contract).toContain(`${list(AXE_VIEWPORTS.map((v) => v.width))} px`);
  });
});

/** The text with fenced code blocks left out, as the link checker reads it. */
function prose(markdown: string): string {
  return markdown.replace(/^```[\s\S]*?^```/gm, "");
}

/** The roots a page's file reference is written against, most specific first. */
const FILE_ROOTS = [
  "",
  "apps/admin/",
  "apps/admin/src/",
  "apps/admin/src/redesign/",
];

describe.each([
  [WIDTHS_DOC, widths],
  [CONTRACT_DOC, contract],
])("%s names only scripts and files that exist", (_path, doc) => {
  it("names every `npm run` script it uses", () => {
    expect(doc).not.toBeNull();
    const scripts = (workspace: string | undefined) =>
      JSON.parse(
        read(workspace ? "apps/admin/package.json" : "package.json"),
      ) as { name: string; scripts: Record<string, string> };

    const used = [
      ...prose(doc ?? "").matchAll(/npm run ([\w:-]+)(?: -w ([\w-]+))?/g),
    ];
    expect(used.length).toBeGreaterThan(0);
    for (const [, script, workspace] of used) {
      const manifest = scripts(workspace);
      if (workspace) expect(manifest.name).toBe(workspace);
      expect(
        Object.keys(manifest.scripts),
        `${workspace ?? "the root"} has the script ${script}`,
      ).toContain(script);
    }
  });

  it("names only files that exist in code font", () => {
    expect(doc).not.toBeNull();
    const spans = [...prose(doc ?? "").matchAll(/`([^`]+)`/g)].map(
      (match) => match[1],
    );
    const files = spans.filter(
      (span) =>
        !/[\s*<>{}:]/.test(span) && /\.(ts|tsx|mjs|css|json|md)$/.test(span),
    );
    expect(files.length).toBeGreaterThan(0);
    const missing = files.filter(
      (file) =>
        !FILE_ROOTS.some((root) => existsSync(resolve(REPO_ROOT, root + file))),
    );
    expect(missing).toEqual([]);
  });
});
