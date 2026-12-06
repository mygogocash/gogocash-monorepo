// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeQueryClient } from "@/lib/query/queryClient";

import CountUp from "./CountUp";
import SummaryFrames from "./SummaryFrames";

let frames: FrameRequestCallback[] = [];
let reduced = false;

beforeEach(() => {
  frames = [];
  reduced = false;
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduced && query.includes("reduce"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** Run the queued frames at `now` ms. */
function tick(now: number) {
  const queued = frames;
  frames = [];
  act(() => queued.forEach((cb) => cb(now)));
}

function shownDigits(container: HTMLElement): string | null {
  return container.querySelector('[aria-hidden="true"]')?.textContent ?? null;
}

describe("CountUp", () => {
  it("counts up from 0 and lands on the page's exact text, which a screen reader hears all along", () => {
    const { container } = render(<CountUp value="1,290.00" />);
    expect(shownDigits(container)).toBe("0.00");
    expect(container.querySelector(".sr-only")?.textContent).toBe("1,290.00");
    tick(0);
    tick(200);
    const mid = shownDigits(container)!;
    expect(mid).not.toBe("0.00");
    expect(mid).not.toBe("1,290.00");
    expect(mid).toMatch(/^[\d,]+\.\d\d$/);
    tick(2000);
    expect(container.innerHTML).toBe("1,290.00");
  });

  it("counts from the last value when the figure changes", () => {
    const { container, rerender } = render(<CountUp value={10} />);
    tick(0);
    tick(5000);
    rerender(<CountUp value={250} />);
    expect(shownDigits(container)).toBe("10");
    tick(0);
    tick(5000);
    expect(container.textContent).toBe("250");
  });

  it("does not count under reduced motion", () => {
    reduced = true;
    const { container } = render(<CountUp value="1,290.00" />);
    expect(container.innerHTML).toBe("1,290.00");
    expect(frames).toHaveLength(0);
  });

  it("does not count while a write runs: the re-read after a save shows at once", () => {
    const client = makeQueryClient();
    const mutating = vi.spyOn(client, "isMutating").mockReturnValue(0);
    const view = (value: number) => (
      <QueryClientProvider client={client}>
        <CountUp value={value} />
      </QueryClientProvider>
    );
    const { container, rerender } = render(view(32));
    tick(0);
    tick(5000);
    mutating.mockReturnValue(1);
    rerender(view(31));
    expect(container.innerHTML).toBe("31");
    expect(frames).toHaveLength(0);
  });

  it("draws anything that is not a plain number as it is", () => {
    render(
      <CountUp
        value={
          <>
            <b>Not loaded</b>
          </>
        }
      />,
    );
    expect(screen.getByText("Not loaded").tagName).toBe("B");
    cleanup();
    const { container } = render(<CountUp value="—" />);
    expect(container.innerHTML).toBe("—");
  });
});

describe("SummaryFrames with CountUp", () => {
  const totals = [{ label: "Open claims", value: 32, unit: "claims" }];

  it("with motion-extras off > the number is drawn at once, untouched", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    const { container } = render(<SummaryFrames totals={totals} />);
    expect(container.querySelector(".sr-only")).toBeNull();
    expect(screen.getByText("32")).toBeTruthy();
    expect(frames).toHaveLength(0);
  });

  it("with motion-extras on > the big number counts up", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    const { container } = render(<SummaryFrames totals={totals} />);
    expect(shownDigits(container)).toBe("0");
    expect(container.querySelector(".sr-only")?.textContent).toBe("32");
    tick(0);
    tick(5000);
    expect(screen.getByText("32")).toBeTruthy();
    expect(container.querySelector(".sr-only")).toBeNull();
  });
});
