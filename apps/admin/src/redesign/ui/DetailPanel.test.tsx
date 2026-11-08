// @vitest-environment happy-dom
/**
 * The DetailPanel card: the 440px side panel as a non-modal dialog. Its
 * header, the Filed line, Escape, and where focus goes on open and close.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { formatDateTimeLine } from "../format";
import DetailPanel, { DetailPanelSection } from "./DetailPanel";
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
