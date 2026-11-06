// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { HeldConversionRow } from "@/lib/api/moneyOperationsApi";

import { formatDateTimeLine } from "../format";
import HeldPanel from "./HeldPanel";
import { BOARD_ROWS, heldRow } from "./heldFixtures";

const CHECK = "Check the order with the partner before releasing.";

function board(id: string): HeldConversionRow {
  const row = BOARD_ROWS.find((candidate) => candidate.conversion_id === id);
  if (!row) throw new Error(`no board row ${id}`);
  return row;
}

/** The text of the KeyValueList row whose label is `label`. */
function factLine(panel: HTMLElement, label: string): string {
  return within(panel).getByText(label).closest("div")?.textContent ?? "";
}

/** #5185: the order date and the member of row 90411, as the API sends them. */
const ORDERED_AT = "2026-10-19T06:40:00.000Z";
const FIRST_LINK_AT = "2026-10-05T09:10:00.000Z";
const MEMBER_ID = "6650a1b2c3d4e5f6a74f2a91";
const INVOLVE_NOTE =
  "Involve sends this time with no time zone (or none at all), so it can be hours or days late.";
const COUNTS_NOTE =
  "Involve's order time can be hours or days late, so these counts can include clicks made after the order.";
const FIRST_LINK_NOTE =
  "These lines disagree: clicks on this shop were counted, but its first link is dated after the order.";
const OTHER_OFFERS_NOTE =
  "These lines disagree: the sentence above checks this offer only, while the counts also take this shop's other offers.";
const AFTER_ORDER = "2026-10-21T08:00:00.000Z";
const ZONED = ["optimise", "accesstrade", "impact"];

/** The panel's Click proof section: its sentence, its three lines and their notes. */
function proofSection(): HTMLElement {
  const section = screen
    .getByRole("heading", { name: "Click proof" })
    .closest("section");
  if (!section) throw new Error("no Click proof section");
  return section;
}

/** Row 90411 as page 17's review list sends it (include_review). */
function reviewed(overrides: Partial<HeldConversionRow> = {}) {
  return heldRow({
    ...board("90411"),
    ordered_at: ORDERED_AT,
    source: null,
    user_id: MEMBER_ID,
    memberName: { displayName: "nok_sirin", source: "username" },
    click_proof: {
      window_days: 30,
      this_shop_clicks: 1,
      other_clicks: 0,
      first_link_at: FIRST_LINK_AT,
    },
    ...overrides,
  });
}

/** A row as an API before #5370 sends it: no order date, network or review facts. */
function olderApi(row: HeldConversionRow): HeldConversionRow {
  const older: HeldConversionRow = { ...row };
  delete older.ordered_at;
  delete older.source;
  delete older.user_id;
  delete older.memberName;
  delete older.click_proof;
  return older;
}

afterEach(() => {
  cleanup();
});

