// @vitest-environment happy-dom
/**
 * The Toast card (#4351): announced through a live region drawn at the body,
 * top right, gone on its own after 6 seconds, held while the pointer or focus
 * is inside it, and announced again when an identical message arrives.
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

/** A save button that shows the same message again, as a second save does. */
function Repeat() {
  const [message, setMessage] = useState<ToastMessage | null>(SAVED);
  return (
    <>
      <button type="button" onClick={() => setMessage({ ...SAVED })}>
        Save again
      </button>
      <Toast message={message} onClose={() => setMessage(null)} />
    </>
  );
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

  it("the live region sits under the body, not inside a transformed column, before any message", () => {
    render(
      <div data-testid="column" style={{ transform: "translateY(0)" }}>
        <Toast message={null} onClose={() => {}} />
      </div>,
    );
    const status = screen.getByRole("status");
    expect(screen.getByTestId("column").contains(status)).toBe(false);
    expect(status.parentElement).toBe(document.body);
  });

  it("a second message at 3 seconds is still shown at 6 seconds, and closes 6 seconds after it arrived", () => {
    const onClose = vi.fn();
    const { rerender } = render(<Toast message={SAVED} onClose={onClose} />);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    rerender(<Toast message={{ title: "Export done" }} onClose={onClose} />);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByText("Export done")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("unmounted at 3 seconds, it never calls onClose", () => {
    const onClose = vi.fn();
    const { unmount } = render(<Toast message={SAVED} onClose={onClose} />);
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    unmount();
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("the pointer over the toast pauses the 6 seconds; leaving it resumes them with the time left", () => {
    const onClose = vi.fn();
    render(<Toast message={SAVED} onClose={onClose} />);
    const box = screen.getByRole("status").firstElementChild as HTMLElement;
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    fireEvent.pointerEnter(box);
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerLeave(box);
    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("focus inside the toast pauses the 6 seconds; leaving it resumes them with the time left", () => {
    const onClose = vi.fn();
    render(<Toast message={SAVED} onClose={onClose} />);
    const close = screen.getByRole("button", { name: "Close message" });
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    fireEvent.focus(close);
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.blur(close);
    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a second identical message redraws its text, so the live region announces it again, and Close message keeps focus", () => {
    render(<Repeat />);
    const status = screen.getByRole("status");
    const box = status.firstElementChild;
    const close = screen.getByRole("button", { name: "Close message" });
    const textOf = () => screen.getByText("Saved").parentElement;
    const first = textOf();
    close.focus();
    // fireEvent.click does not move focus, as a message that arrives from a
    // background save would not.
    fireEvent.click(screen.getByRole("button", { name: "Save again" }));
    const second = textOf();
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
    expect(status.textContent).toContain("Saved");
    expect(status.firstElementChild).toBe(box);
    expect(screen.getByRole("button", { name: "Close message" })).toBe(close);
    expect(close).toHaveFocus();
  });

  it("a new message while focus is on Close message keeps the 6 seconds paused", () => {
    render(<Repeat />);
    const close = screen.getByRole("button", { name: "Close message" });
    close.focus();
    fireEvent.focus(close);
    fireEvent.click(screen.getByRole("button", { name: "Save again" }));
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(screen.getByRole("status").textContent).toContain("Saved");
  });

  it("closed with Close message under the pointer, the next message still closes itself after 6 seconds", () => {
    render(<Repeat />);
    const status = screen.getByRole("status");
    fireEvent.pointerEnter(status.firstElementChild as HTMLElement);
    const close = screen.getByRole("button", { name: "Close message" });
    close.focus();
    fireEvent.focus(close);
    // The box leaves the page under the pointer and with focus in it, so it
    // never hears the pointer leave or the focus go.
    fireEvent.click(close);
    expect(status.textContent).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Save again" }));
    expect(status.textContent).toContain("Saved");
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(status.textContent).toBe("");
  });

  it("after it has closed itself, the pointer moving over it and away does not call onClose again", () => {
    const onClose = vi.fn();
    // An onClose that keeps the message, so the toast stays in the page.
    render(<Toast message={SAVED} onClose={onClose} />);
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    const box = screen.getByRole("status").firstElementChild as HTMLElement;
    fireEvent.pointerEnter(box);
    fireEvent.pointerLeave(box);
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("Toast: focus never falls to the body when it closes (#5710 round 3)", () => {
  /** A page in the frame's main panel; Close message sets the message to null. */
  function FramedPage() {
    const [message, setMessage] = useState<ToastMessage | null>(SAVED);
    return (
      <main>
        <h1 tabIndex={-1}>Brands</h1>
        <Toast message={message} onClose={() => setMessage(null)} />
      </main>
    );
  }

  it("Close message with focus on it > focus moves to the page's main panel, never the body", () => {
    render(<FramedPage />);
    const close = screen.getByRole("button", { name: "Close message" });
    act(() => {
      close.focus();
    });
    fireEvent.click(close);
    expect(screen.getByRole("status").textContent).toBe("");
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  it("closed while focus is elsewhere > focus stays where it is", () => {
    render(<FramedPage />);
    const heading = screen.getByRole("heading", { name: "Brands" });
    act(() => {
      heading.focus();
    });
    fireEvent.click(screen.getByRole("button", { name: "Close message" }));
    expect(document.activeElement).toBe(heading);
  });
});

describe("Toast: an action that reverses what it reports (#5705)", () => {
  const CHANGED: ToastMessage = {
    title: "mali.t is now Viewer",
    text: "Was Editor. Applies from their next request.",
  };

  it("no action > the only button is Close message", () => {
    render(<Toast message={CHANGED} onClose={() => {}} />);
    expect(
      screen.getAllByRole("button").map((button) => button.textContent),
    ).toEqual([""]);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("an action > a text button before Close message, inside the live region", () => {
    render(
      <Toast
        message={{ ...CHANGED, action: { label: "Undo", onAction: () => {} } }}
        onClose={() => {}}
      />,
    );
    const status = screen.getByRole("status");
    const buttons = Array.from(status.querySelectorAll("button"));
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      null,
      "Close message",
    ]);
    expect(buttons[0]).toHaveTextContent("Undo");
    expect(buttons[0]).toHaveAttribute("type", "button");
    expect(buttons[0]!.className).toContain("underline");
  });

  it("pressing it closes the message first, then runs the action once", () => {
    const calls: string[] = [];
    render(
      <Toast
        message={{
          ...CHANGED,
          action: { label: "Undo", onAction: () => calls.push("action") },
        }}
        onClose={() => calls.push("close")}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(calls).toEqual(["close", "action"]);
  });

  it("a message the action sets itself is the one shown, not cleared by the close", () => {
    function UndoPage() {
      const [message, setMessage] = useState<ToastMessage | null>({
        ...CHANGED,
        action: {
          label: "Undo",
          onAction: () => setMessage({ title: "Undone" }),
        },
      });
      return <Toast message={message} onClose={() => setMessage(null)} />;
    }
    render(<UndoPage />);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByRole("status").textContent).toContain("Undone");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });
});
