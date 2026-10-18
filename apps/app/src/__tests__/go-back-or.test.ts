import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { goBackOr } from "@mobile/navigation/goBackOr";

/*
 * Every page goes back the same way (owner, 2026-10-18: "the same animation
 * like other click back from personal information … find the same pattern"):
 * the phone's own back when a page is behind, the fallback in its place when
 * none is. A Back that navigates forward slid the old page in as a new one.
 */
function router(canGoBack: boolean) {
  return { back: vi.fn(), canGoBack: () => canGoBack, replace: vi.fn() };
}

describe("goBackOr", () => {
  it("back > given a page behind > the phone's own back, nothing else", () => {
    const r = router(true);
    goBackOr(r, "/profile");
    expect(r.back).toHaveBeenCalledTimes(1);
    expect(r.replace).not.toHaveBeenCalled();
  });

  it("back > given nothing behind > the fallback takes this page's place", () => {
    const r = router(false);
    goBackOr(r, "/profile");
    expect(r.replace).toHaveBeenCalledWith("/profile");
    expect(r.back).not.toHaveBeenCalled();
  });
});

describe("back buttons · source", () => {
  const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return files(path);
      return path.endsWith(".tsx") ? [path] : [];
    });

  it("source > given any screen > no Back navigates forward or hand-rolls the back", () => {
    const offenders = files(join(appRoot, "src/screens")).flatMap((path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .map((line, index) => ({ index, line }))
        .filter(({ line }) => /onBack(=\{|: )\(\) => (router\.navigate\(|\(?router\.canGoBack\(\))/.test(line))
        .map(({ index }) => `${relative(appRoot, path)}:${index + 1}`),
    );
    expect(offenders, "use goBackOr(router, fallback)").toEqual([]);
  });
});
