import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  REDESIGN_DIR,
  REDESIGN_TEXT_COLORS,
  REDESIGN_TEXT_SIZES,
} from "../../scripts/design-set.mjs";
import {
  ADMIN_REDESIGN_DIR,
  ADMIN_REDESIGN_TEXT_COLORS,
  ADMIN_REDESIGN_TEXT_SIZES,
  ADMIN_STATUS_TAG_COLORS,
  ADMIN_TEXT_COLORS,
  ADMIN_TEXT_ROLES,
  type AdminTextRole,
} from "./adminDesignSet";

const globals = () =>
  readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");

// Owner, 2026-09-06: the eight roles, in their words, with the sizes they gave.
const OWNER_SIZES: Array<[AdminTextRole, number]> = [
  ["hero", 36],
  ["pageDescription", 16],
  ["mainHeader", 24],
  ["mainDescription", 16],
  ["mediumHeader", 18],
  ["mediumDescription", 14],
  ["smallHeader", 14],
  ["smallDescription", 11],
];

describe("admin text roles", () => {
  it("given the set > then it is exactly the eight roles the owner named", () => {
    expect(Object.keys(ADMIN_TEXT_ROLES)).toEqual(
      OWNER_SIZES.map(([role]) => role),
    );
  });

  it("given each role > then it carries the size the owner asked for", () => {
    for (const [role, px] of OWNER_SIZES) {
      expect(ADMIN_TEXT_ROLES[role].px, role).toBe(px);
    }
  });

  it("given each role > then its class is a real one, defined in the stylesheet", () => {
    const css = globals();
    for (const [role] of OWNER_SIZES) {
      const { className, px, lineHeight } = ADMIN_TEXT_ROLES[role];
      const token = className.replace(/^text-/, "");
      expect(css, `${role} size`).toContain(`--text-${token}: ${px}px;`);
      expect(css, `${role} line height`).toContain(
        `--text-${token}--line-height: ${lineHeight}px;`,
      );
    }
  });

  it("given the roles > then no two share a class name", () => {
    const classes = Object.values(ADMIN_TEXT_ROLES).map((r) => r.className);
    expect(new Set(classes).size).toBe(classes.length);
  });
});

describe("admin text colours", () => {
  it("given the set > then it is exactly the five meanings the owner named", () => {
    expect(Object.keys(ADMIN_TEXT_COLORS)).toEqual([
      "neutral",
      "wrong",
      "brand",
      "warning",
      "worked",
    ]);
  });

  it("given each meaning > then it holds exactly the shades the owner picked", () => {
    expect(ADMIN_TEXT_COLORS.neutral).toEqual([
      "white",
      "gray-300",
      "gray-400",
      "gray-600",
      "gray-800",
      "gray-900",
    ]);
    expect(ADMIN_TEXT_COLORS.wrong).toEqual([
      "red-300",
      "red-500",
      "red-600",
      "red-700",
      "red-800",
    ]);
    expect(ADMIN_TEXT_COLORS.brand).toEqual([
      "brand-300",
      "brand-400",
      "brand-500",
      "brand-700",
      "brand-900",
    ]);
    expect(ADMIN_TEXT_COLORS.warning).toEqual([
      "amber-600",
      "amber-700",
      "warning-800",
      "amber-950",
      "orange-800",
    ]);
    expect(ADMIN_TEXT_COLORS.worked).toEqual([
      "success-600",
      "green-700",
      "green-800",
      "emerald-900",
    ]);
  });

  it("given the whole set > then it is twenty-five colours and no repeats", () => {
    const all = Object.values(ADMIN_TEXT_COLORS).flat();
    expect(all).toHaveLength(25);
    expect(new Set(all).size).toBe(25);
  });

  it("given a project-defined shade > then the stylesheet really defines it", () => {
    // white and Tailwind's own families come from the framework; these four are ours.
    const css = globals();
    for (const shade of [
      "brand-300",
      "brand-500",
      "warning-800",
      "success-600",
    ]) {
      expect(css, shade).toContain(`--color-${shade}:`);
    }
  });
});

describe("admin status tag exception", () => {
  it("given the status tag > then its own colours are kept, as the owner asked", () => {
    const badge = readFileSync(
      resolve(process.cwd(), "src/components/ui/badge/Badge.tsx"),
      "utf8",
    );
    const used = [
      ...new Set(
        (badge.match(/(?<=\btext-)[a-z-]+-[0-9]+/g) ?? []).map(String),
      ),
    ].sort();

    expect([...ADMIN_STATUS_TAG_COLORS].sort()).toEqual(used);
  });
});

