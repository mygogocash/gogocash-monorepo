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

  it("given a phone below 768px > then both copy buttons are 44px touch targets, and from 768px they keep the 24px and 28px look", () => {
    for (const [size, desktop] of [
      ["id", "h-6 w-6"],
      ["id-body", "h-7 w-7"],
    ] as const) {
      const { unmount } = render(
        <IdCopy id="AGD-90031275" copyLabel="Copy order ID" size={size} />,
      );
      const classes = screen
        .getByRole("button", { name: "Copy order ID" })
        .className.split(/\s+/);
      // The 44px comes from the phone variant only (#5707): nothing is added
      // without `max-md:`, so the desktop box is the one it always was.
      expect(classes).toEqual(
        expect.arrayContaining([
          "max-md:min-h-11",
          "max-md:min-w-11",
          ...desktop.split(" "),
        ]),
      );
      expect(classes).not.toContain("min-h-11");
      expect(classes).not.toContain("min-w-11");
      unmount();
    }
  });

  it("given the table size on a phone > then the button's pull-up margin is off, so the 44px box does not sit on the next line", () => {
    render(<IdCopy id="AGD-90031275" copyLabel="Copy order ID" />);
    expect(
      screen.getByRole("button", { name: "Copy order ID" }).className,
    ).toContain("max-md:my-0");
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

  it("given withText on a phone below 768px > then the boxed Copy is a 44px touch target, and from 768px it keeps the 32px box (#5789 review r1, L1)", () => {
    render(<CopyButton value="1980.00" label="Copy amount to send" withText />);
    const classes = screen
      .getByRole("button", { name: "Copy amount to send" })
      .className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(["h-8", "max-md:min-h-11"]));
    // The word makes it wider than 44px already; nothing unprefixed changes
    // the desktop box.
    expect(classes).not.toContain("min-h-11");
  });

  it("given the 36px size (the error kit's Ref row) on a phone below 768px > then it is a 44px touch target, and from 768px it keeps the 36px box", () => {
    render(<CopyButton value="req-1" label="Copy reference" size={36} />);
    const classes = screen
      .getByRole("button", { name: "Copy reference" })
      .className.split(/\s+/);
    expect(classes).toEqual(
      expect.arrayContaining([
        "h-9",
        "w-9",
        "max-md:min-h-11",
        "max-md:min-w-11",
      ]),
    );
    expect(classes).not.toContain("min-h-11");
    expect(classes).not.toContain("min-w-11");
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
