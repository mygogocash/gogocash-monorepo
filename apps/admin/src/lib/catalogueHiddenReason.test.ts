import { describe, expect, it } from "vitest";

import { catalogueHiddenReasonText } from "./catalogueHiddenReason";

describe("catalogueHiddenReasonText (#3112 S1)", () => {
  it("says why, by whom and when a hidden brand was hidden", () => {
    expect(
      catalogueHiddenReasonText({
        partner_availability: "unavailable",
        hidden_reason: "partner_dropped",
        hidden_at: "2026-10-01T05:00:00.000Z",
        hidden_by_type: "system",
        hidden_by_label: "Involve catalogue sync",
      }),
    ).toBe(
      "The partner no longer lists it · Involve catalogue sync · 2026-10-01 05:00 UTC",
    );
  });

  it("words each saved reason", () => {
    expect(
      catalogueHiddenReasonText({
        partner_availability: "unavailable",
        hidden_reason: "link_paused",
      }),
    ).toBe("Its link reaches a pause page");
    expect(
      catalogueHiddenReasonText({
        partner_availability: "unavailable",
        hidden_reason: "mint_failures",
        hidden_by_label: "Involve mint circuit",
      }),
    ).toBe("Its shopping links kept failing · Involve mint circuit");
  });

  it("says no reason was saved for a brand hidden before #3112", () => {
    expect(
      catalogueHiddenReasonText({
        partner_availability: "unavailable",
        hidden_reason: null,
      }),
    ).toBe("No reason saved");
    expect(
      catalogueHiddenReasonText({ partner_availability: "unavailable" }),
    ).toBe("No reason saved");
  });

  it("shows nothing for a brand that is not hidden", () => {
    expect(
      catalogueHiddenReasonText({
        partner_availability: "available",
        hidden_reason: "partner_dropped",
      }),
    ).toBeNull();
  });
});
