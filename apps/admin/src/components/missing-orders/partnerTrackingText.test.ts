import { describe, expect, it } from "vitest";

import type { MissingOrderPartnerTracking } from "@gogocash/contracts";

import { formatDateTime } from "@/lib/dateFormat";

import {
  claimStatusLabel,
  failedTapCountText,
  failedTapText,
  failureReasonText,
  partnerOfferLabel,
  sendPackText,
  submittedLine,
  tapCountText,
  tapDayWording,
} from "./partnerTrackingText";

const FOUND: MissingOrderPartnerTracking = {
  found: true,
  partnerFrom: "last_tap",
  partner: "Involve Asia",
  partnerSource: "involve",
  programme: "Shopee TH - CPS",
  providerOfferId: 5031,
  lastTapAt: "2026-09-18T07:03:00.000Z",
  tapCount: 1,
  programmeTaps: [
    {
      partner: "Involve Asia",
      programme: "Shopee TH - CPS",
      lastTapAt: "2026-09-18T07:03:00.000Z",
    },
  ],
};

describe("claimStatusLabel", () => {
  it("given a claim not yet sent to the partner > then it reads new", () => {
    expect(claimStatusLabel("pending")).toBe("new");
  });

  // #3115: "Submitted" is the member's word for their own filing; the team's
  // status for a claim sent to the partner is "Sent to partner".
  it("given a claim sent to the partner > then it reads sent to partner", () => {
    expect(claimStatusLabel("under_review")).toBe("sent to partner");
  });

  it("given the partner's answer > then it keeps the partner status", () => {
    expect(claimStatusLabel("approved")).toBe("approved");
    expect(claimStatusLabel("rejected")).toBe("rejected");
  });
});

describe("tapDayWording", () => {
  const purchase = "2026-09-18T00:00:00.000Z";

  it("given a tap on the purchase day > then says same day", () => {
    expect(tapDayWording("2026-09-18T07:03:00.000Z", purchase)).toBe(
      "Same day as purchase",
    );
  });

  it("given a tap just after midnight in Bangkok > then still counts as the purchase day", () => {
    // 17:30 UTC on the 17th is 00:30 on the 18th in Bangkok.
    expect(tapDayWording("2026-09-17T17:30:00.000Z", purchase)).toBe(
      "Same day as purchase",
    );
  });

  it("given a tap the day before > then says 1 day before", () => {
    expect(tapDayWording("2026-09-17T09:00:00.000Z", purchase)).toBe(
      "1 day before purchase",
    );
  });

  it("given a tap several days before > then counts the days", () => {
    expect(tapDayWording("2026-09-10T02:00:00.000Z", purchase)).toBe(
      "8 days before purchase",
    );
  });

  it("given no tap or no purchase date > then says nothing", () => {
    expect(tapDayWording(null, purchase)).toBeNull();
    expect(tapDayWording("2026-09-18T07:03:00.000Z", "")).toBeNull();
  });
});

describe("tapCountText", () => {
  it("given no taps > then shows 0", () => {
    expect(
      tapCountText({ ...FOUND, found: false, tapCount: 0, programmeTaps: [] }),
    ).toBe("0");
  });

  it("given one tap > then shows 1 tap", () => {
    expect(tapCountText(FOUND)).toBe("1 tap");
  });

  it("given taps on two programmes > then names both counts", () => {
    expect(
      tapCountText({
        ...FOUND,
        tapCount: 2,
        programmeTaps: [
          { ...FOUND.programmeTaps[0], programme: "Shopee TH (KOL) - CPS" },
          FOUND.programmeTaps[0],
        ],
      }),
    ).toBe("2 taps · 2 programmes");
  });

  it("given several taps on one programme > then shows the tap count only", () => {
    expect(tapCountText({ ...FOUND, tapCount: 3 })).toBe("3 taps");
  });
});

describe("partnerOfferLabel", () => {
  it("given Involve Asia > then uses the short Involve name", () => {
    expect(partnerOfferLabel(FOUND)).toBe("Involve offer 5031");
  });

  it("given another partner > then uses the partner name", () => {
    expect(
      partnerOfferLabel({
        ...FOUND,
        partner: "AccessTrade",
        providerOfferId: 77,
      }),
    ).toBe("AccessTrade offer 77");
  });

  it("given no partner offer id > then shows nothing", () => {
    expect(partnerOfferLabel({ ...FOUND, providerOfferId: null })).toBeNull();
  });
});

