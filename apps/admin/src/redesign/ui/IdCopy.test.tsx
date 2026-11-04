// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import IdCopy, { COPIED_MS, CopyButton } from "./IdCopy";

const writeText = vi.fn<(text: string) => Promise<void>>();

function stubClipboard(value: unknown) {
  Object.defineProperty(navigator, "clipboard", {
    value,
    configurable: true,
  });
}

beforeEach(() => {
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  stubClipboard({ writeText });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("redesign IdCopy", () => {
  it("given the table size > then a 12px mono ID that never wraps, and a 24px copy button", () => {
    render(
      <IdCopy
        id="1234567890120001"
        copyLabel="Copy order ID 1234567890120001"
      />,
    );
    const id = screen.getByText("1234567890120001");
    expect(id.className).toContain("font-ggc-mono");
    expect(id.className).toContain("text-ggc-id");
    expect(id.className).toContain("whitespace-nowrap");

    const button = screen.getByRole("button", {
      name: "Copy order ID 1234567890120001",
    });
    expect(button.getAttribute("title")).toBe("Copy order ID 1234567890120001");
    expect(button.className).toContain("h-6 w-6");
    // margin: -4px 0, so the 16px line keeps its height.
    expect(button.className).toContain("-my-1");
  });

  it("given the body size > then 14px mono that wraps, and a 28px button", () => {
    render(
      <IdCopy id="AGD-90031275" copyLabel="Copy order ID" size="id-body" />,
    );
    expect(screen.getByText("AGD-90031275").className).toContain(
      "text-ggc-id-body",
    );
    expect(
      screen.getByRole("button", { name: "Copy order ID" }).className,
    ).toContain("h-7 w-7");
  });

  it("given a click > then copies the ID, shows the tick and says Copied, then resets", async () => {
    vi.useFakeTimers();
    render(
      <IdCopy
        id="66f1c2a9e4b07d3a1c5e8f20"
        copyLabel="Copy user ID of Somchai Jaidee"
      />,
    );
    const button = screen.getByRole("button", {
      name: "Copy user ID of Somchai Jaidee",
    });
    const iconBefore = button.querySelector("path")?.getAttribute("d");

    await act(async () => {
      fireEvent.click(button);
    });

    expect(writeText).toHaveBeenCalledWith("66f1c2a9e4b07d3a1c5e8f20");
    expect(screen.getByRole("status").textContent).toBe("Copied");
    expect(button.querySelector("path")?.getAttribute("d")).not.toBe(
      iconBefore,
    );
    // The accessible name does not change while copied.
    expect(button.getAttribute("aria-label")).toBe(
      "Copy user ID of Somchai Jaidee",
    );

    act(() => {
      vi.advanceTimersByTime(COPIED_MS);
    });
    expect(screen.getByRole("status").textContent).toBe("");
    expect(button.querySelector("path")?.getAttribute("d")).toBe(iconBefore);
  });

  it("given the clipboard refuses > then says Not copied, never Copied", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    render(<CopyButton value="990000021" label="Copy conversion ID" />);

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Copy conversion ID" }),
      );
    });

    expect(screen.getByRole("status").textContent).toBe("Not copied");
  });

  it("given withText > then the Withdraw panel's boxed 32px Copy: line border, 13px word, and it still copies", async () => {
    render(<CopyButton value="1980.00" label="Copy amount to send" withText />);
    const button = screen.getByRole("button", { name: "Copy amount to send" });
    expect(button.textContent).toBe("Copy");
    expect(button.className.split(/\s+/)).toEqual(
      expect.arrayContaining([
        "h-8",
        "px-3",
        "border",
        "border-ggc-line",
        "rounded-ggc-md",
        "text-ggc-control-sm",
        "text-ggc-ink",
      ]),
    );

    await act(async () => {
      fireEvent.click(button);
    });
    expect(writeText).toHaveBeenCalledWith("1980.00");
    expect(screen.getByRole("status").textContent).toBe("Copied");
  });

  it("given no clipboard API > then says Not copied", async () => {
    stubClipboard(undefined);
    render(<CopyButton value="990000021" label="Copy conversion ID" />);

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Copy conversion ID" }),
      );
    });

    expect(screen.getByRole("status").textContent).toBe("Not copied");
  });
});
