import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  createLegalMarkdownStyles,
  LegalMarkdownBlockView,
  parseLegalMarkdown,
} from "@mobile/legal/legalMarkdown";
import { lightColors } from "@mobile/theme/colorPalettes";

/**
 * #1748 — the privacy notice's tables were unreadable on a phone.
 *
 * `legalTable` was `overflow: hidden` + `width: 100%` with `flexDirection: row`
 * cells. A flex item will not shrink below its min-content width — the longest
 * unbreakable token in the cell ("Accounting", "Laundering", "s.24(3);") — so
 * with five columns the row's minimum exceeded 100%, overflowed, and the
 * `overflow: hidden` clipped it with no scroll available.
 *
 * Measured on the running app: the retention table needed a 400px viewport, so
 * it clipped on 320, 360, 375 AND 390 — iPhone SE, most Androids and iPhone
 * 12/13/14. At 320 the rows were cut on both sides; the first column showed
 * fragments like "dit", "ck;", "wals". `document.scrollingElement.scrollLeft`
 * stayed 0 and no ancestor had `overflow-x: auto`, so no gesture reached it.
 *
 * Five columns cannot be made legible in 320px, so the fix is reachability, not
 * shrinking: the table scrolls horizontally, and each column keeps a width that
 * is actually readable.
 */
const FIVE_COLUMN_TABLE = `
| # | Purpose | Data categories | Legal basis | Retention |
| --- | --- | --- | --- | --- |
| 4.1 | Withdrawals | Bank details | Contract — s.24(3) | 5 years from the transaction (Accounting Act B.E. 2543; Revenue Code) |
`;

const NARROW_TABLE = `
| Category | Purpose |
| --- | --- |
| Strictly necessary | Sign-in |
`;

function renderMarkdown(markdown: string) {
  const styles = createLegalMarkdownStyles(lightColors);
  const [block] = parseLegalMarkdown(markdown).filter((b) => b.kind === "table");
  return render(
    createElement(LegalMarkdownBlockView, { block, isDesktop: false, styles }),
  );
}

/** react-native-web renders a horizontal ScrollView as an overflow-x container. */
function horizontalScrollers(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>("div")].filter((el) => {
    const overflowX = getComputedStyle(el).overflowX;
    return overflowX === "auto" || overflowX === "scroll";
  });
}

describe("#1748 — legal tables stay reachable on a phone", () => {
  it("puts the table in a horizontally scrollable container", () => {
    const { container } = renderMarkdown(FIVE_COLUMN_TABLE);

    expect(screen.getByText("Retention")).toBeTruthy();
    expect(horizontalScrollers(container).length).toBeGreaterThan(0);
  });

  it("reserves a readable width per column instead of letting them collapse", () => {
    const { container } = renderMarkdown(FIVE_COLUMN_TABLE);
    const table = container.querySelector<HTMLElement>('[data-testid="legal-table"]');

    expect(table).toBeTruthy();
    // 5 columns — the table must ask for more than a 320px phone can give,
    // which is precisely why it has to scroll rather than shrink.
    const minWidth = Number.parseFloat(getComputedStyle(table as HTMLElement).minWidth);
    expect(minWidth).toBeGreaterThanOrEqual(5 * 100);
  });

  it("scales the reserved width with the column count, not a fixed guess", () => {
    const { container: wide } = renderMarkdown(FIVE_COLUMN_TABLE);
    const { container: narrow } = renderMarkdown(NARROW_TABLE);

    const widthOf = (c: HTMLElement) =>
      Number.parseFloat(
        getComputedStyle(c.querySelector('[data-testid="legal-table"]') as HTMLElement).minWidth,
      );

    expect(widthOf(wide)).toBeGreaterThan(widthOf(narrow));
  });

  it("still renders every cell of the row that used to be clipped", () => {
    renderMarkdown(FIVE_COLUMN_TABLE);

    // The first column was cut off the left edge and the last off the right.
    expect(screen.getByText("4.1")).toBeTruthy();
    expect(
      screen.getByText(/5 years from the transaction \(Accounting Act B\.E\. 2543/),
    ).toBeTruthy();
  });

  it("gives each column a definite width so the cell text still wraps", () => {
    renderMarkdown(FIVE_COLUMN_TABLE);
    const cell = screen.getByText("Retention");

    // Inside a horizontal scroller there is no width to flex against. Without a
    // definite column width every row renders on one line and the table grows
    // to thousands of points wide — reachable, but no more readable than before.
    expect(Number.parseFloat(getComputedStyle(cell).width) || 0).toBeGreaterThan(0);
  });

  it("leaves the desktop table on its original flex layout", () => {
    // Wrapping desktop in a horizontal scroller would remove the width
    // constraint and stop the cells wrapping, so it keeps the old path.
    const styles = createLegalMarkdownStyles(lightColors);
    const [block] = parseLegalMarkdown(FIVE_COLUMN_TABLE).filter((b) => b.kind === "table");
    const { container } = render(
      createElement(LegalMarkdownBlockView, { block, isDesktop: true, styles }),
    );

    expect(horizontalScrollers(container)).toHaveLength(0);
    const table = container.querySelector<HTMLElement>('[data-testid="legal-table"]');
    expect(Number.parseFloat(getComputedStyle(table as HTMLElement).minWidth) || 0).toBe(0);
  });
});
