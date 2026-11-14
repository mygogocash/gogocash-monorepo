// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MotionReadyProbe, waitForMotion } from "../testing/motion";
import DetailPanel from "./DetailPanel";
import KeyShownOnce from "./KeyShownOnce";
import MotionRoot, { KitPresence } from "./MotionRoot";

const KEY = "ggc_test_000000000000000000000000";
const TITLE = "New test key for MiniPay";
const TICK = "I copied the key and kept it somewhere safe.";

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** A page that drops its copy of the key in onDone, as the card asks. */
function Page({ onDone }: { onDone: () => void }) {
  const [secret, setSecret] = useState<string | null>(KEY);
  return secret ? (
    <KeyShownOnce
      title={TITLE}
      secret={secret}
      onDone={() => {
        onDone();
        setSecret(null);
      }}
    />
  ) : (
    <p>No key on screen</p>
  );
}

/** Page 75: the partner's side panel is open, and its button opens the key. */
function Panel({
  showKey,
  onPanelClose,
  onDone,
}: {
  showKey: boolean;
  onPanelClose: () => void;
  onDone: () => void;
}) {
  return (
    <DetailPanel open title="MiniPay" onClose={onPanelClose}>
      <button type="button">Make a test key</button>
      {showKey ? (
        <KeyShownOnce title={TITLE} secret={KEY} onDone={onDone} />
      ) : null}
    </DetailPanel>
  );
}

/** Opens the panel first, focuses its button, then opens the key dialog. */
function openFromPanel() {
  const onPanelClose = vi.fn();
  const onDone = vi.fn();
  const view = render(
    <Panel showKey={false} onPanelClose={onPanelClose} onDone={onDone} />,
  );
  const opener = screen.getByRole("button", { name: "Make a test key" });
  opener.focus();
  view.rerender(<Panel showKey onPanelClose={onPanelClose} onDone={onDone} />);
  return { onPanelClose, onDone, opener };
}

