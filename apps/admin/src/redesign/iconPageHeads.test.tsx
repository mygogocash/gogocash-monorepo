// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { boardHeaderPath } from "./testing/boardIcons";
import {
  WithdrawLeadHeader,
  WithdrawSubHeader,
} from "./withdraw/WithdrawHeader";

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: ComponentProps<"a"> & { href: string }) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

afterEach(() => {
  cleanup();
});

/**
 * #5739 I1 review round 1: page heads drawn outside PageHeader, which the
 * sweep's header rule cannot see. Today that is the Withdraw pages' own head.
 * Each head's tile shows the picture the Withdraw board (Option2.dc.html)
 * draws for it, read from the board file. The titles and looks are the ones
 * WithdrawPage passes. (This file sits beside iconSweep.guard.test.ts, not in
 * withdraw/, so an icon test does not touch the founder-locked money path.)
 */
function tilePath(ui: ReactElement, title: string) {
  render(ui);
  const heading = screen.getByRole("heading", { level: 1, name: title });
  // The tile opens the head's row: the title's own row on a sub-page, the
  // row around the title box on the request list (#5707).
  let row = heading.parentElement;
  while (row && !row.firstElementChild?.matches('span[aria-hidden="true"]')) {
    row = row.parentElement;
  }
  const tile = row?.firstElementChild;
  expect(tile, `${title} tile`).toBeTruthy();
  const paths = tile?.querySelectorAll("svg path") ?? [];
  expect(paths).toHaveLength(1);
  return paths[0].getAttribute("d");
}

describe("the Withdraw page heads' tiles (#5739 I1)", () => {
  it("given the request list > then its tile draws the board's wallet", () => {
    expect(
      tilePath(
        <WithdrawLeadHeader title="Withdrawal requests" subtitle="Sub" />,
        "Withdrawal requests",
      ),
    ).toBe(boardHeaderPath("Option2.dc.html", "Withdrawal requests"));
  });

  it.each([
    ["pending", "Pending"],
    ["transferred", "Transferred"],
  ] as const)(
    "given the %s view > then its tile draws the board's picture for %s",
    (look, title) => {
      expect(
        tilePath(
          <WithdrawSubHeader
            look={look}
            title={title}
            backHref="/withdraw"
            tabs={[]}
          />,
          title,
        ),
      ).toBe(boardHeaderPath("Option2.dc.html", title));
    },
  );
});
