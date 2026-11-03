import { describe, expect, it } from "vitest";

import {
  FIXTURE_FEE,
  FIXTURE_TOP_BRANDS,
  FIXTURE_WAITING_CHANGES,
  FIXTURE_WITHDRAW,
} from "./activityFixtures";
import {
  ACTIVITY_ACTION_FILTERS,
  actionArea,
  actionLabel,
  actorKindLabel,
  bangkokDayKey,
  changeLine,
  changesStatus,
  groupByDay,
  isApprovedWithdrawal,
  topBrandsFromEvent,
} from "./activityModel";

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

  it("formats a before → after line", () => {
    expect(changeLine(FIXTURE_FEE.changes[0]!)).toBe("system · TH: 5 % → 6 %");
    expect(changeLine(FIXTURE_WITHDRAW.changes[0]!)).toBe("pending → approved");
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
});
