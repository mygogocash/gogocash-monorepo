// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { Component, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ search: "" }));

vi.mock("next/navigation", () => ({
  usePathname: () => "/withdraw/user-1",
  useSearchParams: () => new URLSearchParams(h.search),
}));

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

/** What Turbopack throws for a chunk that will not load. */
function chunkLoadError(): Error {
  const error = new Error(
    "Failed to load chunk /_next/static/chunks/abc123.js from module 42",
  );
  error.name = "ChunkLoadError";
  return error;
}

/** Stands in for whatever sits above the page and catches what it throws. */
class Outer extends Component<
  { children: ReactNode; caught: unknown[] },
  { up: boolean }
> {
  state = { up: false };
  static getDerivedStateFromError() {
    return { up: true };
  }
  componentDidCatch(error: unknown) {
    this.props.caught.push(error);
  }
  render() {
    return this.state.up ? <p>outer error page</p> : this.props.children;
  }
}

const FAILED_LINE =
  /Could not load the member page\. Reload to try again, or open the classic page\./;

/**
 * Draws the failure line for a part that throws a chunk error inside the
 * boundary, and returns its classic page link.
 */
async function classicLink(): Promise<HTMLAnchorElement> {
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
  } finally {
    quiet.mockRestore();
  }
  return screen.getByRole("link", {
    name: "Open the classic page",
  }) as HTMLAnchorElement;
}

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  h.search = "";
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
    expect(staticImports(lazy)).toEqual([
      "next/dynamic",
      "next/navigation",
      "react",
    ]);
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

  it("given ?classic=1 > draws the classic page at once and never asks for the redesign's chunk, even one that cannot load", async () => {
    // #8972 review: the classic page must not wait on the redesign's chunk,
    // nor be lost with it.
    h.search = "classic=1&from=users";
    const asked = vi.fn();
    vi.doMock("./MemberRoute", () => {
      asked();
      return {
        get default(): never {
          throw new TypeError("Failed to fetch dynamically imported module");
        },
      };
    });
    const { default: Lazy } = await import("./MemberRouteLazy");
    render(<Lazy legacy={<p>Old member page</p>} merge />);
    expect(screen.getByText("Old member page")).toBeTruthy();
    // Give a load that was asked for the time to settle before looking.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(asked).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Old member page")).toBeTruthy();
  });

  it("given a chunk that fails to load > says so, with a reload and the classic page", async () => {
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
      expect(alert.textContent).toMatch(FAILED_LINE);
      expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
      expect(
        screen.getByRole("link", { name: "Open the classic page" }),
      ).toBeTruthy();
    } finally {
      quiet.mockRestore();
    }
  });

  it("given the page's chunk fails once rendering (the app's lazy load throws to the boundary) > the default export says so, with a reload", async () => {
    // The app router's `next/dynamic` throws a failed chunk to the nearest
    // boundary instead of handing it to `loading`: only the default export's
    // `<ChunkFailure>` can catch it (#8972 review round 1, as #7483 round 3).
    vi.doMock("./MemberRoute", () => ({
      default: function Broken(): never {
        throw chunkLoadError();
      },
    }));
    const { default: Lazy } = await import("./MemberRouteLazy");
    const caught: unknown[] = [];
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <Outer caught={caught}>
          <Lazy legacy={<p>Old member page</p>} />
        </Outer>,
      );
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toMatch(FAILED_LINE);
      expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
      expect(screen.queryByText("outer error page")).toBeNull();
      expect(caught).toEqual([]);
    } finally {
      quiet.mockRestore();
    }
  });

  it("given the page crashes for any other reason > the default export throws it on, never the chunk line", async () => {
    const crash = new TypeError(
      "Cannot read properties of undefined (reading 'x')",
    );
    vi.doMock("./MemberRoute", () => ({
      default: function Broken(): never {
        throw crash;
      },
    }));
    const { default: Lazy } = await import("./MemberRouteLazy");
    const caught: unknown[] = [];
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <Outer caught={caught}>
          <Lazy legacy={<p>Old member page</p>} />
        </Outer>,
      );
      expect(await screen.findByText("outer error page")).toBeTruthy();
      expect(caught).toContain(crash);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(document.body.textContent).not.toMatch(/Could not load/);
    } finally {
      quiet.mockRestore();
    }
  });

  it("given a part that throws a chunk error inside the boundary > the same words, and the classic page at the same address", async () => {
    // The link keeps every parameter: the classic page reads `from` for its
    // breadcrumbs and `section=scoring` to scroll to the score.
    // It carries only the query, so the browser keeps the path.
    h.search = "from=users&section=scoring";
    expect((await classicLink()).getAttribute("href")).toBe(
      "?from=users&section=scoring&classic=1",
    );
    expect(screen.getByRole("alert").textContent).toMatch(FAILED_LINE);
  });

  it("given an address that already says classic=0 > the link replaces it, never adds a second", async () => {
    // `get("classic")` reads the first value, so a second one would lead back
    // to the chunk that failed (#8972 review round 2).
    h.search = "classic=0&from=users";
    expect((await classicLink()).getAttribute("href")).toBe(
      "?classic=1&from=users",
    );
  });

  it("given an admin served from a subpath > the classic page link keeps the path the browser shows", async () => {
    // `usePathname()` leaves a base path out, and a plain link gets none back
    // from Next (#8972 review). The browser's own address keeps it.
    window.history.replaceState(null, "", "/admin/withdraw/user-1/?from=users");
    h.search = "from=users";
    const to = new URL((await classicLink()).href);
    expect(to.pathname + to.search).toBe(
      "/admin/withdraw/user-1/?from=users&classic=1",
    );
  });

  it("given a crash in a part that is not a chunk > thrown on to the boundary above", async () => {
    const { ChunkFailure } = await import("./MemberRouteLazy");
    const crash = new TypeError("Cannot read properties of undefined");
    function Broken(): never {
      throw crash;
    }
    const caught: unknown[] = [];
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <Outer caught={caught}>
          <ChunkFailure>
            <Broken />
          </ChunkFailure>
        </Outer>,
      );
      expect(screen.getByText("outer error page")).toBeTruthy();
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
      expect(screen.getByRole("alert").textContent).toMatch(FAILED_LINE);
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
      chunkLoadError(),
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

  it("given the chunk loads > draws the page with the classic page and the merge switch passed on, on and off", async () => {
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
    cleanup();

    // A lane with member on and merge off must not offer the merge item.
    render(<Lazy legacy={<p>Old member page</p>} merge={false} />);
    expect(
      await screen.findByRole("heading", { name: "Member page, merge off" }),
    ).toBeTruthy();
    cleanup();

    render(<Lazy legacy={<p>Old member page</p>} />);
    expect(
      await screen.findByRole("heading", { name: "Member page, merge off" }),
    ).toBeTruthy();
  });
});