// The redesign guide's type styles, one size per name. Weights are not sizes:
// body-strong, label and caption-strong are body and caption in a heavier
// font-* class, so they have no entry of their own.
// Source: docs/design/admin-redesign/canvas/project/ds/ggcadmin/tokens.json.
const GUIDE_SIZES: Array<[className: string, px: number, lineHeight: number]> =
  [
    ["text-ggc-page-title", 28, 36],
    ["text-ggc-section-title", 20, 28],
    ["text-ggc-card-title", 16, 24],
    ["text-ggc-body", 14, 20],
    ["text-ggc-caption", 12, 16],
    ["text-ggc-stat-large", 28, 36],
    ["text-ggc-stat", 20, 28],
    ["text-ggc-id", 12, 16],
    ["text-ggc-id-body", 14, 20],
    // The small control's text: 32px buttons in table rows, pagers and
    // attention rows (our guide's Button card, owner, 24 Oct 2026).
    ["text-ggc-control-sm", 13, 18],
  ];

describe("admin redesign exception", () => {
  it("given the linter's copy > then it matches the file developers read", () => {
    expect(REDESIGN_DIR).toBe(ADMIN_REDESIGN_DIR);
    expect([...REDESIGN_TEXT_SIZES]).toEqual([...ADMIN_REDESIGN_TEXT_SIZES]);
    expect([...REDESIGN_TEXT_COLORS]).toEqual([...ADMIN_REDESIGN_TEXT_COLORS]);
  });

  it("given the folder > then it is the one the redesign lives in", () => {
    expect(ADMIN_REDESIGN_DIR).toBe("src/redesign/");
  });

  it("given the guide's sizes > then they are exactly its type styles, one per name", () => {
    expect([...ADMIN_REDESIGN_TEXT_SIZES]).toEqual(
      GUIDE_SIZES.map(([className]) => className),
    );
  });

  it("given each guide size > then the stylesheet defines it with its line height", () => {
    const css = globals();
    for (const [className, px, lineHeight] of GUIDE_SIZES) {
      const token = className.replace(/^text-/, "");
      expect(css, `${className} size`).toContain(`--text-${token}: ${px}px;`);
      expect(css, `${className} line height`).toContain(
        `--text-${token}--line-height: ${lineHeight}px;`,
      );
    }
  });

  it("given the redesign font > then it is declared inline, so it resolves on the element where next/font sets the face", () => {
    const css = globals();
    const inline = /@theme inline\s*{([^}]*)}/.exec(css)?.[1] ?? "";
    expect(inline).toMatch(/--font-ggc:\s*var\(--font-ggc-face\)/);
    // Not in the plain @theme too: there it resolves on :root, where the
    // face's variable does not exist, and the pages fall back to Outfit.
    const plain = css.replace(/@theme inline\s*{[^}]*}/g, "");
    expect(plain).not.toMatch(/--font-ggc:/);
  });

  it("given the guide's colours > then all forty-one are registered, no repeats", () => {
    expect(ADMIN_REDESIGN_TEXT_COLORS).toHaveLength(41);
    expect(new Set(ADMIN_REDESIGN_TEXT_COLORS).size).toBe(41);
    for (const color of ADMIN_REDESIGN_TEXT_COLORS) {
      expect(color, color).toMatch(/^ggc-[a-z]+(?:-[a-z]+)*$/);
    }
  });

  it("given each guide colour > then the stylesheet defines it", () => {
    const css = globals();
    for (const color of ADMIN_REDESIGN_TEXT_COLORS) {
      expect(css, color).toContain(`--color-${color}:`);
    }
  });

  it("given the guide > then the stylesheet carries its LIGHT values (dark is parked)", () => {
    const css = globals();
    expect(css).toContain("--color-ggc-page: #f4f6f5;");
    expect(css).toContain("--color-ggc-ink: #1f2421;");
    expect(css).toContain("--color-ggc-accent: #00805f;");
    expect(css).toContain("--color-ggc-accent-soft: #e7f6f0;");
  });

  it("given a guide name > then it is never both a size and a colour", () => {
    const sizes = ADMIN_REDESIGN_TEXT_SIZES.map((c) => c.replace(/^text-/, ""));
    for (const color of ADMIN_REDESIGN_TEXT_COLORS) {
      expect(sizes, color).not.toContain(color);
    }
  });

  it("given the guide > then none of it overlaps the owner's set", () => {
    const ownerClasses = Object.values(ADMIN_TEXT_ROLES).map(
      (r) => r.className,
    );
    const ownerColors: readonly string[] =
      Object.values(ADMIN_TEXT_COLORS).flat();
    for (const size of ADMIN_REDESIGN_TEXT_SIZES) {
      expect(ownerClasses, size).not.toContain(size);
    }
    for (const color of ADMIN_REDESIGN_TEXT_COLORS) {
      expect(ownerColors, color).not.toContain(color);
    }
  });
});
