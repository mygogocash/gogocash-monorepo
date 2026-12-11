// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("react-hot-toast", () => ({ default: toastMock }));

import CopyButton, { COPIED_MS } from "./CopyButton";

function stubClipboard(clipboard: unknown) {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: clipboard,
  });
}

/** The kit's focus ring: a 2px accent outline, 2px off the box. Spelled out,
 * not read from SKIN_FOCUS, so a class dropped from it turns these red
 * (CodeRabbit on #8909). */
const KIT_FOCUS = [
  "focus-visible:outline-solid",
  "focus-visible:outline-2",
  "focus-visible:outline-offset-2",
  "focus-visible:outline-ggc-focus",
];

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  toastMock.success.mockReset();
  toastMock.error.mockReset();
});

describe("CopyButton > the classic skin (classic-skin piece)", () => {
  it("given the production mix > then the copy button keeps its classic look", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    render(<CopyButton value="u1" title="Copy user ID" />);

    const button = screen.getByRole("button", { name: "Copy user ID" });
    expect(button).toHaveClass("ml-1.5", "p-0.5", "text-gray-400");
    expect(button).not.toHaveAttribute("aria-label");
  });

  // #9005: the production admin shows classic pages on phones, where the 14px
  // icon with 2px padding was an 18px target. With phoneTarget, below 768px it
  // is a 44px box (the #5707 standard); the desktop classes above are
  // unchanged.
  it("given the production mix and phoneTarget > then below 768px the copy button is a 44px target on a visible chip", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    render(<CopyButton value="u1" title="Copy user ID" phoneTarget />);

    const button = screen.getByRole("button", { name: "Copy user ID" });
    expect(button).toHaveClass(
      "max-md:min-h-11",
      "max-md:min-w-11",
      "max-md:justify-center",
      "max-md:bg-gray-100",
      "dark:max-md:bg-white/[0.06]",
    );
  });

  // A table row keeps its height: the Withdraw detail Details column stacks
  // up to four copy buttons in an 80px row, and 44px boxes there spilled over
  // the rows below on a phone. Without phoneTarget the button stays compact.
  it("given the production mix and no phoneTarget > then the copy button stays compact below 768px", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    render(<CopyButton value="u1" title="Copy user ID" />);

    const button = screen.getByRole("button", { name: "Copy user ID" });
    expect(button).toHaveClass("ml-1.5", "p-0.5");
    expect(button).not.toHaveClass("max-md:min-h-11");
    expect(button).not.toHaveClass("max-md:min-w-11");
    expect(button).not.toHaveClass("max-md:bg-gray-100");
  });

  it("given the skin on > then the icon is a 24px target, 44px below 768px, in the kit's look", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,classic-skin");
    render(<CopyButton value="u1" title="Copy user ID" />);

    const button = screen.getByRole("button", { name: "Copy user ID" });
    // The -4px margins keep a 16px text line, as the kit's table-size copy.
    expect(button).toHaveClass("h-6", "w-6", "-my-1", "max-md:my-0");
    expect(button).toHaveClass("max-md:min-h-11", "max-md:min-w-11");
    // 2px after the value, as the kit's IdCopy: the box's own padding is the
    // gap, so a long value keeps its copy button on the same line.
    expect(button).toHaveClass("ml-0.5", "text-ggc-ink-muted", ...KIT_FOCUS);
    expect(button).not.toHaveClass("ml-1.5", "p-0.5", "text-gray-400");
    expect(button).toHaveAttribute("aria-label", "Copy user ID");
  });

  it("given the skin on and no title > then the icon button is named 'Copy to clipboard'", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,classic-skin");
    render(<CopyButton value="u1" />);

    expect(
      screen.getByRole("button", { name: "Copy to clipboard" }),
    ).toHaveAttribute("aria-label", "Copy to clipboard");
  });

  it("given the skin on and a visible label > then the words name it and it is 24px tall", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,classic-skin");
    render(<CopyButton value="Alice Smith" label="Copy full name" />);

    const button = screen.getByRole("button", { name: "Copy full name" });
    expect(button).not.toHaveAttribute("aria-label");
    expect(button).toHaveClass("min-h-6", "max-md:min-h-11");
    expect(button).not.toHaveClass("py-0.5", "text-gray-400");
  });
});

