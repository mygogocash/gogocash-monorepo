// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { cleanup, render, screen } from "@testing-library/react";
import { Component, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The route is a Server Component: a static import of the redesigned page
 * puts it on the classic page's first load with the piece off, which tipped
 * the Perf budgets admin median over its budget (#7483). Only a dynamic
 * `import()` keeps it off.
 */
const lazy = readFileSync(join(__dirname, "CouponInsightLazy.tsx"), "utf8");
const route = readFileSync(
  join(
    __dirname,
    "../../app/(admin)/(others-pages)/coupon/[couponId]/insight/page.tsx",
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

/** What Turbopack throws for a chunk that will not load. */
function chunkLoadError(): Error {
  const error = new Error(
    "Failed to load chunk /_next/static/chunks/abc123.js from module 42",
  );
  error.name = "ChunkLoadError";
  return error;
}

/** Stands in for the route's error handling above the wrapper. */
class RouteBoundary extends Component<
  { children: ReactNode; onError: (error: unknown) => void },
  { caught: boolean }
> {
  state = { caught: false };

  static getDerivedStateFromError() {
    return { caught: true };
  }

  componentDidCatch(error: unknown) {
    this.props.onError(error);
  }

  render() {
    return this.state.caught ? <p>Route error</p> : this.props.children;
  }
}

afterEach(() => {
  cleanup();
  vi.doUnmock("./CouponInsightPage");
  vi.resetModules();
});

describe("Coupon insight: its own chunk (#7483)", () => {
  it("the route reaches the redesigned page only through the lazy wrapper", () => {
    const fromRoute = staticImports(route).filter((s) =>
      s.includes("coupon-insight"),
    );
    expect(fromRoute).toEqual(["@/redesign/coupon-insight/CouponInsightLazy"]);
  });

  it("the wrapper imports nothing from the page or the kit statically", () => {
    expect(staticImports(lazy)).toEqual(["next/dynamic", "react"]);
    expect(lazy).toMatch(
      /dynamic\(\s*\(\) => import\("\.\/CouponInsightPage"\)/,
    );
  });

  it("while the chunk loads > says so, never a blank page", async () => {
    vi.doMock("./CouponInsightPage", () => new Promise(() => {}));
    const { default: Lazy } = await import("./CouponInsightLazy");
    render(<Lazy couponId="cp1" />);
    expect((await screen.findByRole("status")).textContent).toBe(
      "Loading coupon insight…",
    );
  });

  it("given a chunk that fails to load > says so, with a reload", async () => {
    vi.doMock("./CouponInsightPage", () => {
      throw new Error("Failed to fetch dynamically imported module");
    });
    const { default: Lazy } = await import("./CouponInsightLazy");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(<Lazy couponId="cp1" />);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toMatch(
        /Could not load the coupon insight page\. Reload to try again\./,
      );
      expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    } finally {
      quiet.mockRestore();
    }
  });

  it("given a part that throws inside the boundary (the app's lazy load) > the same words", async () => {
    const { ChunkFailure } = await import("./CouponInsightLazy");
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
        /Could not load the coupon insight page\. Reload to try again\./,
      );
    } finally {
      quiet.mockRestore();
    }
  });

  it("given the page's chunk fails once rendering (the app's lazy load throws to the boundary) > the default export says so, with a reload", async () => {
    // The app router's `next/dynamic` throws a failed chunk to the nearest
    // boundary instead of handing it to `loading`: only the default export's
    // `<ChunkFailure>` can catch it (#7483 review round 3).
    vi.doMock("./CouponInsightPage", () => ({
      default: function Broken(): never {
        throw chunkLoadError();
      },
    }));
    const { default: Lazy } = await import("./CouponInsightLazy");
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(<Lazy couponId="cp1" />);
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toMatch(
        /Could not load the coupon insight page\. Reload to try again\./,
      );
      expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    } finally {
      quiet.mockRestore();
    }
  });

  it("given the page crashes for any other reason > throws it on to the route, never the chunk line", async () => {
    const crash = new Error(
      "Cannot read properties of undefined (reading 'x')",
    );
    vi.doMock("./CouponInsightPage", () => ({
      default: function Broken(): never {
        throw crash;
      },
    }));
    const { default: Lazy } = await import("./CouponInsightLazy");
    const onError = vi.fn();
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <RouteBoundary onError={onError}>
          <Lazy couponId="cp1" />
        </RouteBoundary>,
      );
      expect(await screen.findByText("Route error")).toBeTruthy();
      expect(onError).toHaveBeenCalledWith(crash);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(document.body.textContent).not.toMatch(/Could not load/);
    } finally {
      quiet.mockRestore();
    }
  });

  it("tells a failed chunk load from any other error", async () => {
    const { isChunkLoadError } = await import("./CouponInsightLazy");
    const named = (name: string, message: string) =>
      Object.assign(new Error(message), { name });
    for (const error of [
      chunkLoadError(),
      named("ChunkLoadError", "Loading chunk 12 failed.\n(error: /x.js)"),
      named("ChunkLoadError", "Loading css chunk 12 failed.\n(error: /x.css)"),
      new Error("Loading chunk 123 failed"),
      new TypeError("Failed to fetch dynamically imported module: /x.js"),
      new TypeError("error loading dynamically imported module: /x.js"),
      new TypeError("Importing a module script failed."),
    ]) {
      expect(isChunkLoadError(error), String(error)).toBe(true);
    }
    for (const error of [
      new Error("Cannot read properties of undefined (reading 'x')"),
      new TypeError("Failed to fetch"),
      new Error("chunk"),
      "Loading chunk 1 failed",
      null,
      undefined,
    ]) {
      expect(isChunkLoadError(error), String(error)).toBe(false);
    }
  });

  it("given the chunk loads > draws the page with its coupon id", async () => {
    vi.doMock("./CouponInsightPage", () => ({
      default: ({ couponId }: { couponId: string }) => (
        <h1>Coupon insight {couponId}</h1>
      ),
    }));
    const { default: Lazy } = await import("./CouponInsightLazy");
    render(<Lazy couponId="cp9" />);
    expect(
      await screen.findByRole("heading", { name: "Coupon insight cp9" }),
    ).toBeTruthy();
  });
});
