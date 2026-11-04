// @vitest-environment happy-dom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { IconButton } from "./Button";
import SideBySideCompare, { type CompareRow } from "./SideBySideCompare";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/**
 * Lays the box out `boxWidth` wide around a table 600px wide: happy-dom lays
 * nothing out, so every width reads 0 unless it is set here.
 */
function layOut(boxWidth: { current: number }) {
  const holdsTable = (node: Element) =>
    node.firstElementChild?.localName === "table";
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(
    function (this: Element) {
      return holdsTable(this) ? Math.max(600, boxWidth.current) : 0;
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return holdsTable(this) ? boxWidth.current : 0;
    },
  );
}

const ROWS: CompareRow[] = [
  {
    label: "Email",
    left: "somchai@example.com",
    right: "somchai@example.com",
    same: true,
  },
  { label: "Phone", left: "+66812345678", right: "+66898765432", same: false },
  { label: "Wallet balance", left: "1,290.00 THB", right: "85.50 THB" },
];

function keep(name: string) {
  return (
    <label>
      <input type="radio" name="keep" /> Keep {name}
    </label>
  );
}

describe("redesign SideBySideCompare", () => {
  it("given two records > then a table named by its label, a column heading per record and a row heading per fact", () => {
    render(
      <SideBySideCompare
        label="Compare the two accounts"
        left={{ title: "somchai.k" }}
        right={{ title: "nok.p" }}
        rows={ROWS}
      />,
    );
    const table = screen.getByRole("table", {
      name: "Compare the two accounts",
    });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["somchai.k", "nok.p"]);
    expect(
      within(table)
        .getAllByRole("rowheader")
        .map((head) => head.textContent),
    ).toEqual(["Email", "Phone", "Wallet balance"]);
  });

  it("given the facts > then a matching fact carries Same on both between its values, a different one says Not the same to screen readers, an uncompared one says neither", () => {
    render(
      <SideBySideCompare
        label="Compare"
        left={{ title: "somchai.k" }}
        right={{ title: "nok.p" }}
        rows={ROWS}
      />,
    );
    const [, email, phone, balance] = screen.getAllByRole("row");
    const middle = email.querySelectorAll("td")[1] as HTMLElement;
    expect(middle.textContent).toBe("Same on both");
    expect(within(middle).getByText("Same on both").className).toContain(
      "bg-ggc-accent-soft",
    );
    expect(within(phone).getByText("Not the same").className).toContain(
      "sr-only",
    );
    expect(within(phone).queryByText("Same on both")).toBeNull();
    expect(balance.textContent).not.toContain("Same on both");
    expect(balance.textContent).not.toContain("Not the same");
  });

  it("given actions and a control between > then each action sits under its record's heading and the control sits between the headings", () => {
    render(
      <SideBySideCompare
        label="Compare"
        left={{ title: "somchai.k", action: keep("somchai.k") }}
        right={{ title: "nok.p", action: keep("nok.p") }}
        between={<IconButton label="Swap the accounts" icon="swap" bordered />}
        rows={ROWS}
      />,
    );
    const [leftHead, rightHead] = screen.getAllByRole("columnheader");
    expect(
      within(leftHead).getByRole("radio", { name: "Keep somchai.k" }),
    ).toBeTruthy();
    expect(
      within(rightHead).getByRole("radio", { name: "Keep nok.p" }),
    ).toBeTruthy();
    const headerCells = Array.from(screen.getAllByRole("row")[0].children);
    expect(headerCells).toHaveLength(4);
    expect(
      within(headerCells[2] as HTMLElement).getByRole("button", {
        name: "Swap the accounts",
      }),
    ).toBeTruthy();
  });

  // A box too narrow for its table scrolls sideways. With no control in it,
  // only Chrome lets a keyboard reach it, and the kit Dialog's Tab wrap went
  // past it (#5210 review Low, this box in Best rate). It is a stop of its own
  // in every browser now, named so a screen reader says what it scrolls.
  describe("a box too narrow for its table", () => {
    it("given no control in it > then the box is a stop of its own: a region named by the label", () => {
      layOut({ current: 240 });
      render(
        <SideBySideCompare
          label="Now against what the partner says"
          left={{ title: "Now" }}
          right={{ title: "Partner says" }}
          rows={ROWS}
        />,
      );
      const box = screen.getByRole("region", {
        name: "Now against what the partner says",
      });
      expect(box).toHaveAttribute("tabindex", "0");
      expect(box.firstElementChild).toBe(
        screen.getByRole("table", {
          name: "Now against what the partner says",
        }),
      );
    });

    it("given a table that fits > then the box is no stop and no region", () => {
      layOut({ current: 760 });
      render(
        <SideBySideCompare
          label="Now against what the partner says"
          left={{ title: "Now" }}
          right={{ title: "Partner says" }}
          rows={ROWS}
        />,
      );
      const box = screen.getByRole("table").parentElement as HTMLElement;
      expect(box).not.toHaveAttribute("tabindex");
      expect(screen.queryByRole("region")).toBeNull();
    });

    it.each([
      ["an action under a record", { action: keep("somchai.k") }, undefined],
      [
        "a control between the records",
        {},
        <IconButton
          key="swap"
          label="Swap the accounts"
          icon="swap"
          bordered
        />,
      ],
    ] as const)(
      "given %s > then the box is no stop even while it scrolls: Tab reaches the control, which scrolls it",
      (_what, side, between) => {
        layOut({ current: 240 });
        render(
          <SideBySideCompare
            label="Compare"
            left={{ title: "somchai.k", ...side }}
            right={{ title: "nok.p" }}
            between={between}
            rows={ROWS}
          />,
        );
        const box = screen.getByRole("table").parentElement as HTMLElement;
        expect(box).not.toHaveAttribute("tabindex");
        expect(screen.queryByRole("region")).toBeNull();
      },
    );

    it("given the window resized > then the box is a stop only while the table does not fit", () => {
      let resize: () => void = () => {};
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: () => void) {
            resize = callback;
          }
          observe() {}
          disconnect() {}
        },
      );
      const boxWidth = { current: 760 };
      layOut(boxWidth);
      render(
        <SideBySideCompare
          label="Compare"
          left={{ title: "somchai.k" }}
          right={{ title: "nok.p" }}
          rows={ROWS}
        />,
      );
      const box = screen.getByRole("table").parentElement as HTMLElement;
      expect(box).not.toHaveAttribute("tabindex");
      boxWidth.current = 240;
      act(() => resize());
      expect(box).toHaveAttribute("tabindex", "0");
      boxWidth.current = 760;
      act(() => resize());
      expect(box).not.toHaveAttribute("tabindex");
    });
  });
});
