import { describe, expect, it } from "vitest";

import { GUIDE } from "@mobile/design/guide/guideTokens";
import {
  MISSING_GUIDE_STATUS_FILTERS,
  missingClaimSteps,
  missingDateFromDmy,
  missingDateFromIso,
  missingPhotoTile,
  missingRowLine,
  missingStatus,
} from "@mobile/screens/guide/missing/missingGuideModel";

/*
 * Missing orders, the whole page the owner picked (2026-10-14/15, canvas
 * "คำสั่งซื้อที่หายไป"): claim rows with "order · date · amount", a coloured
 * status word, C-dot steps in the details pop-up, and photos 3 to a row.
 */
describe("Missing orders guide · model", () => {
  it("status > given each claim status > the word and colour the Wallet rows use", () => {
    // #3115 (owner decision 2 Oct 2026): Submitted → Reviewing → Confirmed / Rejected.
    expect(missingStatus("pending")).toEqual({ color: GUIDE.amber, word: "Submitted" });
    expect(missingStatus("under_review")).toEqual({ color: GUIDE.amber, word: "Reviewing" });
    expect(missingStatus("approved")).toEqual({ color: GUIDE.greenText, word: "Confirmed" });
    expect(missingStatus("rejected")).toEqual({ color: GUIDE.red, word: "Rejected" });
  });

  it("filters > given the status chips > All first, then the three words, never under_review", () => {
    expect(MISSING_GUIDE_STATUS_FILTERS.map((filter) => filter.value)).toEqual([
      "all",
      "pending",
      "under_review",
      "approved",
      "rejected",
    ]);
    expect(MISSING_GUIDE_STATUS_FILTERS.map((filter) => filter.label)).toEqual([
      "All",
      "Submitted",
      "Reviewing",
      "Confirmed",
      "Rejected",
    ]);
  });

  it("dates > given a purchase date > reads as the guide's sheet date in the member's language", () => {
    expect(missingDateFromIso("2026-09-15", "th")).toBe("15 ก.ย. 2026");
    expect(missingDateFromIso("2026-09-15T00:00:00.000Z", "en")).toBe("Sep 15, 2026");
    expect(missingDateFromDmy("15-09-2026", "th")).toBe("15 ก.ย. 2026");
  });

  it("dates > given nothing usable > an empty string, never 'Invalid Date'", () => {
    expect(missingDateFromIso("", "th")).toBe("");
    expect(missingDateFromIso("not a date", "th")).toBe("");
    expect(missingDateFromDmy("", "th")).toBe("");
  });

  it("row > given a claim > line 2 is order ID · purchase date · amount, cut to 2 decimals", () => {
    expect(
      missingRowLine({ currency: "THB", orderAmount: 1250.999, orderId: "240915ABCD1234", purchaseDate: "2026-09-15" }, "th"),
    ).toBe("240915ABCD1234 · 15 ก.ย. 2026 · 1,250.99 THB");
  });

  it("steps > given a claim still being checked > sent done, the partner check is now, the result waits", () => {
    const steps = missingClaimSteps({ resolvedAt: null, status: "pending", submittedDate: "2026-09-20T09:40:00.000Z" }, "th");
    expect(steps.map((step) => [step.state, step.title])).toEqual([
      ["done", "Claim sent"],
      ["now", "Partner is checking"],
      ["todo", "Result"],
    ]);
    expect(steps[0].meta).toBe("20 ก.ย. 2026");
    expect(steps[1]).toMatchObject({ explain: true, meta: "You are here", metaColor: GUIDE.amber });
    expect(steps[2].meta).toBe("Confirmed or rejected");
  });

  it("steps > given an approved claim > every step done and the result names the day, in Green text", () => {
    const steps = missingClaimSteps(
      { resolvedAt: "2026-09-28T03:00:00.000Z", status: "approved", submittedDate: "2026-09-20T09:40:00.000Z" },
      "th",
    );
    expect(steps.map((step) => [step.state, step.title])).toEqual([
      ["done", "Claim sent"],
      ["done", "Partner has checked"],
      ["now", "Confirmed"],
    ]);
    expect(steps[2]).toMatchObject({ dotColor: GUIDE.green, explain: false, meta: "28 ก.ย. 2026", metaColor: GUIDE.greenText });
  });

  it("steps > given a rejected claim > the result step is red", () => {
    const steps = missingClaimSteps(
      { resolvedAt: "2026-09-28T03:00:00.000Z", status: "rejected", submittedDate: "2026-09-20T09:40:00.000Z" },
      "en",
    );
    expect(steps[2]).toMatchObject({ dotColor: GUIDE.red, meta: "Sep 28, 2026", metaColor: GUIDE.red, state: "now", title: "Rejected" });
  });

  /*
   * Owner wording, 13 Nov 2026: a rejected claim says why, with the brand as
   * the one who decided. The step carries the English line with {brand}; the
   * screen translates it and puts the shop's name in.
   */
  it.each([
    [
      "no_matching_click",
      "Your order was tracked through another affiliate's link",
    ],
    [
      "cancelled_or_returned",
      "{brand} informed us that your order was cancelled or returned",
    ],
    [
      "terms_not_met",
      "{brand} informed us that your order doesn't match its terms and conditions",
    ],
    ["cannot_track", "{brand} can't track your order"],
    [
      "campaign_stopped",
      "{brand} rejected it and stopped paying cashback for this campaign",
    ],
    [
      "wrong_details",
      "Wrong details. Please check the order details and submit again",
    ],
    ["past_window", "{brand}'s investigation period has closed"],
    ["already_tracked", "Already tracked. Please check your order in Wallet"],
  ] as const)(
    "steps > given a claim rejected for %s > the result step carries the owner's line",
    (rejectionReason, line) => {
      const steps = missingClaimSteps(
        {
          rejectionReasonType: rejectionReason,
          resolvedAt: "2026-09-28T03:00:00.000Z",
          status: "rejected",
          submittedDate: "2026-09-20T09:40:00.000Z",
        },
        "en",
      );
      expect(steps[2].reason).toBe(line);
    },
  );

  it("steps > given a rejected claim with no reason, or any other claim > no reason line", () => {
    const rejected = missingClaimSteps(
      {
        rejectionReasonType: null,
        resolvedAt: "2026-09-28T03:00:00.000Z",
        status: "rejected",
        submittedDate: "2026-09-20T09:40:00.000Z",
      },
      "en",
    );
    expect(rejected[2].reason).toBeNull();
    const approved = missingClaimSteps(
      {
        rejectionReasonType: "wrong_details",
        resolvedAt: "2026-09-28T03:00:00.000Z",
        status: "approved",
        submittedDate: "2026-09-20T09:40:00.000Z",
      },
      "en",
    );
    expect(approved.every((step) => step.reason === null)).toBe(true);
  });

  it("photos > given a phone width > 3 tiles to a row with 12 between, filling the 16 page edges", () => {
    // 393 wide: (393 − 32 − 24) / 3 = 112.33, floored to whole pixels.
    expect(missingPhotoTile(393)).toBe(112);
    expect(missingPhotoTile(375)).toBe(106);
  });
});
