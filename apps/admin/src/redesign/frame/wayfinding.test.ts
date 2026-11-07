import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import {
  FRAME_SECTIONS,
  accountPageTrail,
  frameBreadcrumbTrail,
  frameLabel,
  resolveFrameLocation,
} from "./frameNav";

describe("one label source (#5705 P2-12)", () => {
  /** Words a sentence-case label keeps in capitals: product and brand names. */
  const PROPER = new Set([
    "GoGoCash",
    "MyCashback",
    "GoGoPass",
    "Impact",
    "Admin",
  ]);

  function labels(): string[] {
    return FRAME_SECTIONS.flatMap((section) => [
      section.label,
      ...section.groups.flatMap((group) => [
        ...(group.title ? [group.title] : []),
        ...group.items.map((item) => item.label),
      ]),
    ]);
  }

  it("every menu label, group and section is sentence case", () => {
    const bad = labels().filter((label) =>
      label
        .split(" ")
        .slice(1)
        .some((word) => /^[A-Z]/.test(word) && !PROPER.has(word)),
    );
    expect(bad).toEqual([]);
  });

  it("the product names keep one spelling in every label", () => {
    const all = labels().join(" | ");
    expect(all).not.toMatch(/MyCashBack|Mycashback|Gogocash|GoGoCash [A-Z]/);
  });

  it("frameLabel gives the item's label for its path, and throws for a path with no item", () => {
    expect(frameLabel("/withdraw")).toBe("Withdraw requests");
    expect(frameLabel("/users")).toBe("GoGoCash users");
    expect(frameLabel("/users/mycashback")).toBe("MyCashback users");
    expect(() => frameLabel("/nowhere")).toThrow(/nowhere/);
  });
});

describe("a trail never says the same thing twice (#5705 P2-13)", () => {
  it("given the brands list > then Brands once", () => {
    expect(
      frameBreadcrumbTrail(resolveFrameLocation(FRAME_SECTIONS, "/brands", "")),
    ).toEqual(["Brands"]);
  });

  it("given a brand page > then Brands once, ready for the brand's name", () => {
    expect(
      frameBreadcrumbTrail(
        resolveFrameLocation(FRAME_SECTIONS, "/brands/abc", ""),
      ),
    ).toEqual(["Brands"]);
  });

  it("given the quest list > then Quest › Quest list, not Quest › Quests › Quest list", () => {
    expect(
      frameBreadcrumbTrail(resolveFrameLocation(FRAME_SECTIONS, "/quest", "")),
    ).toEqual(["Quest", "Quest list"]);
  });

  it("no menu page's trail repeats a crumb, ignoring case and a plural s", () => {
    const stem = (text: string) => text.toLowerCase().replace(/s$/, "");
    const repeats: string[] = [];
    for (const section of FRAME_SECTIONS) {
      for (const group of section.groups) {
        for (const item of group.items) {
          const trail = frameBreadcrumbTrail({ section, group, item });
          trail.forEach((crumb, i) => {
            if (i > 0 && stem(crumb) === stem(trail[i - 1])) {
              repeats.push(trail.join(" > "));
            }
          });
        }
      }
    }
    expect(repeats).toEqual([]);
  });
});

describe("accountPageTrail (#5705 P2-13)", () => {
  it("names the two account pages the profile menu opens", () => {
    expect(accountPageTrail("/account-settings")).toEqual([
      "Account",
      "Account settings",
    ]);
    expect(accountPageTrail("/profile")).toEqual(["Account", "Profile"]);
  });

  it("gives nothing for any other path", () => {
    expect(accountPageTrail("/withdraw")).toBeNull();
    expect(accountPageTrail("/403")).toBeNull();
  });
});

describe("one spelling for the names the headings, menu and breadcrumb share (#5705 P2-12)", () => {
  const SRC = join(process.cwd(), "src");

  function sources(dir: string, found: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) sources(full, found);
      else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) {
        found.push(full);
      }
    }
    return found;
  }

  /** Drifted spellings, each with the one spelling it should have. */
  const DRIFT: readonly [RegExp, string][] = [
    [/"[^"\n]*MyCashBack[^"\n]*"/, "MyCashback"],
    [/"[^"\n]*\bGoGoCash Users\b[^"\n]*"/, "GoGoCash users"],
    [/"[^"\n]*\bSuper admin\b[^"\n]*"/, "Super Admin"],
  ];

  it("no string literal in the admin uses a drifted spelling", () => {
    const found: string[] = [];
    for (const file of [
      ...sources(join(SRC, "redesign")),
      ...sources(join(SRC, "app")),
      ...sources(join(SRC, "layout")),
      ...sources(join(SRC, "lib/rbac")),
    ]) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
        for (const [pattern, spelling] of DRIFT) {
          if (pattern.test(line)) {
            found.push(
              `${relative(SRC, file)}:${i + 1} should read "${spelling}"`,
            );
          }
        }
      });
    }
    expect(found).toEqual([]);
  });
});