describe("sendPackText", () => {
  it("given a traced claim > then lists the fields the partner tool asks for, member tag included", () => {
    expect(
      sendPackText(
        {
          userId: "507f1f77bcf86cd799439011",
          orderId: "250918QK7XT3MB",
          purchaseDate: "2026-09-18T00:00:00.000Z",
          orderAmount: 1250,
        },
        FOUND,
      ),
    ).toBe(
      [
        "Advertiser: Shopee TH - CPS",
        "Order ID: 250918QK7XT3MB",
        "Purchase date: 18/09/2026",
        "Sale amount: 1,250 THB",
        // #3115: Sub ID 1 is the member tag the partner reports back, so the
        // partner's answer can be linked to the claimant automatically.
        "Member tag (Sub ID 1): user_id:507f1f77bcf86cd799439011",
      ].join("\n"),
    );
  });
});

describe("submittedLine", () => {
  it("given a claim with no submission record > then still says it was sent to the partner", () => {
    expect(
      submittedLine({
        partnerSubmittedTo: null,
        partnerSubmittedAt: null,
        partnerSubmittedByName: null,
      }),
    ).toBe("Sent to partner");
  });

  it("given who sent it and where > then names the partner and the admin", () => {
    const line = submittedLine({
      partnerSubmittedTo: "Involve Asia",
      partnerSubmittedAt: "2026-09-19T03:20:00.000Z",
      partnerSubmittedByName: "Ploy",
    });

    expect(line.startsWith("Sent to Involve Asia · 19/09/2026 ")).toBe(true);
    expect(line.endsWith(" · by Ploy")).toBe(true);
  });
});

describe("failedTapText", () => {
  const lastFailedTapAt = "2026-09-17T14:40:00.000Z";

  it("given an API that did not read failed taps > then says nothing", () => {
    expect(failedTapText(FOUND)).toBeNull();
  });

  it("given no failed taps > then shows 0", () => {
    expect(
      failedTapText({
        ...FOUND,
        failedTapCount: 0,
        lastFailedTapAt: null,
        failureCodes: [],
      }),
    ).toBe("0");
  });

  it("given one failed tap > then shows it with the time", () => {
    expect(
      failedTapText({ ...FOUND, failedTapCount: 1, lastFailedTapAt }),
    ).toBe(
      `1 failed tap · last ${formatDateTime(lastFailedTapAt, { seconds: false })}`,
    );
  });

  it("given several failed taps > then counts them and shows the last time", () => {
    expect(
      failedTapText({ ...FOUND, failedTapCount: 2, lastFailedTapAt }),
    ).toBe(
      `2 failed taps · last ${formatDateTime(lastFailedTapAt, { seconds: false })}`,
    );
  });

  it("given a lower-bound count > then marks it with a plus", () => {
    const capped = { ...FOUND, failedTapCountCapped: true };
    expect(
      failedTapText({ ...capped, failedTapCount: 2, lastFailedTapAt }),
    ).toBe(
      `2+ failed taps · last ${formatDateTime(lastFailedTapAt, { seconds: false })}`,
    );
    expect(
      failedTapText({ ...capped, failedTapCount: 1, lastFailedTapAt }),
    ).toBe(
      `1+ failed taps · last ${formatDateTime(lastFailedTapAt, { seconds: false })}`,
    );
  });

  it("given a lower bound of zero > then says nothing, as not known", () => {
    expect(
      failedTapText({
        ...FOUND,
        failedTapCount: 0,
        failedTapCountCapped: true,
        lastFailedTapAt: null,
        failureCodes: [],
      }),
    ).toBeNull();
  });
});

describe("failedTapCountText", () => {
  it("given a shop > then names it between the count and taps", () => {
    expect(failedTapCountText({ ...FOUND, failedTapCount: 1 }, "Shopee")).toBe(
      "1 failed Shopee tap",
    );
    expect(
      failedTapCountText(
        { ...FOUND, failedTapCount: 2, failedTapCountCapped: true },
        "Shopee",
      ),
    ).toBe("2+ failed Shopee taps");
  });
});

describe("failureReasonText", () => {
  it("given failure codes > then turns each into plain words", () => {
    expect(
      failureReasonText([
        "OFFER_NOT_AVAILABLE",
        "HTTP_502",
        "UNEXPECTED_ERROR",
      ]),
    ).toBe("Offer not available, HTTP 502, Unexpected error");
  });

  it("given no codes > then says nothing", () => {
    expect(failureReasonText([])).toBeNull();
    expect(failureReasonText(undefined)).toBeNull();
  });
});
