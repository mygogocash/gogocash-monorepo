// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The route is a Server Component: a static import of the redesigned page
 * puts it on the classic page's first load with the piece off, which tipped
 * the Perf budgets admin median over its budget (#7485). Only a dynamic
 * `import()` keeps it off.
 */
const lazy = readFileSync(join(__dirname, "EditQuestLazy.tsx"), "utf8");
const route = readFileSync(
  join(
    __dirname,
    "../../app/(admin)/(others-pages)/quest/[questId]/edit/page.tsx",
  ),
  "utf8",
);

/** Every static specifier: `from "…"`, a bare `import "…"`, `require("…")`. */
function staticImports(source: string): string[] {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[\s;{}(),])\/\/.*$/gm, "$1");
  return [
    ...code.matchAll(/\bfrom\s*["']([^"']+)["']/g),
    ...code.matchAll(/\bimport\s*["']([^"']+)["']/g),
    ...code.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g),
  ].map((match) => match[1]);
}

afterEach(() => {
  cleanup();
  vi.doUnmock("./EditQuestPage");
  vi.resetModules();
});

describe("Edit quest: its own chunk (#7485)", () => {
  it("the route reaches the redesigned page only through the lazy wrapper", () => {
    const fromRoute = staticImports(route).filter((s) =>
      s.includes("edit-quest"),
    );
    expect(fromRoute).toEqual(["@/redesign/edit-quest/EditQuestLazy"]);
  });

  it("the wrapper imports nothing from the page or the kit statically", () => {
    expect(staticImports(lazy)).toEqual(["next/dynamic", "react"]);
    expect(lazy).toMatch(/dynamic\(\s*\(\) => import\("\.\/EditQuestPage"\)/);
  });

  it("while the chunk loads > says so, never a blank page", async () => {
    vi.doMock("./EditQuestPage", () => new Promise(() => {}));
    const { default: Lazy } = await import("./EditQuestLazy");
    render(<Lazy questId="q1" />);
    expect((await screen.findByRole("status")).textContent).toBe(
      "Loading the quest editor…",
    );
  });

  it("given a chunk that fails to load > says so, with a reload", async () => {
    vi.doMock("./EditQuestPage", () => {
      throw new Error("Failed to fetch dynamically imported module");
    });
    const { default: Lazy } = await import("./EditQuestLazy");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(<Lazy questId="q1" />);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toMatch(
        /Could not load the quest editor\. Reload to try again\./,
      );
      expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    } finally {
      quiet.mockRestore();
    }
  });

  it("given a part that throws inside the boundary (the app's lazy load) > the same words", async () => {
    const { ChunkFailure } = await import("./EditQuestLazy");
    function Broken(): never {
      throw new Error("Loading chunk 123 failed");
    }
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <ChunkFailure>
          <Broken />
        </ChunkFailure>,
      );
      expect(screen.getByRole("alert").textContent).toMatch(
        /Could not load the quest editor\. Reload to try again\./,
      );
    } finally {
      quiet.mockRestore();
    }
  });

  it("given the chunk loads > draws the page with its quest id", async () => {
    vi.doMock("./EditQuestPage", () => ({
      default: ({ questId }: { questId: string }) => (
        <h1>Edit quest {questId}</h1>
      ),
    }));
    const { default: Lazy } = await import("./EditQuestLazy");
    render(<Lazy questId="q9" />);
    expect(
      await screen.findByRole("heading", { name: "Edit quest q9" }),
    ).toBeTruthy();
  });
});