describe("redesign KeyShownOnce", () => {
  it("given a new key > then a modal dialog named by its title and described by the warning, with the key, Copy focused and Done off", () => {
    render(
      <KeyShownOnce
        title={TITLE}
        description="Test key · made 28/10/2026 · 14:05"
        secret={KEY}
        onDone={() => {}}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: TITLE });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleDescription(/only time this key is shown/);
    expect(within(dialog).getByText(KEY).className).toContain("font-ggc-mono");
    expect(
      within(dialog).getByText("Test key · made 28/10/2026 · 14:05"),
    ).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeDisabled();
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Copy the key" }),
    );
  });

  it("given Copy > then the key goes to the clipboard", async () => {
    render(<KeyShownOnce title={TITLE} secret={KEY} onDone={() => {}} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy the key" }));
    });
    expect(writeText).toHaveBeenCalledWith(KEY);
  });

  it("given Done > then it stays off until the tick, then it closes, calls onDone once, and the key leaves the page", () => {
    const onDone = vi.fn();
    render(<Page onDone={onDone} />);
    const done = screen.getByRole("button", { name: "Done" });
    fireEvent.click(done);
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: TICK }));
    expect(done).toBeEnabled();
    fireEvent.click(done);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("No key on screen")).toBeTruthy();
    expect(document.body.textContent).not.toContain(KEY);
  });

  it("given a parent that keeps passing the same key after Done > then the key never shows again, because it left state", () => {
    const onDone = vi.fn();
    const { rerender } = render(
      <KeyShownOnce title={TITLE} secret={KEY} onDone={onDone} />,
    );
    fireEvent.click(screen.getByRole("checkbox", { name: TICK }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    rerender(<KeyShownOnce title={TITLE} secret={KEY} onDone={onDone} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.textContent).not.toContain(KEY);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("given a server render > then nothing at all, so the key never reaches server HTML (the client-only guard)", () => {
    const html = renderToString(
      <KeyShownOnce title={TITLE} secret={KEY} onDone={() => {}} />,
    );
    expect(html).toBe("");
  });

  it("given a page wrapper that keeps a transform > then the dialog is portaled to document.body, outside it (lesson 1)", () => {
    render(
      <div data-testid="page" style={{ transform: "translateY(0)" }}>
        <KeyShownOnce title={TITLE} secret={KEY} onDone={() => {}} />
      </div>,
    );
    const dialog = screen.getByRole("dialog", { name: TITLE });
    expect(screen.getByTestId("page").contains(dialog)).toBe(false);
    expect(dialog.parentElement?.parentElement).toBe(document.body);
    expect(dialog.parentElement?.className).toContain("fixed");
  });

  it("given Escape before the tick > then the default is prevented, the side panel under it stays open, the key stays, and focus goes to the tick (lesson 2)", () => {
    const { onPanelClose, onDone } = openFromPanel();
    const copy = screen.getByRole("button", { name: "Copy the key" });
    expect(document.activeElement).toBe(copy);
    expect(fireEvent.keyDown(copy, { key: "Escape" })).toBe(false);
    expect(onPanelClose).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: TITLE })).toBeTruthy();
    expect(screen.getByText(KEY)).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("checkbox", { name: TICK }),
    );
  });

  it("given Escape after the tick > then it is Done: onDone once, focus back on the opener, and the side panel still open (lesson 2)", () => {
    const { onPanelClose, onDone, opener } = openFromPanel();
    const tick = screen.getByRole("checkbox", { name: TICK });
    fireEvent.click(tick);
    fireEvent.keyDown(tick, { key: "Escape" });
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onPanelClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: TITLE })).toBeNull();
    expect(screen.getByRole("dialog", { name: "MiniPay" })).toBeTruthy();
    expect(document.activeElement).toBe(opener);
    expect(document.body.textContent).not.toContain(KEY);
  });

  it("given Tab on the last control or Shift+Tab on the first > then focus wraps inside the dialog", () => {
    render(<KeyShownOnce title={TITLE} secret={KEY} onDone={() => {}} />);
    fireEvent.click(screen.getByRole("checkbox", { name: TICK }));
    const copy = screen.getByRole("button", { name: "Copy the key" });
    const done = screen.getByRole("button", { name: "Done" });
    done.focus();
    fireEvent.keyDown(done, { key: "Tab" });
    expect(document.activeElement).toBe(copy);
    fireEvent.keyDown(copy, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(done);
  });

  it("given Done still off before the tick > then Tab on the tick wraps to Copy and Shift+Tab on Copy goes to the tick, never to the off Done", () => {
    render(<KeyShownOnce title={TITLE} secret={KEY} onDone={() => {}} />);
    const copy = screen.getByRole("button", { name: "Copy the key" });
    const tick = screen.getByRole("checkbox", { name: TICK });
    expect(screen.getByRole("button", { name: "Done" })).toBeDisabled();
    tick.focus();
    fireEvent.keyDown(tick, { key: "Tab" });
    expect(document.activeElement).toBe(copy);
    fireEvent.keyDown(copy, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(tick);
  });

  it("given focus on the dialog itself > then Tab enters at the first control", () => {
    render(<KeyShownOnce title={TITLE} secret={KEY} onDone={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: TITLE });
    expect(dialog).toHaveAttribute("tabindex", "-1");
    dialog.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Copy the key" }),
    );
  });

  it("given a press on the dimmed page > then focus stays where it is (#4454); a press inside the dialog is left alone", () => {
    render(<KeyShownOnce title={TITLE} secret={KEY} onDone={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: TITLE });
    const scrim = dialog.parentElement as HTMLElement;
    // fireEvent returns false when a handler called preventDefault.
    expect(fireEvent.mouseDown(scrim)).toBe(false);
    expect(fireEvent.mouseDown(screen.getByText(KEY))).toBe(true);
    expect(fireEvent.mouseDown(dialog)).toBe(true);
  });

  it("given a short window > then the dialog is no taller than it and scrolls inside itself, so Done stays reachable at 200% zoom", () => {
    render(<KeyShownOnce title={TITLE} secret={KEY} onDone={() => {}} />);
    const dialog = screen.getByRole("dialog", { name: TITLE });
    expect(dialog.className).toContain("max-h-full");
    expect(dialog.className).toContain("overflow-y-auto");
  });

  it("given focus moved behind the dialog (Cmd/Ctrl+K to the search box) > then it comes back to the control that had it (#5309)", () => {
    render(
      <>
        <input type="search" aria-label="Search linked records" />
        <KeyShownOnce title={TITLE} secret={KEY} onDone={() => {}} />
      </>,
    );
    const copy = screen.getByRole("button", { name: "Copy the key" });
    expect(document.activeElement).toBe(copy);
    screen.getByRole("searchbox", { name: "Search linked records" }).focus();
    expect(document.activeElement).toBe(copy);
  });

  it("given ten minutes with nothing pressed > then it is still open: it never closes by itself (lesson 4)", () => {
    vi.useFakeTimers();
    render(<KeyShownOnce title={TITLE} secret={KEY} onDone={() => {}} />);
    act(() => {
      vi.advanceTimersByTime(10 * 60 * 1000);
    });
    expect(screen.getByRole("dialog", { name: TITLE })).toBeTruthy();
    expect(screen.getByText(KEY)).toBeTruthy();
  });
});