describe("CopyButton > copying (#9005)", () => {
  it("given a tap > then exactly the value goes on the clipboard, a toast says so, and a parent row does not open", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard({ writeText });
    const onRow = vi.fn();
    render(
      <div onClick={onRow}>
        <CopyButton value="6609840458" title="Copy account number" />
      </div>,
    );

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: "Copy account number" }),
      );
    });

    expect(writeText).toHaveBeenCalledWith("6609840458");
    expect(toastMock.success).toHaveBeenCalledWith(
      "Copied: 6609840458",
      expect.anything(),
    );
    expect(onRow).not.toHaveBeenCalled();
  });

  it("given a copy > then the button shows a tick, and the copy icon again after 1.5s", async () => {
    vi.useFakeTimers();
    stubClipboard({ writeText: vi.fn().mockResolvedValue(undefined) });
    render(<CopyButton value="244.95" title="Copy transfer amount" />);
    const button = screen.getByRole("button", { name: "Copy transfer amount" });
    expect(button).toHaveAttribute("data-copied", "false");

    await act(async () => {
      fireEvent.click(button);
    });
    expect(button).toHaveAttribute("data-copied", "true");

    act(() => {
      vi.advanceTimersByTime(COPIED_MS - 1);
    });
    expect(button).toHaveAttribute("data-copied", "true");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(button).toHaveAttribute("data-copied", "false");
  });

  it("given a second copy before the tick goes > then the tick stays 1.5s from the second copy", async () => {
    vi.useFakeTimers();
    stubClipboard({ writeText: vi.fn().mockResolvedValue(undefined) });
    render(<CopyButton value="244.95" title="Copy transfer amount" />);
    const button = screen.getByRole("button", { name: "Copy transfer amount" });

    await act(async () => {
      fireEvent.click(button);
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    await act(async () => {
      fireEvent.click(button);
    });

    // 2000ms after the first copy: its timer would have cleared the tick.
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(button).toHaveAttribute("data-copied", "true");
    act(() => {
      vi.advanceTimersByTime(COPIED_MS - 1000);
    });
    expect(button).toHaveAttribute("data-copied", "false");
  });

  it("given the button goes away before the copy lands > then the toast still says so and no tick timer is left running", async () => {
    vi.useFakeTimers();
    let land: () => void = () => {};
    stubClipboard({
      writeText: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            land = resolve;
          }),
      ),
    });
    const { unmount } = render(
      <CopyButton value="244.95" title="Copy transfer amount" />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Copy transfer amount" }),
    );
    unmount();
    const timersBefore = vi.getTimerCount();

    await act(async () => {
      land();
    });

    expect(toastMock.success).toHaveBeenCalledWith(
      "Copied: 244.95",
      expect.anything(),
    );
    expect(vi.getTimerCount()).toBe(timersBefore);
  });

  it("given a browser with no clipboard > then an error toast, no tick, and nothing throws", async () => {
    stubClipboard(undefined);
    render(<CopyButton value="u1" title="Copy user ID" />);
    const button = screen.getByRole("button", { name: "Copy user ID" });

    await act(async () => {
      fireEvent.click(button);
    });

    expect(toastMock.error).toHaveBeenCalledTimes(1);
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(button).toHaveAttribute("data-copied", "false");
  });

  it("given a refused clipboard > then an error toast and no tick", async () => {
    stubClipboard({ writeText: vi.fn().mockRejectedValue(new Error("no")) });
    render(<CopyButton value="u1" title="Copy user ID" />);
    const button = screen.getByRole("button", { name: "Copy user ID" });

    await act(async () => {
      fireEvent.click(button);
    });

    expect(toastMock.error).toHaveBeenCalledWith(
      "Clipboard access denied",
      expect.anything(),
    );
    expect(button).toHaveAttribute("data-copied", "false");
  });

  // Safari can throw NotAllowedError from writeText during the tap itself,
  // instead of returning a refused promise.
  it("given a clipboard that throws during the tap > then an error toast, no tick, and nothing throws", async () => {
    stubClipboard({
      writeText: vi.fn(() => {
        throw new Error("NotAllowedError");
      }),
    });
    render(<CopyButton value="u1" title="Copy user ID" />);
    const button = screen.getByRole("button", { name: "Copy user ID" });

    await act(async () => {
      fireEvent.click(button);
    });

    expect(toastMock.error).toHaveBeenCalledWith(
      "Clipboard access denied",
      expect.anything(),
    );
    expect(toastMock.success).not.toHaveBeenCalled();
    expect(button).toHaveAttribute("data-copied", "false");
  });

  // AdminListCard opens its row on Enter or Space from anywhere inside the
  // card, so a keyboard user pressing a copy button in a card also opened the
  // payout dialog. The button keeps its own activation keys; Escape still
  // reaches a dialog or menu around it.
  it("given Enter or Space on the button > then a parent's key handler never sees it, and Escape still does", () => {
    const onKey = vi.fn();
    render(
      <div onKeyDown={(event) => onKey(event.key)}>
        <CopyButton value="u1" title="Copy user ID" />
      </div>,
    );
    const button = screen.getByRole("button", { name: "Copy user ID" });

    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyDown(button, { key: " " });
    expect(onKey).not.toHaveBeenCalled();

    fireEvent.keyDown(button, { key: "Escape" });
    expect(onKey).toHaveBeenCalledWith("Escape");
  });

  it("given a form around it > then a tap never submits the form", async () => {
    stubClipboard({ writeText: vi.fn().mockResolvedValue(undefined) });
    const onSubmit = vi.fn((event: { preventDefault: () => void }) =>
      event.preventDefault(),
    );
    render(
      <form onSubmit={onSubmit}>
        <CopyButton value="u1" title="Copy user ID" />
      </form>,
    );
    const button = screen.getByRole("button", { name: "Copy user ID" });
    expect(button).toHaveAttribute("type", "button");

    await act(async () => {
      fireEvent.click(button);
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
