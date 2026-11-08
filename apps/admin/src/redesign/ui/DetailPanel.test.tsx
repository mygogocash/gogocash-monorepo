// @vitest-environment happy-dom
/**
 * The DetailPanel card: the 440px side panel as a non-modal dialog. Its
 * header, the Filed line, Escape, and where focus goes on open and close.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { formatDateTimeLine } from "../format";
import { MotionReadyProbe, stubMedia, waitForMotion } from "../testing/motion";
import DetailPanel, { DetailPanelSection } from "./DetailPanel";
import MotionRoot from "./MotionRoot";
import StatusPill from "./StatusPill";

afterEach(() => {
  cleanup();
});

const FILED = new Date(2026, 9, 14, 20, 41);

function List({ onClose }: { onClose?: () => void }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const titles: Record<string, string> = {
    a: "Shopee TH · 1,290.00 THB",
    b: "Lazada TH · 860.00 THB",
  };
  return (
    <div className="relative">
      <button type="button" onClick={() => setOpenId("a")}>
        Review Shopee
      </button>
      <button type="button" onClick={() => setOpenId("b")}>
        Review Lazada
      </button>
      <DetailPanel
        open={openId !== null}
        recordId={openId ?? undefined}
        title={openId ? titles[openId] : ""}
        status={<StatusPill status="New" />}
        filedAt={FILED}
        closeLabel="Close claim"
        onClose={() => {
          setOpenId(null);
          onClose?.();
        }}
      >
        <DetailPanelSection title="Progress">
          <p>Steps</p>
        </DetailPanelSection>
        <button type="button">Add note</button>
      </DetailPanel>
    </div>
  );
}

describe("DetailPanel", () => {
  it("closed > renders nothing", () => {
    render(
      <DetailPanel open={false} title="Shopee TH" onClose={() => {}}>
        <p>Body</p>
      </DetailPanel>,
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Body")).toBeNull();
  });

  it("open > a dialog named by its title, with the status pill and the Filed line", () => {
    render(
      <DetailPanel
        open
        title="Shopee TH · 1,290.00 THB"
        status={<StatusPill status="New" />}
        filedAt={FILED}
        closeLabel="Close claim"
        onClose={() => {}}
      >
        <p>Body</p>
      </DetailPanel>,
    );

    const dialog = screen.getByRole("dialog", {
      name: "Shopee TH · 1,290.00 THB",
    });
    expect(dialog).not.toHaveAttribute("aria-modal", "true");
    expect(
      screen.getByRole("heading", {
        level: 2,
        name: "Shopee TH · 1,290.00 THB",
      }),
    ).toBeTruthy();
    expect(screen.getByText("New")).toBeTruthy();
    expect(screen.getByText("Filed 14/10/2026 · 20:41").className).toContain(
      "text-ggc-ink-faint",
    );
    const close = screen.getByRole("button", { name: "Close claim" });
    expect(close).toHaveAttribute("title", "Close claim");
  });

  it("the card's frame: 440px from the right, full height, line border and the panel shadow, no scrim", () => {
    render(
      <DetailPanel open title="Shopee TH" onClose={() => {}}>
        <p>Body</p>
      </DetailPanel>,
    );

    const dialog = screen.getByRole("dialog");
    for (const token of [
      "absolute",
      "top-0",
      "right-0",
      "bottom-0",
      "w-[440px]",
      "max-w-full",
      "border-l",
      "shadow-ggc-panel",
    ]) {
      expect(dialog.className).toContain(token);
    }
    // One sibling-free panel: nothing dims the list behind it.
    expect(dialog.parentElement?.children).toHaveLength(1);
  });

  it.each([
    ["the default", undefined],
    ["compact", "compact"],
    ["roomy", "roomy"],
  ] as const)(
    "%s density > one width from 768px, 440px, on every page (28 Oct, #4194), never wider than its column; below 768px the window's width (#5707 S10)",
    (_name, density) => {
      render(
        <DetailPanel
          open
          density={density}
          title="Shopee TH"
          onClose={() => {}}
        >
          <p>Body</p>
        </DetailPanel>,
      );

      // Every class that sets a width, breakpoint variants included
      // (`sm:w-…`, `lg:min-w-…`): 440px from 768px, the full width below,
      // capped at the column.
      const classes = screen.getByRole("dialog").className.split(/\s+/);
      expect(classes.filter((c) => /(^|:)(min-|max-)?w-/.test(c))).toEqual([
        "w-full",
        "md:w-[440px]",
        "max-w-full",
      ]);
      // The full-screen sheet keeps its footer clear of the home bar.
      expect(classes).toContain("max-md:pb-[env(safe-area-inset-bottom,0px)]");
      expect(classes.filter((c) => /(^|:)p[by]?-/.test(c))).toEqual([
        "max-md:pb-[env(safe-area-inset-bottom,0px)]",
      ]);
    },
  );

  it("slides in, and the slide is off under reduced motion", () => {
    render(
      <DetailPanel open title="Shopee TH" onClose={() => {}}>
        <p>Body</p>
      </DetailPanel>,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.className).toContain("starting:translate-x-full");
    expect(dialog.className).toContain("transition-transform");
    expect(dialog.className).toContain("motion-reduce:transition-none");
    // The kit's motion tokens (#5709): 200 ms on the enter curve.
    const classes = dialog.className.split(/\s+/);
    expect(classes).toEqual(
      expect.arrayContaining(["duration-ggc-small", "ease-ggc-enter"]),
    );
  });

  it("opening moves focus into the panel; closing returns it to the opener", async () => {
    const user = userEvent.setup();
    render(<List />);

    const opener = screen.getByRole("button", { name: "Review Shopee" });
    await user.click(opener);
    expect(screen.getByRole("dialog")).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Close claim" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
  });

  it("Escape closes the panel and focus goes back to the opener", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<List onClose={onClose} />);

    const opener = screen.getByRole("button", { name: "Review Shopee" });
    await user.click(opener);
    await user.keyboard("{Escape}");

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
  });

  it("an Escape something inside already handled does not close the panel", () => {
    const onClose = vi.fn();
    render(
      <DetailPanel open title="Shopee TH" onClose={onClose}>
        <input
          aria-label="Note"
          onKeyDown={(event) => {
            if (event.key === "Escape") event.preventDefault();
          }}
        />
      </DetailPanel>,
    );

    const note = screen.getByRole("textbox", { name: "Note" });
    note.focus();
    note.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(onClose).not.toHaveBeenCalled();
  });

  it("switching to another record from the list moves focus back in, and closing returns to the latest opener", async () => {
    const user = userEvent.setup();
    render(<List />);

    await user.click(screen.getByRole("button", { name: "Review Shopee" }));
    const second = screen.getByRole("button", { name: "Review Lazada" });
    await user.click(second);

    expect(
      screen.getByRole("dialog", { name: "Lazada TH · 860.00 THB" }),
    ).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(second).toHaveFocus();
  });

  it("Tab from the panel reaches its close button and body controls", async () => {
    const user = userEvent.setup();
    render(<List />);

    await user.click(screen.getByRole("button", { name: "Review Shopee" }));
    await user.tab();
    expect(screen.getByRole("button", { name: "Close claim" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Add note" })).toHaveFocus();
  });

  it("filedClock='bangkok' > the Filed line on the Bangkok clock, for a page whose rows are (review M2 on #5806)", () => {
    // 14:15 UTC is 21:15 in Bangkok, whatever the run's zone.
    const at = "2026-11-01T14:15:00.000Z";
    const { rerender } = render(
      <DetailPanel
        open
        title="Fee rate changed"
        filedAt={at}
        filedClock="bangkok"
        onClose={() => {}}
      >
        <p>Body</p>
      </DetailPanel>,
    );
    expect(screen.getByText("Filed 01/11/2026 · 21:15")).toBeTruthy();
    // Without it, the viewer's own clock, as every list cell prints it.
    rerender(
      <DetailPanel
        open
        title="Fee rate changed"
        filedAt={at}
        onClose={() => {}}
      >
        <p>Body</p>
      </DetailPanel>,
    );
    expect(screen.getByText(`Filed ${formatDateTimeLine(at)}`)).toBeTruthy();
  });

  it("no filedAt > no Filed line", () => {
    render(
      <DetailPanel open title="Shopee TH" onClose={() => {}}>
        <p>Body</p>
      </DetailPanel>,
    );

    expect(screen.queryByText(/^Filed/)).toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  });

  it("a footer sits under the scrolling body, outside it (Page 2's Back / Yes, approve)", () => {
    render(
      <DetailPanel
        open
        title="Review withdrawal"
        onClose={() => {}}
        footer={<button type="button">Yes, approve</button>}
      >
        <p>Body</p>
      </DetailPanel>,
    );

    const body = screen.getByText("Body").parentElement as HTMLElement;
    const confirm = screen.getByRole("button", { name: "Yes, approve" });
    expect(body.className).toContain("overflow-y-auto");
    expect(body.contains(confirm)).toBe(false);
    expect(confirm.parentElement?.className).toContain("border-t");
  });

  it("no footer > no footer row", () => {
    const { container } = render(
      <DetailPanel open title="Shopee TH" onClose={() => {}}>
        <p>Body</p>
      </DetailPanel>,
    );
    expect(container.querySelectorAll(".border-t")).toHaveLength(0);
  });

  it("roomy (the Withdraw board's panel) > 440px, 20px header top, 4px under the title, 20px body with 20px gaps, 8px footer gap", () => {
    render(
      <DetailPanel
        open
        density="roomy"
        title="Review withdrawal"
        closeLabel="Close withdrawal"
        onClose={() => {}}
        footer={<button type="button">Close</button>}
      >
        <p>Body</p>
      </DetailPanel>,
    );

    const classes = (el: Element | null | undefined) =>
      (el?.className ?? "").split(/\s+/);
    const dialog = screen.getByRole("dialog");
    expect(classes(dialog)).toContain("md:w-[440px]");
    expect(classes(dialog)).not.toContain("md:w-[460px]");
    const heading = screen.getByRole("heading", { name: "Review withdrawal" });
    const header = heading.closest(".border-b");
    expect(classes(header)).toEqual(
      expect.arrayContaining(["px-5", "pt-5", "pb-4"]),
    );
    expect(classes(heading.parentElement?.parentElement)).toContain("gap-1");
    const body = screen.getByText("Body").parentElement;
    expect(classes(body)).toEqual(expect.arrayContaining(["p-5", "gap-5"]));
    const footer = screen.getByRole("button", { name: "Close" }).parentElement;
    expect(classes(footer)).toEqual(expect.arrayContaining(["gap-2", "px-5"]));
  });

  it("roomy > the close button is boxed, as that board draws it: line border, muted icon", () => {
    render(
      <DetailPanel
        open
        density="roomy"
        title="Review withdrawal"
        closeLabel="Close withdrawal"
        onClose={() => {}}
      >
        <p>Body</p>
      </DetailPanel>,
    );

    const close = screen.getByRole("button", { name: "Close withdrawal" });
    const classes = close.className.split(/\s+/);
    expect(classes).toEqual(
      expect.arrayContaining([
        "border",
        "border-ggc-line",
        "text-ggc-ink-muted",
      ]),
    );
    expect(classes).not.toContain("border-0");
    expect(classes).not.toContain("text-ggc-ink");
  });

  it("meta > sits in the header under the title row (the member and their links)", () => {
    render(
      <DetailPanel
        open
        title="Review withdrawal"
        meta={<span>somchai.p · somchai@example.com</span>}
        onClose={() => {}}
      >
        <p>Body</p>
      </DetailPanel>,
    );

    const heading = screen.getByRole("heading", { name: "Review withdrawal" });
    const header = heading.closest(".border-b") as HTMLElement;
    expect(
      header.contains(screen.getByText("somchai.p · somchai@example.com")),
    ).toBe(true);
  });

  it("DetailPanelSection titles its block with an h3", () => {
    render(
      <DetailPanelSection
        title="Admin notes"
        aside={<button type="button">Add note</button>}
      >
        <p>Note body</p>
      </DetailPanelSection>,
    );

    const heading = screen.getByRole("heading", {
      level: 3,
      name: "Admin notes",
    });
    expect(heading.className).toContain("text-ggc-card-title");
    expect(screen.getByRole("button", { name: "Add note" })).toBeTruthy();
    expect(screen.getByText("Note body")).toBeTruthy();
  });
});

/**
 * #5709 M2: inside the frame's MotionRoot, once motion has loaded, the panel
 * slides and fades in from its right edge and slides out again on close.
 * Focus moves in on open and back to the opener on close at once, never after
 * the motion, and the leaving panel takes no focus, keys or presses.
 */
