import { describe, expect, it } from "vitest";

import {
  FIXTURE_AGENT_READ,
  FIXTURE_FEE,
  FIXTURE_READ,
  FIXTURE_TOP_BRANDS,
  FIXTURE_TX_VIEWED_CONVERSION,
  FIXTURE_TX_VIEWED_WITHDRAWAL,
  FIXTURE_WAITING_CHANGES,
  FIXTURE_WITHDRAW,
} from "./activityFixtures";
import {
  ACTIVITY_ACTION_FILTERS,
  actionArea,
  actionLabel,
  activityRangeQuery,
  actorKindLabel,
  bangkokDayKey,
  changeLine,
  changesStatus,
  eventTimeLabel,
  groupByDay,
  isApprovedWithdrawal,
  memberUserIdFromEvent,
  openedRecordRows,
  topBrandsFromEvent,
  viaLabel,
} from "./activityModel";

describe("viaLabel (#5706 S17)", () => {
  it("says a read the browser agent made came via the browser agent", () => {
    expect(viaLabel(FIXTURE_AGENT_READ)).toBe("via browser agent");
  });

  it("says nothing for a page's read, a change, or a value it does not know", () => {
    expect(viaLabel(FIXTURE_READ)).toBeNull();
    expect(viaLabel(FIXTURE_FEE)).toBeNull();
    expect(viaLabel({ ...FIXTURE_AGENT_READ, via: "mcp" as never })).toBeNull();
  });
});

describe("activityModel", () => {
  it("labels actors and actions in plain words", () => {
    expect(actorKindLabel("admin")).toBe("Admin");
    expect(actorKindLabel("customer")).toBe("Member");
    expect(actorKindLabel("system")).toBe("System");
    expect(actionLabel("top_brands.saved")).toBe("Top brands saved");
    expect(actionLabel("withdraw.status_changed")).toBe(
      "Withdrawal status changed",
    );
    expect(actionLabel("market_availability.launch_changed")).toBe(
      "Market launch changed",
    );
    expect(actionLabel("search_featured_term.created")).toBe(
      "Featured search term added",
    );
    // #3960: page 44's Pause and Resume (and every other programme save).
    expect(actionLabel("referral_programme.updated")).toBe(
      "Referral programme updated",
    );
    // #4209: the GoGoPass member reads the API logs.
    expect(actionLabel("gogopass.members_viewed")).toBe(
      "Viewed GoGoPass members",
    );
    expect(actionLabel("gogopass.member_viewed")).toBe(
      "Viewed a member's GoGoPass",
    );
    // #3478: the member page's sign-in read, as the API logs it.
    expect(actionLabel("member.sign_ins_viewed")).toBe(
      "Viewed a member's sign-ins",
    );
    // #5723 slice 2.4: the member's Messages tab, as the API logs it.
    expect(actionLabel("member.messages_viewed")).toBe(
      "Viewed a member's messages",
    );
  });

  it("names the membership tier events and files them under Members (#4367)", () => {
    expect(actionLabel("membership_tier.created")).toBe(
      "Membership tier created",
    );
    expect(actionLabel("membership_tier.updated")).toBe(
      "Membership tier updated",
    );
    expect(actionLabel("membership_tier.deleted")).toBe(
      "Membership tier deleted",
    );
    expect(actionArea("membership_tier.deleted")).toBe("Members");
    expect(actionArea("membership_tier.created")).toBe("Members");
    expect(ACTIVITY_ACTION_FILTERS).toContainEqual({
      area: "Members",
      action: "membership_tier.deleted",
      label: "Membership tier deleted",
    });
  });

  it("offers the partner re-reads' entries under Money and keeps each entry's own words (#5211)", () => {
    // Page 22's month Apply, its IDs box and partner refresh all write
    // `conversion.partner_refresh`, a start entry and a finish entry each.
    expect(ACTIVITY_ACTION_FILTERS).toContainEqual({
      area: "Money",
      action: "conversion.partner_refresh",
      label: "Refresh from partner",
    });
    expect(actionArea("conversion.partner_refresh")).toBe("Money");
    expect(
      actionLabel(
        "conversion.partner_refresh",
        "Read 1 of 2 Involve conversion IDs again",
      ),
    ).toBe("Read 1 of 2 Involve conversion IDs again");
  });

  it("formats a before → after line", () => {
    expect(changeLine(FIXTURE_FEE.changes[0]!)).toBe("system · TH: 5 % → 6 %");
    expect(changeLine(FIXTURE_WITHDRAW.changes[0]!)).toBe("pending → approved");
  });

  it("PIN: shows a payouts hold reason on the line page 71's reasons use (#3960)", () => {
    expect(
      changeLine({
        field: "hold_reason",
        country: null,
        before: null,
        after: "Partner payout file late",
        before_unit: null,
        after_unit: null,
      }),
    ).toBe("hold_reason: — → Partner payout file late");
  });

  it("groups events by Bangkok day, newest day first", () => {
    const groups = groupByDay([FIXTURE_FEE, FIXTURE_WITHDRAW]);
    expect(groups.map((g) => g.dayKey)).toEqual([
      bangkokDayKey(FIXTURE_FEE.occurred_at),
    ]);
    expect(groups[0]?.events.map((e) => e._id)).toEqual([
      "act_fee",
      "act_withdraw",
    ]);
  });

  it("marks approved withdrawals and Top brands lists", () => {
    expect(isApprovedWithdrawal(FIXTURE_WITHDRAW)).toBe(true);
    expect(
      topBrandsFromEvent(FIXTURE_TOP_BRANDS).desktop.map((b) => b.name),
    ).toEqual(["Shopee TH", "Lazada TH"]);
  });

  it("treats a missing changes field as waiting on the server", () => {
    expect(changesStatus(FIXTURE_WAITING_CHANGES)).toBe("waiting");
    expect(changesStatus(FIXTURE_FEE)).toBe("ready");
    expect(changesStatus({ ...FIXTURE_FEE, changes: [] })).toBe("empty");
  });

  it("names what an opened transaction's read opened: the record, then whose data it is (#5536)", () => {
    expect(openedRecordRows(FIXTURE_TX_VIEWED_WITHDRAWAL)).toEqual([
      {
        label: "Withdrawal ID",
        id: "665f0c0ffee0000000000d01",
        copyLabel: "Copy withdrawal ID 665f0c0ffee0000000000d01",
      },
      {
        label: "Member User ID",
        id: "665f0c0ffee0000000000003",
        copyLabel: "Copy member User ID 665f0c0ffee0000000000003",
      },
    ]);
    // A buyer's conversion: the member a claim gave it, its MyCashback
    // account and the member who linked that account, which the entry does
    // not tell apart.
    expect(openedRecordRows(FIXTURE_TX_VIEWED_CONVERSION)).toEqual([
      {
        label: "Conversion ID",
        id: "665f0c0ffee0000000000c02",
        copyLabel: "Copy conversion ID 665f0c0ffee0000000000c02",
      },
      {
        label: "Person 1",
        id: "665f0c0ffee0000000000003",
        copyLabel: "Copy person 1 ID 665f0c0ffee0000000000003",
      },
      {
        label: "Person 2",
        id: "665f0c0ffee0000000000a01",
        copyLabel: "Copy person 2 ID 665f0c0ffee0000000000a01",
      },
      {
        label: "Person 3",
        id: "665f0c0ffee0000000000005",
        copyLabel: "Copy person 3 ID 665f0c0ffee0000000000005",
      },
    ]);
    // A record that names no one still says which record was read.
    expect(
      openedRecordRows({
        ...FIXTURE_TX_VIEWED_CONVERSION,
        metadata: { ...FIXTURE_TX_VIEWED_CONVERSION.metadata, subject_ids: [] },
      }),
    ).toEqual([
      {
        label: "Conversion ID",
        id: "665f0c0ffee0000000000c02",
        copyLabel: "Copy conversion ID 665f0c0ffee0000000000c02",
      },
    ]);
    // An entry written before #5536 names the member as its entity: the
    // Member block shows it, and this block does not.
    const before = {
      ...FIXTURE_TX_VIEWED_WITHDRAWAL,
      entity_type: "user",
      entity_id: "665f0c0ffee0000000000003",
    };
    expect(openedRecordRows(before)).toBeNull();
    expect(memberUserIdFromEvent(before)).toBe("665f0c0ffee0000000000003");
    // No other entry has the block, a flag on the same record included.
    expect(openedRecordRows(FIXTURE_WITHDRAW)).toBeNull();
    expect(
      openedRecordRows({
        ...FIXTURE_TX_VIEWED_WITHDRAWAL,
        action: "transaction.flag",
      }),
    ).toBeNull();
  });
});

