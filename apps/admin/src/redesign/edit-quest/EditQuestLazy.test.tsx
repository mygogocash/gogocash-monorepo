// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { Component, type ReactNode } from "react";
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
    // A factory that throws is wrapped in vitest's own words, so the
    // browser's error is thrown where the loader reads the page instead.
    vi.doMock("./EditQuestPage", () => ({
      get default(): never {
        throw new TypeError("Failed to fetch dynamically imported module");
      },
    }));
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

  it("given a crash in the page that is not a chunk > thrown on to the route's error boundary (round 3)", async () => {
    const { ChunkFailure } = await import("./EditQuestLazy");
    const crash = new TypeError("Cannot read properties of undefined");
    function Broken(): never {
      throw crash;
    }
    const caught: unknown[] = [];
    class Outer extends Component<{ children: ReactNode }, { up: boolean }> {
      state = { up: false };
      static getDerivedStateFromError() {
        return { up: true };
      }
      componentDidCatch(error: unknown) {
        caught.push(error);
      }
      render() {
        return this.state.up ? <p>route error page</p> : this.props.children;
      }
    }
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <Outer>
          <ChunkFailure>
            <Broken />
          </ChunkFailure>
        </Outer>,
      );
      expect(screen.getByText("route error page")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(caught).toContain(crash);
    } finally {
      quiet.mockRestore();
    }
  });

  it("given the other build's loader hands a crash that is not a chunk to the fallback > thrown on too (round 3)", async () => {
    type Loading = (props: { error?: Error | null }) => ReactNode;
    const seen: { loading?: Loading } = {};
    vi.doMock("next/dynamic", () => ({
      default: (_load: unknown, options: { loading: Loading }) => {
        seen.loading = options.loading;
        return () => null;
      },
    }));
    try {
      await import("./EditQuestLazy");
      const loading = seen.loading!;
      const crash = new TypeError("Cannot read properties of undefined");
      expect(() => loading({ error: crash })).toThrow(crash);
      render(<>{loading({ error: new Error("Loading chunk 4 failed.") })}</>);
      expect(screen.getByRole("alert").textContent).toMatch(
        /Could not load the quest editor\./,
      );
    } finally {
      vi.doUnmock("next/dynamic");
    }
  });

  it("knows a chunk load by its name and by the words each browser uses, and nothing else (round 3)", async () => {
    const { isChunkLoadError } = await import("./EditQuestLazy");
    const named = new Error("anything");
    named.name = "ChunkLoadError";
    for (const error of [
      named,
      new Error("Loading chunk 12 failed."),
      new Error("Loading CSS chunk 7 failed."),
      new TypeError("Failed to fetch dynamically imported module: /x.js"),
      new TypeError("Importing a module script failed."),
      new TypeError("error loading dynamically imported module"),
      new Error("Failed to load chunk /_next/static/chunks/12.js"),
    ]) {
      expect(isChunkLoadError(error), error.message).toBe(true);
    }
    for (const error of [
      new TypeError("Cannot read properties of undefined"),
      new Error("Request failed with status 500"),
      "Loading chunk 1 failed",
      new Error("Loading chunk names"),
      undefined,
    ]) {
      expect(isChunkLoadError(error), String(error)).toBe(false);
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
