// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { Activity, StrictMode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeQueryClient } from "@/lib/query/queryClient";

import CountUp, { resetCountUp } from "./CountUp";
import SummaryFrames from "./SummaryFrames";

let frames: FrameRequestCallback[] = [];
let reduced = false;
let motionListeners: ((event: { matches: boolean }) => void)[] = [];

beforeEach(() => {
  resetCountUp();
  window.history.replaceState(null, "", "/transactions");
  frames = [];
  reduced = false;
  motionListeners = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduced && query.includes("reduce"),
    media: query,
    addEventListener: (_: string, cb: (event: { matches: boolean }) => void) =>
      motionListeners.push(cb),
    removeEventListener: (
      _: string,
      cb: (event: { matches: boolean }) => void,
    ) => {
      motionListeners = motionListeners.filter((l) => l !== cb);
    },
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
  it("counts on a page's first visit only: coming back draws the figure at once", () => {
    const first = render(<CountUp value={10} />);
    expect(shownDigits(first.container)).toBe("0");
    first.unmount();
    window.history.replaceState(null, "", "/roles");
    render(<CountUp value={5} />).unmount();
    window.history.replaceState(null, "", "/transactions");
    frames = [];
    const back = render(<CountUp value={10} />);
    expect(back.container.innerHTML).toBe("10");
    expect(frames).toHaveLength(0);
  });

  it("coming back through a page with no frames draws the figure at once", async () => {
    render(<CountUp value={10} />).unmount();
    await Promise.resolve();
    window.history.replaceState(null, "", "/roles");
    window.history.replaceState(null, "", "/transactions");
    frames = [];
    const back = render(<CountUp value={10} />);
    expect(back.container.innerHTML).toBe("10");
    expect(frames).toHaveLength(0);
  });

  it("totals that appear once their data loads, later in a first visit, still count", async () => {
    const { container, rerender } = render(
      <>
        <CountUp key="members" value={10} />
      </>,
    );
    tick(0);
    tick(5000);
    await Promise.resolve();
    rerender(
      <>
        <CountUp key="members" value={10} />
        <CountUp key="month" value={20} />
      </>,
    );
    expect(shownDigits(container)).toBe("0");
  });

  it("totals remounted when their data loads, later in a first visit, still count", async () => {
    const { container, rerender } = render(<CountUp key="loading" value="—" />);
    await Promise.resolve();
    rerender(<CountUp key="loaded" value={10} />);
    expect(shownDigits(container)).toBe("0");
  });

  it("frames that appear together on a first visit all count", () => {
    const { container } = render(
      <>
        <CountUp value={10} />
        <CountUp value={20} />
      </>,
    );
    expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
  });

  it("a figure drawn at once under reduced motion is not counted when motion comes back", () => {
    reduced = true;
    const { container, rerender } = render(<CountUp value={10} />);
    expect(container.innerHTML).toBe("10");
    reduced = false;
    rerender(<CountUp value="—" />);
    rerender(<CountUp value={10} />);
    expect(container.innerHTML).toBe("10");
    expect(frames).toHaveLength(0);
  });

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

  it("counts once: a later figure, such as the answer to a save, is drawn at once", () => {
    const { container, rerender } = render(<CountUp value={10} />);
    tick(0);
    tick(5000);
    rerender(<CountUp value="12.50" />);
    expect(container.innerHTML).toBe("12.50");
    expect(frames).toHaveLength(0);
  });

  it("a figure that reloads through a dash is drawn at once, not counted again", () => {
    const { container, rerender } = render(<CountUp value={10} />);
    tick(0);
    tick(5000);
    rerender(<CountUp value="—" />);
    rerender(<CountUp value={12} />);
    expect(container.innerHTML).toBe("12");
    expect(frames).toHaveLength(0);
  });

  it("a count cut short by a reload through a dash is not counted again", async () => {
    const { container, rerender } = render(<CountUp value={10} />);
    tick(0);
    tick(100);
    expect(container.querySelector('[aria-hidden="true"]')).not.toBeNull();
    rerender(<CountUp value="—" />);
    // A reload answers in a later task, never in the one that drew the dash.
    await act(async () => {});
    rerender(<CountUp value={10} />);
    expect(container.innerHTML).toBe("10");
    tick(200);
    expect(container.innerHTML).toBe("10");
  });

  it("a count cut short by a dash and back in the same task is not counted again", () => {
    const { container, rerender } = render(<CountUp value={10} />);
    tick(0);
    tick(100);
    rerender(<CountUp value="—" />);
    rerender(<CountUp value={10} />);
    expect(container.innerHTML).toBe("10");
    tick(200);
    expect(container.innerHTML).toBe("10");
  });

  it("a count cut short by hiding the frame is not counted again when it shows", async () => {
    const at = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <CountUp value={10} />
      </Activity>
    );
    const { container, rerender } = render(at("visible"));
    tick(0);
    tick(100);
    expect(shownDigits(container)).not.toBeNull();
    rerender(at("hidden"));
    await act(async () => {});
    rerender(at("visible"));
    expect(container.textContent).toBe("10");
    expect(shownDigits(container)).toBeNull();
  });

  it("a frame hidden mid-count next to one still showing does not count again when it shows", async () => {
    const at = (mode: "visible" | "hidden") => (
      <>
        <CountUp value={5} />
        <Activity mode={mode}>
          <span data-hidden-frame>
            <CountUp value={10} />
          </span>
        </Activity>
      </>
    );
    const { container, rerender } = render(at("visible"));
    tick(0);
    tick(100);
    rerender(at("hidden"));
    await act(async () => {});
    rerender(at("visible"));
    const hidden = container.querySelector("[data-hidden-frame]")!;
    expect(hidden.textContent).toBe("10");
    expect(hidden.querySelector('[aria-hidden="true"]')).toBeNull();
  });

  it("under Strict Mode, totals that appear later in a first visit still count", async () => {
    const { container, rerender } = render(
      <StrictMode>
        <CountUp key="members" value={10} />
      </StrictMode>,
    );
    await act(async () => {});
    tick(0);
    tick(5000);
    rerender(
      <StrictMode>
        <CountUp key="members" value={10} />
        <CountUp key="month" value={20} />
      </StrictMode>,
    );
    expect(shownDigits(container)).toBe("0");
  });

  it("each view of a page counts once: another country counts, a country shown before is drawn at once", async () => {
    window.history.replaceState(null, "", "/brands?country=TH");
    const th = render(<CountUp value={10} />);
    expect(shownDigits(th.container)).toBe("0");
    th.unmount();
    await Promise.resolve();
    window.history.replaceState(null, "", "/brands?country=VN");
    const vn = render(<CountUp value={10} />);
    expect(shownDigits(vn.container)).toBe("0");
    vn.unmount();
    await Promise.resolve();
    window.history.replaceState(null, "", "/brands?country=TH");
    frames = [];
    const back = render(<CountUp value={10} />);
    expect(back.container.innerHTML).toBe("10");
    expect(frames).toHaveLength(0);
  });

  it("still counts under Strict Mode, which runs the effect twice on mount", () => {
    const { container } = render(
      <StrictMode>
        <CountUp value={500} />
      </StrictMode>,
    );
    tick(0);
    tick(100);
    expect(container.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(container.querySelector(".sr-only")?.textContent).toBe("500");
  });

  it("a frame that loads through a dash still counts its first figure", () => {
    const { container, rerender } = render(<CountUp value="—" />);
    rerender(<CountUp value={32} />);
    expect(shownDigits(container)).toBe("0");
  });

  it("a figure that changes mid-count lands on the new figure at once", () => {
    const { container, rerender } = render(<CountUp value={500} />);
    tick(0);
    tick(100);
    rerender(<CountUp value={250} />);
    expect(container.innerHTML).toBe("250");
    tick(200);
    expect(container.innerHTML).toBe("250");
  });

  it("a figure that changes mid-count and comes back is drawn exactly, never the old digits", () => {
    const { container, rerender } = render(<CountUp value={500} />);
    tick(0);
    tick(100);
    expect(container.querySelector('[aria-hidden="true"]')).not.toBeNull();
    rerender(<CountUp value={250} />);
    rerender(<CountUp value={500} />);
    expect(container.innerHTML).toBe("500");
    tick(200);
    expect(container.innerHTML).toBe("500");
  });

  it("stops and lands when reduced motion turns on mid-count", () => {
    const { container } = render(<CountUp value="1,290.00" />);
    tick(0);
    tick(100);
    expect(shownDigits(container)).not.toBeNull();
    act(() => motionListeners.forEach((cb) => cb({ matches: true })));
    expect(container.innerHTML).toBe("1,290.00");
    tick(200);
    expect(container.innerHTML).toBe("1,290.00");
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
    mutating.mockReturnValue(1);
    const { container } = render(view(32));
    expect(container.innerHTML).toBe("32");
    expect(frames).toHaveLength(0);
  });

  it("stops and lands when a write starts mid-count", () => {
    const client = makeQueryClient();
    const mutating = vi.spyOn(client, "isMutating").mockReturnValue(0);
    const { container } = render(
      <QueryClientProvider client={client}>
        <CountUp value={320} />
      </QueryClientProvider>,
    );
    tick(0);
    tick(100);
    expect(shownDigits(container)).not.toBeNull();
    mutating.mockReturnValue(1);
    act(() => {
      client
        .getMutationCache()
        .build(client, {})
        .execute(undefined)
        .catch(() => {});
    });
    expect(container.innerHTML).toBe("320");
  });

  it("a count cut short before its first frame is not counted again after a reload", async () => {
    const { container, rerender } = render(<CountUp value={10} />);
    expect(container.querySelector('[aria-hidden="true"]')).not.toBeNull();
    rerender(<CountUp value="—" />);
    await act(async () => {});
    rerender(<CountUp value={10} />);
    expect(container.innerHTML).toBe("10");
  });

  it("a write that stops the count before its first frame still uses up the one count", () => {
    const client = makeQueryClient();
    const mutating = vi.spyOn(client, "isMutating").mockReturnValue(0);
    const view = (value: number | string) => (
      <QueryClientProvider client={client}>
        <CountUp value={value} />
      </QueryClientProvider>
    );
    const { container, rerender } = render(view(500));
    mutating.mockReturnValue(1);
    act(() => {
      client
        .getMutationCache()
        .build(client, {})
        .execute(undefined)
        .catch(() => {});
    });
    expect(container.innerHTML).toBe("500");
    mutating.mockReturnValue(0);
    rerender(view("—"));
    rerender(view(500));
    expect(container.innerHTML).toBe("500");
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

  it("with motion-extras on, frames that answer an action (still) are drawn at once", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    const { container } = render(
      <SummaryFrames
        totals={totals}
        types={[
          {
            key: "open",
            label: "Open",
            value: 7,
            unit: "claims",
            color: "blue",
            title: "Show open",
            pressedTitle: "Show all",
          },
        ]}
        still
      />,
    );
    expect(container.querySelector(".sr-only")).toBeNull();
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