describe("eventTimeLabel (one date per day header)", () => {
  // The Bangkok formatter is built once, when the module loads, so setting
  // TZ inside a test would not reach it. The viewer zones are the three-zone
  // runs (UTC in CI, Asia/Bangkok, America/Los_Angeles): under UTC and Los
  // Angeles a viewer-clock label reads 14:05 or 07:05, never 21:05.
  it("prints the Bangkok time of day only, never the date", () => {
    expect(
      eventTimeLabel({
        ...FIXTURE_FEE,
        occurred_at: "2026-11-01T14:05:09.000Z",
      }),
    ).toBe("21:05");
    // 23:30 UTC is 06:30 on the next Bangkok day, the day header it sits under.
    expect(
      eventTimeLabel({
        ...FIXTURE_FEE,
        occurred_at: "2026-10-31T23:30:00.000Z",
      }),
    ).toBe("06:30");
  });

  it("prints one dash for an unreadable time", () => {
    expect(eventTimeLabel({ ...FIXTURE_FEE, occurred_at: "not a date" })).toBe(
      "—",
    );
  });
});

describe("activityRangeQuery (#6547)", () => {
  it("activityRangeQuery > given one Bangkok day > then it spans that whole day, 00:00 to 23:59:59.999 Bangkok", () => {
    expect(activityRangeQuery("2026-11-15", "2026-11-15")).toEqual({
      from: "2026-11-14T17:00:00.000Z",
      to: "2026-11-15T16:59:59.999Z",
    });
  });

  it("activityRangeQuery > given only a From day > then To stays open", () => {
    expect(activityRangeQuery("2026-11-01", "")).toEqual({
      from: "2026-10-31T17:00:00.000Z",
      to: undefined,
    });
  });

  it("activityRangeQuery > given only a To day > then it ends at the close of that Bangkok day", () => {
    expect(activityRangeQuery("", "2026-12-31")).toEqual({
      from: undefined,
      to: "2026-12-31T16:59:59.999Z",
    });
  });

  it("activityRangeQuery > given empty or unreadable days > then nothing is sent", () => {
    expect(activityRangeQuery("", "")).toEqual({
      from: undefined,
      to: undefined,
    });
    expect(activityRangeQuery("2026-02-30", "soon")).toEqual({
      from: undefined,
      to: undefined,
    });
  });
});
