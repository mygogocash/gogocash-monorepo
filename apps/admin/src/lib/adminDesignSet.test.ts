import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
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