describe("DetailPanel motion (#5709 M2)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function renderInMotion() {
    render(
      <MotionRoot>
        <MotionReadyProbe />
        <List />
      </MotionRoot>,
    );
    await waitForMotion();
    return screen.getByRole("button", { name: "Review Shopee" });
  }

  /** A press on a focused button, before any frame of motion has run. */
  function press(button: HTMLElement) {
    button.focus();
    fireEvent.click(button);
  }

  it("given a panel opening > then it slides and fades in from its right edge with focus in it from the first frame, and its CSS slide is off so the two never fight", async () => {
    const opener = await renderInMotion();
    press(opener);
    const panel = screen.getByRole("dialog");
    expect(panel).toHaveFocus();
    expect(panel.style.transform).toBe("translateX(100%)");
    expect(panel.style.opacity).toBe("0");
    const classes = panel.className.split(/\s+/);
    for (const css of [
      "starting:translate-x-full",
      "transition-transform",
      "duration-ggc-small",
      "ease-ggc-enter",
    ]) {
      expect(classes).not.toContain(css);
    }
    await waitFor(
      () => {
        expect(panel.style.transform).toBe("none");
        expect(panel.style.opacity).toBe("1");
      },
      { timeout: 5000 },
    );
    expect(panel).toHaveFocus();
  });

  it("given a page that mounts the panel already open (a row's own panel), its KitPresence mounting with it > then it still slides and fades in from its right edge (review round 3 of PR #5748, L3)", async () => {
    function MountsOpen() {
      const [row, setRow] = useState<string | null>(null);
      return (
        <>
          <button type="button" onClick={() => setRow("a")}>
            Review Shopee
          </button>
          {row ? (
            <DetailPanel
              open
              title="Shopee TH · 1,290.00 THB"
              closeLabel="Close claim"
              onClose={() => setRow(null)}
            >
              <p>Steps</p>
            </DetailPanel>
          ) : null}
        </>
      );
    }
    render(
      <MotionRoot>
        <MotionReadyProbe />
        <MountsOpen />
      </MotionRoot>,
    );
    await waitForMotion();
    press(screen.getByRole("button", { name: "Review Shopee" }));
    const panel = screen.getByRole("dialog");
    expect(panel).toHaveFocus();
    expect(panel.style.transform).toBe("translateX(100%)");
    expect(panel.style.opacity).toBe("0");
    await waitFor(
      () => {
        expect(panel.style.transform).toBe("none");
        expect(panel.style.opacity).toBe("1");
      },
      { timeout: 5000 },
    );
  });

  it("given the panel closed > then focus is back on the opener at once, and the leaving panel is inert, hidden from assistive tech, deaf to Escape, and gone once it has slid out", async () => {
    const onClose = vi.fn();
    render(
      <MotionRoot>
        <MotionReadyProbe />
        <List onClose={onClose} />
      </MotionRoot>,
    );
    await waitForMotion();
    const opener = screen.getByRole("button", { name: "Review Shopee" });
    press(opener);
    const panel = screen.getByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Close claim" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(opener).toHaveFocus();
    expect(panel.isConnected).toBe(true);
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(panel.getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(panel.isConnected).toBe(false), {
      timeout: 5000,
    });
    expect(opener).toHaveFocus();
  });

  it("given the panel opened again while it slides out > then it comes back, takes focus, and Escape closes it to the latest opener", async () => {
    const opener = await renderInMotion();
    press(opener);
    fireEvent.click(screen.getByRole("button", { name: "Close claim" }));
    const second = screen.getByRole("button", { name: "Review Lazada" });
    press(second);
    const panel = screen.getByRole("dialog", {
      name: "Lazada TH · 860.00 THB",
    });
    expect(panel.hasAttribute("inert")).toBe(false);
    expect(panel).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(second).toHaveFocus();
  });

  /** The panel's answer line, which takes focus as it appears, as Held's does. */
  function AnswerLine() {
    const ref = useRef<HTMLParagraphElement>(null);
    useEffect(() => {
      ref.current?.focus();
    }, []);
    return (
      <p ref={ref} role="alert" tabIndex={-1}>
        This record changed.
      </p>
    );
  }

  /** The panel's decision, which shows its own answer line once it is sent. */
  function Decision({ onDecided }: { onDecided: () => void }) {
    const [answered, setAnswered] = useState(false);
    return (
      <>
        {answered ? <AnswerLine /> : null}
        <button
          type="button"
          onClick={() => {
            setAnswered(true);
            onDecided();
          }}
        >
          Keep on hold
        </button>
      </>
    );
  }

  /**
   * A list whose decision drops the open row, its Review button with it,
   * while the decision in the closing panel shows its answer line.
   */
  function DroppingList() {
    const [open, setOpen] = useState(false);
    const [listed, setListed] = useState(true);
    return (
      <div className="relative">
        {listed ? (
          <button type="button" onClick={() => setOpen(true)}>
            Review Shopee
          </button>
        ) : null}
        <DetailPanel
          open={open}
          title="Shopee TH"
          onClose={() => setOpen(false)}
        >
          <Decision
            onDecided={() => {
              setListed(false);
              setOpen(false);
            }}
          />
        </DetailPanel>
      </div>
    );
  }

  it.each([
    ["in a loaded motion root", true],
    ["with no motion root", false],
  ])(
    "given the panel closed %s while its opener has left the page (a re-read dropped the row) > then focus leaves the panel for the page body at once, where the page can take it, and a line in the leaving panel cannot take it back (Held conversions, #5218)",
    async (_, inRoot) => {
      render(
        inRoot ? (
          <MotionRoot>
            <MotionReadyProbe />
            <DroppingList />
          </MotionRoot>
        ) : (
          <DroppingList />
        ),
      );
      if (inRoot) await waitForMotion();
      press(screen.getByRole("button", { name: "Review Shopee" }));
      const panel = screen.getByRole("dialog");
      press(screen.getByRole("button", { name: "Keep on hold" }));
      if (inRoot) expect(panel.isConnected).toBe(true);
      expect(document.activeElement).toBe(document.body);
    },
  );

  it("given no motion root (a page outside the frame) > then the panel is drawn in place with its CSS slide, never held at a first frame", () => {
    render(
      <DetailPanel open title="Shopee TH" onClose={() => {}}>
        <p>Body</p>
      </DetailPanel>,
    );
    const panel = screen.getByRole("dialog");
    expect(panel.getAttribute("style")).toBeNull();
    expect(panel.className.split(/\s+/)).toContain("starting:translate-x-full");
  });

  it("given a motion root still loading > then a panel opened now is drawn in place, never held at a first frame", () => {
    render(
      <MotionRoot>
        <DetailPanel open title="Shopee TH" onClose={() => {}}>
          <p>Body</p>
        </DetailPanel>
      </MotionRoot>,
    );
    expect(screen.getByRole("dialog").getAttribute("style")).toBeNull();
  });

  /** A typed reason in the panel body, keyed by record as Held's decision is. */
  function ReasonField() {
    const [text, setText] = useState("");
    return (
      <label>
        Reason
        <input value={text} onChange={(event) => setText(event.target.value)} />
      </label>
    );
  }

  it("given a panel opened while motion is still loading > then the features landing keeps the same panel, with what was typed and where focus is (review round 2, L2)", async () => {
    render(
      <MotionRoot>
        <MotionReadyProbe />
        <DetailPanel open title="Shopee TH" onClose={() => {}}>
          <ReasonField />
        </DetailPanel>
      </MotionRoot>,
    );
    expect(screen.getByTestId("motion-ready").textContent).toBe("loading");
    const panel = screen.getByRole("dialog", { name: "Shopee TH" });
    const box = screen.getByRole("textbox", { name: "Reason" });
    fireEvent.change(box, { target: { value: "typed before motion" } });
    box.focus();
    await waitForMotion();
    expect(screen.getByRole("dialog", { name: "Shopee TH" })).toBe(panel);
    expect(screen.getByRole("textbox", { name: "Reason" })).toBe(box);
    expect(box).toHaveValue("typed before motion");
    expect(box).toHaveFocus();
  });

  function ReasonList() {
    const [openId, setOpenId] = useState<string | null>(null);
    return (
      <div className="relative">
        <button type="button" onClick={() => setOpenId("a")}>
          Review Shopee
        </button>
        <button type="button" onClick={() => setOpenId("b")}>
          Review Lazada
        </button>
        <DetailPanel
          open={openId !== null}
          recordId={openId ?? undefined}
          title={openId === "b" ? "Lazada TH" : "Shopee TH"}
          closeLabel="Close claim"
          onClose={() => setOpenId(null)}
        >
          <ReasonField key={openId ?? "none"} />
        </DetailPanel>
      </div>
    );
  }

  it("given the same record opened again while its panel slides out > then a new panel opens and starts fresh: what was typed before the close is gone, as without motion (review round 1, L3)", async () => {
    render(
      <MotionRoot>
        <MotionReadyProbe />
        <ReasonList />
      </MotionRoot>,
    );
    await waitForMotion();
    const opener = screen.getByRole("button", { name: "Review Shopee" });
    press(opener);
    const leaving = screen.getByRole("dialog", { name: "Shopee TH" });
    fireEvent.change(screen.getByRole("textbox", { name: "Reason" }), {
      target: { value: "typed for A" },
    });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(opener).toHaveFocus();
    press(opener);

    const panel = screen.getByRole("dialog", { name: "Shopee TH" });
    expect(panel).not.toBe(leaving);
    // Each panel is named by its own title, never by the leaving one's.
    expect(panel.getAttribute("aria-labelledby")).not.toBe(
      leaving.getAttribute("aria-labelledby"),
    );
    expect(leaving.isConnected).toBe(true);
    expect(leaving.hasAttribute("inert")).toBe(true);
    expect(panel.hasAttribute("inert")).toBe(false);
    expect(panel).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Reason" })).toHaveValue("");
  });

  it("given a panel opened again while the last one slid out > then once the last one has gone, picking another record still moves focus into the open panel", async () => {
    const opener = await renderInMotion();
    press(opener);
    const leaving = screen.getByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Close claim" }));
    press(opener);
    await waitFor(() => expect(leaving.isConnected).toBe(false), {
      timeout: 5000,
    });
    press(screen.getByRole("button", { name: "Review Lazada" }));
    expect(
      screen.getByRole("dialog", { name: "Lazada TH · 860.00 THB" }),
    ).toHaveFocus();
  });

  it("given reduced motion > then a fade only: the panel never slides", async () => {
    stubMedia({ reduced: true });
    const opener = await renderInMotion();
    press(opener);
    const panel = screen.getByRole("dialog");
    expect(panel.style.opacity).toBe("0");
    expect(panel.style.transform).toBe("");
    await waitFor(() => expect(panel.style.opacity).toBe("1"), {
      timeout: 5000,
    });
    expect(panel.style.transform).toBe("");
  });

  /**
   * A row whose More menu opens the panel; the menu item is gone by the
   * close, so the page names the row's More button in `returnFocus` (#5710).
   */
  function MenuRowPage() {
    const moreRef = useRef<HTMLButtonElement>(null);
    const [menu, setMenu] = useState(false);
    const [open, setOpen] = useState(false);
    return (
      <div className="relative">
        <button ref={moreRef} type="button" onClick={() => setMenu(true)}>
          More for mali
        </button>
        {menu ? (
          <div role="menu">
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(false);
                setOpen(true);
              }}
            >
              Countries
            </button>
          </div>
        ) : null}
        <DetailPanel
          open={open}
          title="Countries for mali"
          closeLabel="Close countries"
          onClose={() => setOpen(false)}
          returnFocus={() => moreRef.current}
        >
          <p>Thailand, Vietnam</p>
        </DetailPanel>
      </div>
    );
  }

  it.each(["Close countries", "Escape"])(
    "given a panel opened from a menu item that is gone by %s, and returnFocus naming the row's More button > then focus lands on the More button at once, never in the leaving panel (#5710)",
    async (how) => {
      render(
        <MotionRoot>
          <MotionReadyProbe />
          <MenuRowPage />
        </MotionRoot>,
      );
      await waitForMotion();
      press(screen.getByRole("button", { name: "More for mali" }));
      press(screen.getByRole("menuitem", { name: "Countries" }));
      const panel = screen.getByRole("dialog", { name: "Countries for mali" });
      expect(panel).toHaveFocus();
      if (how === "Escape") {
        fireEvent.keyDown(document, { key: "Escape" });
      } else {
        fireEvent.click(screen.getByRole("button", { name: how }));
      }
      expect(panel.isConnected).toBe(true);
      expect(panel.hasAttribute("inert")).toBe(true);
      expect(panel.contains(document.activeElement)).toBe(false);
      expect(
        screen.getByRole("button", { name: "More for mali" }),
      ).toHaveFocus();
    },
  );
});