/**
 * #5709 M2 (review round 1, M1): inside the frame's loaded MotionRoot, Done
 * plays the dialog's exit, whether the page draws the dialog in KitPresence
 * and drops it, as PartnerKeysSection does, or keeps passing the key. Focus
 * is back on the opener at once, the leaving dialog takes no focus, keys or
 * presses, and once it has faded the key has left the page for good.
 */
describe("redesign KeyShownOnce motion (#5709 M2)", () => {
  /** A page that draws the dialog in KitPresence and drops its key in onDone. */
  function PresencePage({ onDone }: { onDone: () => void }) {
    const [secret, setSecret] = useState<string | null>(null);
    return (
      <>
        <button type="button" onClick={() => setSecret(KEY)}>
          Make a test key
        </button>
        <KitPresence>
          {secret ? (
            <KeyShownOnce
              key={secret}
              title={TITLE}
              secret={secret}
              onDone={() => {
                onDone();
                setSecret(null);
              }}
            />
          ) : null}
        </KitPresence>
      </>
    );
  }

  /** A page that keeps passing the key after Done. */
  function KeepingPage({ onDone }: { onDone: () => void }) {
    const [shown, setShown] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setShown(true)}>
          Make a test key
        </button>
        {shown ? (
          <KeyShownOnce title={TITLE} secret={KEY} onDone={onDone} />
        ) : null}
      </>
    );
  }

  async function openInMotion(page: ReactNode) {
    render(
      <MotionRoot>
        <MotionReadyProbe />
        {page}
      </MotionRoot>,
    );
    await waitForMotion();
    const opener = screen.getByRole("button", { name: "Make a test key" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole("dialog", { name: TITLE });
    return { opener, dialog, scrim: dialog.parentElement as HTMLElement };
  }

  it.each([
    ["drawn in KitPresence by a page that drops the key", "presence"],
    ["kept on a page that keeps passing the key", "keeping"],
  ])(
    "given Done %s in a loaded motion root > then focus is back on the opener at once, the leaving dialog is inert, hidden from assistive tech and deaf to Escape, and once it has faded the key has left the page and never comes back",
    async (_, kind) => {
      const onDone = vi.fn();
      const { opener, dialog, scrim } = await openInMotion(
        kind === "presence" ? (
          <PresencePage onDone={onDone} />
        ) : (
          <KeepingPage onDone={onDone} />
        ),
      );
      fireEvent.click(screen.getByRole("checkbox", { name: TICK }));
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(opener).toHaveFocus();
      expect(dialog.isConnected).toBe(true);
      expect(scrim.hasAttribute("inert")).toBe(true);
      expect(scrim.getAttribute("aria-hidden")).toBe("true");
      expect(screen.queryByRole("dialog")).toBeNull();
      fireEvent.keyDown(document, { key: "Escape" });
      expect(onDone).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(dialog.isConnected).toBe(false), {
        timeout: 5000,
      });
      expect(document.body.textContent).not.toContain(KEY);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(opener).toHaveFocus();
    },
  );

  it("given a key opened in a loaded motion root, its own KitPresence mounting with it > then the scrim fades in from nothing and the dialog rises from 96% (review round 3 of PR #5748, L3)", async () => {
    const { dialog, scrim } = await openInMotion(
      <KeepingPage onDone={vi.fn()} />,
    );
    expect(scrim.style.opacity).toBe("0");
    expect(dialog.style.transform).toBe("translateY(6%) scale(0.96)");
    await waitFor(
      () => {
        expect(scrim.style.opacity).toBe("1");
        expect(dialog.style.transform).toBe("none");
      },
      { timeout: 5000 },
    );
  });

  it("given Done with no motion root (a page outside the frame) > then the dialog and the key leave the page in the same render, as before", () => {
    const onDone = vi.fn();
    render(<KeepingPage onDone={onDone} />);
    fireEvent.click(screen.getByRole("button", { name: "Make a test key" }));
    const dialog = screen.getByRole("dialog", { name: TITLE });
    fireEvent.click(screen.getByRole("checkbox", { name: TICK }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(dialog.isConnected).toBe(false);
    expect(document.body.textContent).not.toContain(KEY);
  });
});