describe("Held conversions side panel, board 1B facts (#4202)", () => {
  it("names the row in its title and lists conversion, shop, member, payout and why held", () => {
    render(<HeldPanel row={board("90411")} onClose={vi.fn()} />);
    const panel = screen.getByRole("dialog", {
      name: "Shopee TH · 128.40 THB",
    });
    expect(factLine(panel, "Conversion ID")).toContain("90411");
    expect(factLine(panel, "Shop")).toContain("Shopee TH");
    expect(factLine(panel, "Member")).toContain("...4f2a91");
    expect(factLine(panel, "Payout")).toContain("128.40 THB");
    expect(factLine(panel, "Why held")).toContain(
      "No recorded click for the member",
    );
    expect(
      within(panel).getByRole("button", { name: "Copy conversion ID 90411" }),
    ).toBeInTheDocument();
    expect(
      within(panel).getByText(
        `Held since ${formatDateTimeLine("2026-10-20T03:15:00.000Z")}`,
      ),
    ).toBeInTheDocument();
  });

  it("a row without the Review panel's facts greys only the username and the click proof; the order date it sends shows (#5185)", () => {
    render(
      <HeldPanel
        row={heldRow({
          ...board("90411"),
          ordered_at: ORDERED_AT,
          source: "optimise",
        })}
        onClose={vi.fn()}
      />,
    );
    const panel = screen.getByRole("dialog");
    expect(screen.getAllByText("Waiting on the server")).toHaveLength(2);
    for (const label of [
      "Username",
      "Clicks on this shop",
      "Other clicks",
      "First link",
    ]) {
      expect(
        screen.getByText(label).closest('[aria-hidden="true"]'),
      ).not.toBeNull();
    }
    expect(
      screen.getByText("Ordered").closest('[aria-hidden="true"]'),
    ).toBeNull();
    expect(factLine(panel, "Ordered")).toContain(
      formatDateTimeLine(ORDERED_AT),
    );
    expect(factLine(panel, "Member")).toContain("...4f2a91");
  });

  it("a row from an API before #5370 greys the order date too, never hides it", () => {
    render(<HeldPanel row={olderApi(board("90411"))} onClose={vi.fn()} />);
    expect(screen.getAllByText("Waiting on the server")).toHaveLength(2);
    for (const label of [
      "Username",
      "Ordered",
      "Clicks on this shop",
      "Other clicks",
      "First link",
    ]) {
      expect(
        screen.getByText(label).closest('[aria-hidden="true"]'),
      ).not.toBeNull();
    }
  });

  it("says what the click proof found", () => {
    render(<HeldPanel row={board("90455")} onClose={vi.fn()} />);
    expect(
      screen.getByRole("heading", { name: "Click proof" }),
    ).toBeInTheDocument();
    expect(screen.getByText("No recorded click")).toBeInTheDocument();
  });

  it("says what the partner reported and what Release would do", () => {
    render(<HeldPanel row={board("90411")} onClose={vi.fn()} />);
    const panel = screen.getByRole("dialog");
    expect(factLine(panel, "Partner reported")).toContain("Approved");
    expect(factLine(panel, "If released")).toContain(
      "Becomes Approved. The member can withdraw it at once.",
    );
  });

  it("a row Release cannot take says so and why (board 1C facts)", () => {
    render(<HeldPanel row={board("90433")} onClose={vi.fn()} />);
    const rejected = screen.getByRole("dialog", {
      name: "Trip.com · 312.75 THB",
    });
    expect(factLine(rejected, "Partner reported")).toContain("Rejected");
    expect(factLine(rejected, "If released")).toContain(
      "Cannot release. The partner rejected it.",
    );
    cleanup();
    render(<HeldPanel row={board("90480")} onClose={vi.fn()} />);
    const usd = screen.getByRole("dialog", { name: "Booking.com · 18.50 USD" });
    expect(factLine(usd, "If released")).toContain(
      "Cannot release. Waiting for the day's exchange rate.",
    );
  });

  it("the two holds with no rule yet carry the partner-check line; the others do not", () => {
    render(<HeldPanel row={board("90472")} onClose={vi.fn()} />);
    expect(screen.getByText(CHECK)).toBeInTheDocument();
    cleanup();
    render(<HeldPanel row={board("90488")} onClose={vi.fn()} />);
    expect(screen.getByText(CHECK)).toBeInTheDocument();
    cleanup();
    render(<HeldPanel row={board("90411")} onClose={vi.fn()} />);
    expect(screen.queryByText(CHECK)).toBeNull();
  });

  it("a kept row with no name or reason on file says Not recorded for each (#5218)", () => {
    render(
      <HeldPanel
        row={heldRow({
          ...board("90455"),
          kept: { at: "2026-10-30T04:10:00.000Z", by: null, note: "  " },
        })}
        onClose={vi.fn()}
      />,
    );
    const panel = screen.getByRole("dialog");
    expect(factLine(panel, "Kept by")).toContain("Not recorded");
    expect(factLine(panel, "Their reason")).toContain("Not recorded");
    expect(factLine(panel, "Kept on")).toContain(
      formatDateTimeLine("2026-10-30T04:10:00.000Z"),
    );
  });

  it("a kept row whose note was changed shows the note it is kept on now, and who changed it and when; the first Keep stays (#5218 round 3)", () => {
    render(
      <HeldPanel
        row={heldRow({
          ...board("90455"),
          kept: {
            at: "2026-10-30T04:10:00.000Z",
            by: "ploy.k",
            note: "Partner called back, the export arrives Monday",
            note_updated: { by: "somchai.a", at: "2026-11-05T05:00:00.000Z" },
          },
        })}
        onClose={vi.fn()}
      />,
    );
    const panel = screen.getByRole("dialog");
    expect(factLine(panel, "Kept by")).toContain("ploy.k");
    expect(factLine(panel, "Kept on")).toContain(
      formatDateTimeLine("2026-10-30T04:10:00.000Z"),
    );
    expect(factLine(panel, "Note")).toContain(
      "Partner called back, the export arrives Monday",
    );
    expect(factLine(panel, "Note changed")).toBe(
      `Note changedsomchai.a · ${formatDateTimeLine("2026-11-05T05:00:00.000Z")}`,
    );
    expect(within(panel).queryByText("Their reason")).toBeNull();
  });

  it("draws nothing while closed", () => {
    render(<HeldPanel row={null} onClose={vi.fn()} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Held conversions side panel, the Review panel's facts (#5185)", () => {
  it("Member is the kit's MemberCell: the username over the full user ID, copied as the member's; no masked reference, nothing greyed (D3)", () => {
    render(<HeldPanel row={reviewed()} onClose={vi.fn()} />);
    const panel = screen.getByRole("dialog");
    expect(factLine(panel, "Member")).toBe(`Membernok_sirin${MEMBER_ID}`);
    expect(
      within(panel).getByRole("button", { name: "Copy user ID of nok_sirin" }),
    ).toBeInTheDocument();
    expect(within(panel).queryByText("...4f2a91")).toBeNull();
    expect(within(panel).queryByText("Username")).toBeNull();
    expect(within(panel).queryByText("Waiting on the server")).toBeNull();
  });

  it("a member with no username shows the user ID alone, with Copy user ID", () => {
    render(
      <HeldPanel
        row={reviewed({ memberName: { displayName: null, source: null } })}
        onClose={vi.fn()}
      />,
    );
    const panel = screen.getByRole("dialog");
    expect(factLine(panel, "Member")).toBe(`Member${MEMBER_ID}`);
    expect(
      within(panel).getByRole("button", { name: "Copy user ID" }),
    ).toBeInTheDocument();
  });

  it("a row that names no member says so on Member and on each click-proof line, with no masked reference", () => {
    render(
      <HeldPanel
        row={reviewed({
          evidence: "no_user",
          user_id: null,
          memberName: { displayName: null, source: null },
          click_proof: null,
        })}
        onClose={vi.fn()}
      />,
    );
    const panel = screen.getByRole("dialog");
    for (const label of [
      "Member",
      "Clicks on this shop",
      "Other clicks",
      "First link",
    ]) {
      expect(factLine(panel, label)).toBe(`${label}No member on the row`);
    }
    expect(within(panel).queryByText("...4f2a91")).toBeNull();
    expect(within(panel).queryByText("Waiting on the server")).toBeNull();
  });

  it("a member the server named but whose click proof it could not read (a failed read, #5185 follow-up): Member shows the member, each proof line says it could not be read, and no note sits under them", () => {
    for (const source of [null, "optimise"]) {
      render(
        <HeldPanel
          row={reviewed({ source, click_proof: null })}
          onClose={vi.fn()}
        />,
      );
      const panel = screen.getByRole("dialog");
      expect(factLine(panel, "Member")).toBe(`Membernok_sirin${MEMBER_ID}`);
      for (const label of [
        "Clicks on this shop",
        "Other clicks",
        "First link",
      ]) {
        expect(factLine(panel, label)).toBe(
          `${label}Could not be read this time`,
        );
      }
      expect(within(panel).queryByText("No member on the row")).toBeNull();
      expect(within(panel).queryByText("Waiting on the server")).toBeNull();
      expect(screen.queryByText(COUNTS_NOTE)).toBeNull();
      cleanup();
    }
  });

  it("Ordered is the partner's order date; an Involve time, or one stored with no network, says it came with no time zone", () => {
    for (const source of [null, "involve"]) {
      render(<HeldPanel row={reviewed({ source })} onClose={vi.fn()} />);
      expect(factLine(screen.getByRole("dialog"), "Ordered")).toBe(
        `Ordered${formatDateTimeLine(ORDERED_AT)}${INVOLVE_NOTE}`,
      );
      cleanup();
    }
    for (const source of ["optimise", "accesstrade", "impact"]) {
      render(<HeldPanel row={reviewed({ source })} onClose={vi.fn()} />);
      expect(factLine(screen.getByRole("dialog"), "Ordered")).toBe(
        `Ordered${formatDateTimeLine(ORDERED_AT)}`,
      );
      cleanup();
    }
  });

  it("Ordered says Not recorded when the server has no order date", () => {
    render(
      <HeldPanel row={reviewed({ ordered_at: null })} onClose={vi.fn()} />,
    );
    expect(factLine(screen.getByRole("dialog"), "Ordered")).toBe(
      "OrderedNot recorded",
    );
  });

  it("the click proof draws the server's counts in board 1B's words, and the first link, for a network that sends its time zone", () => {
    render(
      <HeldPanel
        row={reviewed({
          source: "optimise",
          click_proof: {
            window_days: 30,
            this_shop_clicks: 0,
            other_clicks: 3,
            first_link_at: FIRST_LINK_AT,
          },
        })}
        onClose={vi.fn()}
      />,
    );
    const panel = screen.getByRole("dialog");
    expect(factLine(panel, "Clicks on this shop")).toBe(
      "Clicks on this shop0 in the 30 days before the order",
    );
    expect(factLine(panel, "Other clicks")).toBe(
      "Other clicks3 on other shops in the same 30 days",
    );
    expect(factLine(panel, "First link")).toBe(
      `First link${formatDateTimeLine(FIRST_LINK_AT)}`,
    );
    expect(
      within(proofSection()).queryByText(/^These lines disagree/),
    ).toBeNull();
    expect(screen.queryByText(COUNTS_NOTE)).toBeNull();
  });

  it("on an Involve row, or one stored with no network, the counts say they run up to the order time above or Held since, whichever is earlier, and the late-time caveat sits right under them (M1, #5185 follow-up)", () => {
    for (const source of [null, "involve"]) {
      render(<HeldPanel row={reviewed({ source })} onClose={vi.fn()} />);
      const panel = screen.getByRole("dialog");
      expect(factLine(panel, "Clicks on this shop")).toBe(
        "Clicks on this shop1 in the 30 days up to the order time above (or Held since, if earlier)",
      );
      expect(factLine(panel, "Other clicks")).toBe(
        "Other clicks0 on other shops in the same 30 days",
      );
      expect(proofSection().textContent).toContain(
        `First link${formatDateTimeLine(FIRST_LINK_AT)}${COUNTS_NOTE}`,
      );
      cleanup();
    }
    for (const source of ZONED) {
      render(<HeldPanel row={reviewed({ source })} onClose={vi.fn()} />);
      expect(factLine(screen.getByRole("dialog"), "Clicks on this shop")).toBe(
        "Clicks on this shop1 in the 30 days before the order",
      );
      expect(screen.queryByText(COUNTS_NOTE)).toBeNull();
      cleanup();
    }
  });

  it("a first link dated after the order, under clicks counted on this shop: the panel says the lines disagree (L2)", () => {
    const counted = {
      window_days: 30,
      this_shop_clicks: 2,
      other_clicks: 0,
      first_link_at: AFTER_ORDER,
    };
    render(
      <HeldPanel
        row={reviewed({ source: "optimise", click_proof: counted })}
        onClose={vi.fn()}
      />,
    );
    expect(
      within(proofSection()).getByText(FIRST_LINK_NOTE),
    ).toBeInTheDocument();
    cleanup();
    render(
      <HeldPanel
        row={reviewed({
          source: "optimise",
          click_proof: { ...counted, first_link_at: FIRST_LINK_AT },
        })}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByText(FIRST_LINK_NOTE)).toBeNull();
  });

  it("clicks counted on this shop under a sentence that found no click on this offer: the panel says why they disagree (L2)", () => {
    render(
      <HeldPanel
        row={reviewed({
          source: "optimise",
          evidence: "same_brand_other_offer",
          click_proof: {
            window_days: 30,
            this_shop_clicks: 2,
            other_clicks: 0,
            first_link_at: FIRST_LINK_AT,
          },
        })}
        onClose={vi.fn()}
      />,
    );
    const section = proofSection();
    expect(
      within(section).getByText("Clicked another link of this brand"),
    ).toBeInTheDocument();
    expect(within(section).getByText(OTHER_OFFERS_NOTE)).toBeInTheDocument();
  });

  it("a member ID the server could not read, beside the counts it made: Member says so, not that the row names no member (L2)", () => {
    render(
      <HeldPanel
        row={reviewed({
          user_id: null,
          memberName: { displayName: null, source: null },
        })}
        onClose={vi.fn()}
      />,
    );
    const panel = screen.getByRole("dialog");
    expect(factLine(panel, "Member")).toBe("MemberMember ID not readable");
    expect(factLine(panel, "Clicks on this shop")).toBe(
      "Clicks on this shop1 in the 30 days up to the order time above (or Held since, if earlier)",
    );
  });

  it("counts the server could not make (no readable order date) say why, never 0; the first link still shows", () => {
    render(
      <HeldPanel
        row={reviewed({
          ordered_at: null,
          click_proof: {
            window_days: 30,
            this_shop_clicks: null,
            other_clicks: null,
            first_link_at: FIRST_LINK_AT,
          },
        })}
        onClose={vi.fn()}
      />,
    );
    const panel = screen.getByRole("dialog");
    for (const label of ["Clicks on this shop", "Other clicks"]) {
      expect(factLine(panel, label)).toBe(
        `${label}Not counted: the order date could not be read`,
      );
    }
    expect(factLine(panel, "First link")).toBe(
      `First link${formatDateTimeLine(FIRST_LINK_AT)}`,
    );
  });

  it("a member with no link for this shop says so on First link", () => {
    render(
      <HeldPanel
        row={reviewed({
          click_proof: {
            window_days: 30,
            this_shop_clicks: 0,
            other_clicks: 0,
            first_link_at: null,
          },
        })}
        onClose={vi.fn()}
      />,
    );
    expect(factLine(screen.getByRole("dialog"), "First link")).toBe(
      "First linkNo link for this shop",
    );
  });
});
