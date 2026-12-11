// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { Component, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The route is a Server Component: a static import of MemberRoute put the
 * whole redesigned member tree on the classic member page's first load with
 * the piece off, which took `/withdraw/[id]` over its Perf budgets admin
 * budget (#8970). Only a dynamic `import()` in a client module keeps it off.
 */
const lazy = readFileSync(join(__dirname, "MemberRouteLazy.tsx"), "utf8");
const route = readFileSync(
  join(__dirname, "../../app/(admin)/(others-pages)/withdraw/[id]/page.tsx"),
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
  vi.doUnmock("./MemberRoute");
  vi.resetModules();
});

describe("Member page: its own chunk (#8970)", () => {
  it("the route reaches the redesign tree only through the lazy wrapper", () => {
    const fromRoute = staticImports(route).filter((s) =>
      s.includes("redesign/"),
    );
    expect(fromRoute).toEqual(["@/redesign/member/MemberRouteLazy"]);
  });

  it("the wrapper is a client module that imports nothing from the page or the kit statically", () => {
    // Without "use client" the dynamic() call runs on the server side, and a
    // build kept the tree on the first load (559.9 KB, 11 Dec 2026).
    expect(lazy.startsWith('"use client";\n')).toBe(true);
    expect(staticImports(lazy)).toEqual(["next/dynamic", "react"]);
    expect(lazy).toMatch(/dynamic\(\s*\(\) => import\("\.\/MemberRoute"\)/);
  });

  it("while the chunk loads > says so, never a blank page", async () => {
    vi.doMock("./MemberRoute", () => new Promise(() => {}));
    const { default: Lazy } = await import("./MemberRouteLazy");
    render(<Lazy legacy={<p>Old member page</p>} />);
    expect((await screen.findByRole("status")).textContent).toBe(
      "Loading the member page…",
    );
  });

  it("given a chunk that fails to load > says so, with a reload", async () => {
    // A factory that throws is wrapped in vitest's own words, so the
    // browser's error is thrown where the loader reads the page instead.
    vi.doMock("./MemberRoute", () => ({
      get default(): never {
        throw new TypeError("Failed to fetch dynamically imported module");
      },
    }));
    const { default: Lazy } = await import("./MemberRouteLazy");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(<Lazy legacy={<p>Old member page</p>} />);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toMatch(
        /Could not load the member page\. Reload to try again\./,
      );
      expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    } finally {
      quiet.mockRestore();
    }
  });

  it("given a part that throws inside the boundary (the app's lazy load) > the same words", async () => {
    const { ChunkFailure } = await import("./MemberRouteLazy");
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
        /Could not load the member page\. Reload to try again\./,
      );
    } finally {
      quiet.mockRestore();
    }
  });

  it("given a crash in the page that is not a chunk > thrown on to the route's error boundary", async () => {
    const { ChunkFailure } = await import("./MemberRouteLazy");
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

  it("given the other build's loader hands a crash that is not a chunk to the fallback > thrown on too", async () => {
    type Loading = (props: { error?: Error | null }) => ReactNode;
    const seen: { loading?: Loading } = {};
    vi.doMock("next/dynamic", () => ({
      default: (_load: unknown, options: { loading: Loading }) => {
        seen.loading = options.loading;
        return () => null;
      },
    }));
    try {
      await import("./MemberRouteLazy");
      const loading = seen.loading!;
      const crash = new TypeError("Cannot read properties of undefined");
      expect(() => loading({ error: crash })).toThrow(crash);
      render(<>{loading({ error: new Error("Loading chunk 4 failed.") })}</>);
      expect(screen.getByRole("alert").textContent).toMatch(
        /Could not load the member page\./,
      );
    } finally {
      vi.doUnmock("next/dynamic");
    }
  });

  it("knows a chunk load by its name and by the words each browser uses, and nothing else", async () => {
    const { isChunkLoadError } = await import("./MemberRouteLazy");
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

  it("given the chunk loads > draws the page with the classic page and the merge switch passed on", async () => {
    vi.doMock("./MemberRoute", () => ({
      default: ({ legacy, merge }: { legacy: ReactNode; merge?: boolean }) => (
        <section>
          <h1>Member page, merge {merge ? "on" : "off"}</h1>
          {legacy}
        </section>
      ),
    }));
    const { default: Lazy } = await import("./MemberRouteLazy");
    render(<Lazy legacy={<p>Old member page</p>} merge />);
    expect(
      await screen.findByRole("heading", { name: "Member page, merge on" }),
    ).toBeTruthy();
    expect(screen.getByText("Old member page")).toBeTruthy();
  });
});
