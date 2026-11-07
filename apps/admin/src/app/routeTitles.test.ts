import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { describe, expect, it } from "vitest";

import { FRAME_SECTIONS } from "@/redesign/frame/frameNav";
import { HEADING_OVERRIDES } from "@/redesign/testing/pageTitles";

/**
 * #5705 P1-8: the title the server sends before the page draws. The redesigned
 * pages replace it with '<heading> | GoGoCash Admin' (frame/documentTitle.ts);
 * the classic pages and the first paint keep this one, so none may carry the
 * template's words and all end in the admin's name.
 */
const APP_DIR = __dirname;

function sourceFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, found);
    else if (/^(page|layout|not-found)\.tsx$/.test(entry.name)) {
      found.push(full);
    }
  }
  return found;
}

/** `metadata` objects only: a `title:` that is a string literal on a line of its own or inline. */
const TITLES = sourceFiles(APP_DIR).flatMap((file) => {
  const text = readFileSync(file, "utf8");
  return [
    ...text.matchAll(/metadata[^=]*=\s*\{[^}]*?\btitle:\s*"([^"]*)"/g),
  ].map((m) => ({
    file: relative(APP_DIR, file).split(sep).join("/"),
    title: m[1],
  }));
});

describe("route metadata titles", () => {
  it("finds the titles it judges", () => {
    expect(TITLES.length).toBeGreaterThan(50);
  });

  it("none carries the TailAdmin template's words", () => {
    expect(TITLES.filter((t) => /TailAdmin|Next\.js/i.test(t.title))).toEqual(
      [],
    );
  });

  it("every one ends with ' | GoGoCash Admin' (one casing)", () => {
    expect(
      TITLES.filter(
        (t) =>
          t.title !== "GoGoCash Admin" && // the root layout's fallback
          !t.title.endsWith(" | GoGoCash Admin"),
      ),
    ).toEqual([]);
  });

  it("every title's heading is sentence case (#5705 P2-12)", () => {
    const proper = new Set(["GoGoCash", "MyCashback", "GoGoPass", "Admin"]);
    const bad = TITLES.filter(({ title }) => {
      const heading = title.replace(/ \| GoGoCash Admin$/, "");
      return heading
        .split(" ")
        .slice(1)
        .some((word) => /^[A-Z]/.test(word) && !proper.has(word));
    }).map(({ file, title }) => `${file}: ${title}`);
    expect(bad).toEqual([]);
  });

  it("a route a menu item opens is titled with the menu's label (#5705 P2-12)", () => {
    const labelByPath = new Map(
      FRAME_SECTIONS.flatMap((section) =>
        section.groups.flatMap((group) =>
          group.items
            .filter((item) => !item.path.includes("?"))
            .map((item): [string, string] => [item.path, item.label]),
        ),
      ),
    );
    const mismatched = TITLES.filter(({ file }) =>
      file.endsWith("page.tsx"),
    ).flatMap(({ file, title }) => {
      const route = `/${file
        .split("/")
        .slice(0, -1)
        .filter((segment) => !/^\(.*\)$/.test(segment))
        .join("/")}`;
      const label = HEADING_OVERRIDES[route] ?? labelByPath.get(route);
      const heading = title.replace(/ \| GoGoCash Admin$/, "");
      return label !== undefined && label !== heading
        ? [`${route}: "${heading}" should be "${label}"`]
        : [];
    });
    expect(mismatched).toEqual([]);
  });
});
