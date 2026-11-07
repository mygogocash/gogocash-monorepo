// @vitest-environment happy-dom
/**
 * The StateBlock card (#4351): one render test per variant, and a filtered
 * empty list offers Clear filters.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FRAME_ICON_PATHS } from "../frame/frameIcons";
import StateBlock from "./StateBlock";

afterEach(() => {
  cleanup();
});

describe("StateBlock", () => {
  it("loading > a status read as its label, grey rows in the table's shape, no animation", () => {
    render(
      <StateBlock
        variant="loading"
        shape="rows"
        count={3}
        label="Loading brands"
      />,
    );
    const status = screen.getByRole("status");
    expect(status).not.toHaveAttribute("aria-busy");
    expect(status.textContent).toBe("Loading brands");
    expect(status.querySelectorAll('[data-block="row"]')).toHaveLength(3);
    expect(status.innerHTML).not.toContain("animate-");
  });

  it("loading > frames and lines take their default counts and the default label", () => {
    const { unmount } = render(<StateBlock variant="loading" shape="frames" />);
    const frames = screen.getByRole("status");
    expect(frames.querySelectorAll('[data-block="frame"]')).toHaveLength(4);
    expect(frames.textContent).toBe("Loading");
    unmount();
    render(<StateBlock variant="loading" shape="lines" />);
    expect(
      screen.getByRole("status").querySelectorAll('[data-block="line"]'),
    ).toHaveLength(3);
  });

  it("empty, not filtered > one sentence and the next step, and no Clear filters", () => {
    render(
      <StateBlock
        variant="empty"
        title="No brands in Thailand yet"
        text="Create the first one."
        action={<button type="button">Create brand</button>}
      />,
    );
    expect(screen.getByText("No brands in Thailand yet")).toBeTruthy();
    expect(screen.getByText("Create the first one.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create brand" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("empty, filtered > offers Clear filters, which clears them", () => {
    const onClearFilters = vi.fn();
    render(
      <StateBlock
        variant="empty"
        title="No brands match these filters in Thailand"
        onClearFilters={onClearFilters}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onClearFilters).toHaveBeenCalledTimes(1);
  });

  describe("empty, filtered > focus after Clear filters (#5812 review L2)", () => {
    function FilteredList({ ownFocus }: { ownFocus?: boolean }) {
      const [cleared, setCleared] = useState(false);
      const other = useRef<HTMLButtonElement>(null);
      return (
        <main>
          <div role="search" aria-label="Search the other list">
            <input type="search" aria-label="Other search" />
          </div>
          <section>
            <button type="button" ref={other}>
              Elsewhere
            </button>
            <div role="search" aria-label="Search brands">
              <input type="search" aria-label="Search brands" disabled />
              <select aria-label="Status">
                <option value="">All</option>
              </select>
            </div>
            {cleared ? (
              <p>Every brand</p>
            ) : (
              <StateBlock
                variant="empty"
                title="No brands match these filters"
                onClearFilters={() => {
                  setCleared(true);
                  if (ownFocus) other.current?.focus();
                }}
              />
            )}
          </section>
        </main>
      );
    }

    it("moves focus to the nearest filter row's first enabled control, never <body>", () => {
      render(<FilteredList />);
      const clear = screen.getByRole("button", { name: "Clear filters" });
      clear.focus();
      fireEvent.click(clear);
      expect(screen.getByText("Every brand")).toBeTruthy();
      expect(document.activeElement).toBe(
        screen.getByRole("combobox", { name: "Status" }),
      );
    });

    it("a list filtered by frames alone > moves focus to the nearest frame toggle", () => {
      function FramedList() {
        const [cleared, setCleared] = useState(false);
        return (
          <main>
            <button type="button" aria-pressed={!cleared}>
              Live now
            </button>
            {cleared ? (
              <p>Every sale</p>
            ) : (
              <StateBlock
                variant="empty"
                title="No flash sales match"
                onClearFilters={() => setCleared(true)}
              />
            )}
          </main>
        );
      }
      render(<FramedList />);
      const clear = screen.getByRole("button", { name: "Clear filters" });
      clear.focus();
      fireEvent.click(clear);
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Live now" }),
      );
    });

    it("keeps the focus a page's own handler moved", () => {
      render(<FilteredList ownFocus />);
      fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Elsewhere" }),
      );
    });
  });

  it("could not load > an alert with the API's reason as it came, and Try again", () => {
    const onRetry = vi.fn();
    const reason =
      "The brand service did not answer in time. Please try again, or contact an administrator if it continues.";
    render(
      <StateBlock
        variant="error"
        what="brands"
        reason={reason}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "Could not load brands",
    );
    expect(screen.getByText(reason)).toBeTruthy();
    // Founder decision of 7 Nov 2026: the warning triangle (#5739 I2).
    expect(
      screen.getByRole("alert").querySelector("svg path")?.getAttribute("d"),
    ).toBe(FRAME_ICON_PATHS.warning);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("not available yet > a dashed card with the words, never a 0", () => {
    const { container } = render(
      <StateBlock variant="notYet" label="Clicks today" />,
    );
    expect(screen.getByText("Clicks today")).toBeTruthy();
    expect(screen.getByText("Not available yet")).toBeTruthy();
    expect(container.textContent).not.toMatch(/\d/);
    expect((container.firstElementChild as HTMLElement).className).toContain(
      "border-dashed",
    );
  });

  it("waiting on the server > the drawn part greyed and inert, with the line", () => {
    render(
      <StateBlock variant="waiting">
        <button type="button">Export</button>
      </StateBlock>,
    );
    expect(screen.getByText("Waiting on the server")).toBeTruthy();
    const part = screen.getByText("Export").closest("[inert]");
    expect(part).not.toBeNull();
    expect(part).toHaveAttribute("aria-hidden", "true");
    expect((part as HTMLElement).className).toContain("opacity-50");
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
  });

  it("switched off > a grey line naming the switch", () => {
    render(<StateBlock variant="off" switchName="Extra cashback" />);
    expect(
      screen.getByText("Switched off: Extra cashback").className,
    ).toContain("text-ggc-ink-muted");
  });
});
