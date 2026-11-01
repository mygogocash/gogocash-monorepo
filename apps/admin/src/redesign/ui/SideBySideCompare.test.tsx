// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { IconButton } from "./Button";
import SideBySideCompare, { type CompareRow } from "./SideBySideCompare";

afterEach(() => {
  cleanup();
});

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
});
