import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

import { describe, expect, it } from "vitest";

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

  // #5705 review round 1, L7: the 404 pages still signed off "© - TailAdmin".
  it("no route draws the template's name anywhere on the page", () => {
    const drawn = sourceFiles(APP_DIR).flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .map((line, i) => ({ line, at: `${relative(APP_DIR, file)}:${i + 1}` }))
        .filter(
          ({ line }) =>
            /TailAdmin/.test(line) && !/^\s*(\/\/|\*|\/\*)/.test(line),
        )
        .map(({ at }) => at),
    );
    expect(drawn).toEqual([]);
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
    const proper = new Set([
      "GoGoCash",
      "MyCashback",
      "GoGoPass",
      "GoGoQuest",
      "Admin",
    ]);
    const bad = TITLES.filter(({ title }) => {
      const heading = title.replace(/ \| GoGoCash Admin$/, "");
      return heading
        .split(" ")
        .slice(1)
        .some((word) => /^[A-Z]/.test(word) && !proper.has(word));
    }).map(({ file, title }) => `${file}: ${title}`);
    expect(bad).toEqual([]);
  });

  /**
   * #5705 review round 1, M4: production runs the classic pages (every design
   * piece off), so a route's metadata title is the classic page's own heading,
   * only sentence-cased; the redesigned page titles itself from its H1
   * (`useDocumentTitle`), and the agent-contract sweep holds that H1 to the
   * menu's label. Judged where the route file draws the classic heading
   * itself (`<PageBreadcrumb pageTitle="…">`).
   */
  it("a classic page's title is the heading it draws, never the redesign's word (#5705 review round 1, M4)", () => {
    const judged: string[] = [];
    const mismatched = TITLES.filter(({ file }) =>
      file.endsWith("page.tsx"),
    ).flatMap(({ file, title }) => {
      const drawn = /\bpageTitle="([^"]+)"/.exec(
        readFileSync(join(APP_DIR, file), "utf8"),
      )?.[1];
      if (drawn === undefined) return [];
      judged.push(file);
      const heading = title.replace(/ \| GoGoCash Admin$/, "");
      return heading.toLowerCase() === drawn.toLowerCase()
        ? []
        : [`${file}: "${heading}" should be "${drawn}", sentence-cased`];
    });
    expect(judged.length).toBeGreaterThan(50);
    expect(mismatched).toEqual([]);
  });

  it.each([
    ["(admin)/(others-pages)/coupon/page.tsx", "Coupon history"],
    ["(admin)/(others-pages)/auth-providers/page.tsx", "Social login"],
    ["(admin)/(others-pages)/support/page.tsx", "Support"],
    ["(admin)/(others-pages)/notifications/page.tsx", "Notifications"],
    ["(admin)/(others-pages)/withdraw/page.tsx", "Withdraw"],
  ])("%s is titled %j, as its classic page reads", (file, heading) => {
    expect(TITLES.find((t) => t.file === file)?.title).toBe(
      `${heading} | GoGoCash Admin`,
    );
  });
});
