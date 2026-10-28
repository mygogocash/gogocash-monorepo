// @vitest-environment happy-dom
/**
 * The Toast card (#4351): announced through a live region, top right, and
 * gone on its own after 6 seconds.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import Toast, { type ToastMessage } from "./Toast";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const SAVED: ToastMessage = {
  title: "Saved",
  text: "Top brands · admin.ad (you) · 28/10/2026 · 09:30",
};

function Page({ first = SAVED }: { first?: ToastMessage }) {
  const [message, setMessage] = useState<ToastMessage | null>(first);
  return <Toast message={message} onClose={() => setMessage(null)} />;
}

describe("Toast", () => {
  it("no message > an empty live region and nothing on screen", () => {
    render(<Toast message={null} onClose={() => {}} />);
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("a message > announced through the live region, top right", () => {
    render(<Page />);
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Saved");
    expect(status.textContent).toContain(
      "Top brands · admin.ad (you) · 28/10/2026 · 09:30",
    );
    for (const token of ["fixed", "top-20", "right-6"]) {
      expect(status.className).toContain(token);
    }
  });

  it("disappears on its own after 6 seconds", () => {
    render(<Page first={{ title: "Export done" }} />);
    act(() => {
      vi.advanceTimersByTime(5999);
    });
    expect(screen.getByText("Export done")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText("Export done")).toBeNull();
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("Close message closes it at once", () => {
    const onClose = vi.fn();
    render(<Toast message={SAVED} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Close message" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a parent re-render keeps the 6 seconds; a new message starts them again", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<Toast message={SAVED} onClose={first} />);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    rerender(<Toast message={SAVED} onClose={second} />);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);

    const third = vi.fn();
    rerender(<Toast message={{ title: "Export done" }} onClose={third} />);
    act(() => {
      vi.advanceTimersByTime(5999);
    });
    expect(third).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(third).toHaveBeenCalledTimes(1);
  });
});
