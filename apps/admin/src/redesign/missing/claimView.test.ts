import type { MissingOrderClaim } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import {
  canFileWithPartner,
  claimProgress,
  claimStage,
  failedTapsText,
  fileTickText,
  partnerAnswer,
  proofUrl,
  purchaseDay,
  statusSub,
  submittedLine,
  trackingNote,
} from "./claimView";

const at = (month: number, day: number, hour: number, minute: number) =>
  new Date(2026, month - 1, day, hour, minute).toISOString();

const found = {
  found: true,
  partnerFrom: "last_tap" as const,
  partner: "Involve Asia",
  partnerSource: "involve",
  programme: "Shopee TH - CPS",
  providerOfferId: 5031,
  lastTapAt: at(10, 14, 19, 58),
  tapCount: 3,
  programmeTaps: [],
};

function claim(over: Partial<MissingOrderClaim> = {}): MissingOrderClaim {
  return {
    id: "66f1c2a9e4b07d3a1c5e8f99",
    userId: "66f1c2a9e4b07d3a1c5e8f20",
    userName: "Somchai Jaidee",
    email: "somchai@example.com",
    phone: "+66 81 234 5678",
    merchantId: "66f1c2a9e4b07d3a1c5e8f30",
    merchantName: "Shopee TH",
    offerSource: "involve",
    providerOfferId: 5031,
    orderId: "1234567890120001",
    orderAmount: 1290,
    currency: "THB",
    purchaseDate: "2026-10-14T00:00:00.000Z",
    expectedCashback: null,
    overrideCashback: null,
    submittedDate: at(10, 14, 20, 41),
    remarks: "",
    status: "pending",
    assignedTo: null,
    evidence: [],
    notes: [],
    resolutionNote: null,
    rejectionReason: null,
    resolvedAt: null,
    schemaVersion: 2,
    partnerTracking: found,
    ...over,
  };
}

const states = (c: MissingOrderClaim) => claimProgress(c).map((s) => s.state);

describe("claimStage", () => {
  it("given each stored status > then the stage the guide names", () => {
    expect(claimStage(claim())).toBe("new");
    expect(claimStage(claim({ status: "under_review" }))).toBe("submitted");
    expect(claimStage(claim({ status: "approved" }))).toBe("approved");
    expect(claimStage(claim({ status: "rejected" }))).toBe("rejected");
  });

  it("given a New claim whose order the partner already tracked > then Tracking", () => {
    const tracked = claim({
      trackedConversions: [
        {
          conversionId: "990000004",
          status: "approved",
          offerName: "Shopee",
          convertedAt: null,
        },
      ],
    });
    expect(claimStage(tracked)).toBe("tracking");
    expect(canFileWithPartner(tracked)).toBe(false);
  });
});

describe("trackingNote and the tick", () => {
  it("given a Shop Now tap > then no note and the tick names the partner", () => {
    expect(trackingNote(claim())).toBeNull();
    expect(canFileWithPartner(claim())).toBe(true);
    expect(fileTickText(claim())).toBe(
      "I filed this order in Involve Asia's Missing Conversion Tool.",
    );
  });

  it("given no tap and no failed tap > then *No tracking found and no tick", () => {
    const none = claim({
      partnerTracking: {
        ...found,
        found: false,
        partnerFrom: "customer_pick",
        lastTapAt: null,
        tapCount: 0,
      },
    });
    expect(trackingNote(none)).toBe("none");
    expect(canFileWithPartner(none)).toBe(false);
  });

  it("given a failed Shop Now tap > then *Shop Now link failed and the tick stays", () => {
    const failed = claim({
      partnerTracking: {
        ...found,
        found: false,
        lastTapAt: null,
        tapCount: 0,
        failedTapCount: 2,
      },
    });
    expect(trackingNote(failed)).toBe("failed");
    expect(canFileWithPartner(failed)).toBe(true);
  });

  it("given no tracking read at all > then no note, and the tick without a partner name", () => {
    const unknown = claim({ partnerTracking: null });
    expect(trackingNote(unknown)).toBeNull();
    expect(fileTickText(unknown)).toBe(
      "I filed this order in the partner's Missing Conversion Tool.",
    );
  });

  it("given a submitted claim > then no tick: submit is one-way", () => {
    expect(canFileWithPartner(claim({ status: "under_review" }))).toBe(false);
  });
});

describe("the lines under pills and steps", () => {
  it("given a submitted claim > then the submit date under the pill and who sent it", () => {
    const sent = claim({
      status: "under_review",
      partnerSubmittedAt: at(10, 13, 10, 20),
      partnerSubmittedByName: "ploy.k",
      partnerSubmittedTo: "Involve Asia",
    });
    expect(statusSub(sent)).toBe("13/10/2026");
    expect(submittedLine(sent)).toBe(
      "Submitted to Involve Asia by ploy.k · 13/10/2026 · 10:20",
    );
  });

  it("given a rejected claim > then the partner's reason under the pill", () => {
    expect(
      statusSub(
        claim({
          status: "rejected",
          rejectionReason: "Not match with advertiser report",
        }),
      ),
    ).toBe("Not match with advertiser report");
  });

  it("given an approved claim > then no line: the API cannot tell paid from not paid yet", () => {
    expect(statusSub(claim({ status: "approved" }))).toBeUndefined();
  });

  it("given a purchase date stored as UTC midnight > then that calendar day", () => {
    expect(purchaseDay(claim())).toBe("14/10/2026");
  });

  it("given failed taps > then the count and when, hidden at zero", () => {
    expect(
      failedTapsText({
        ...found,
        failedTapCount: 2,
        lastFailedTapAt: at(9, 17, 21, 40),
      }),
    ).toBe("2 failed taps · last 17/09/2026 · 21:40");
    expect(
      failedTapsText({
        ...found,
        failedTapCount: 1,
        failedTapCountCapped: true,
      }),
    ).toBe("1+ failed taps");
    expect(failedTapsText({ ...found, failedTapCount: 0 })).toBeNull();
    expect(failedTapsText(found)).toBeNull();
  });
});

describe("claimProgress: the money rule's order", () => {
  it("given any claim > then the five steps, partner pays GoGoCash before the member can withdraw", () => {
    expect(claimProgress(claim()).map((s) => s.title)).toEqual([
      "Member filed the claim",
      "Partner has the order",
      "Partner approved the order",
      "Partner paid GoGoCash",
      "Member can withdraw",
    ]);
    const steps = claimProgress(claim({ status: "approved" }));
    expect(steps[3].sub).toBe("Only after this is the member paid");
    expect(steps[4].sub).toBe("Never paid from this page");
  });

  it("given a New claim > then step 2 is next, telling the admin to file it", () => {
    const steps = claimProgress(claim());
    expect(states(claim())).toEqual([
      "done",
      "current",
      "todo",
      "todo",
      "todo",
    ]);
    expect(steps[0].sub).toBe("14/10/2026 · 20:41");
    expect(steps[1].sub).toBe(
      "Not yet: file it in Involve Asia's Missing Conversion Tool, then tick it as submitted",
    );
  });

  it("given a submitted claim > then step 3 is next and step 2 says who sent it", () => {
    const sent = claim({
      status: "under_review",
      partnerSubmittedAt: at(10, 13, 10, 20),
      partnerSubmittedByName: "ploy.k",
    });
    expect(states(sent)).toEqual(["done", "done", "current", "todo", "todo"]);
    expect(claimProgress(sent)[1].sub).toBe(
      "Submitted to the partner by ploy.k · 13/10/2026 · 10:20",
    );
  });

  it("given an approved claim > then the partner's payment to GoGoCash is next", () => {
    const approved = claim({
      status: "approved",
      resolvedAt: at(10, 13, 2, 10),
      partnerRecord: {
        status: "approved",
        conversionIds: ["990000021"],
        linkedAt: at(10, 13, 2, 10),
      },
    });
    expect(states(approved)).toEqual([
      "done",
      "done",
      "done",
      "current",
      "todo",
    ]);
    expect(claimProgress(approved)[2].sub).toBe(
      "Conversion 990000021 · 13/10/2026 · 02:10",
    );
  });

  it("given a rejected claim > then step 3 failed with the reason and nothing after it", () => {
    const rejected = claim({
      status: "rejected",
      rejectionReason: "Order cancelled",
    });
    expect(states(rejected)).toEqual([
      "done",
      "done",
      "failed",
      "todo",
      "todo",
    ]);
    expect(claimProgress(rejected)[2].sub).toBe("Rejected · Order cancelled");
  });

  it("given a Tracking claim > then step 2 reads tracked automatically and steps follow its conversion", () => {
    const tracked = claim({
      trackedConversions: [
        {
          conversionId: "990000004",
          status: "approved",
          offerName: "Shopee",
          convertedAt: at(10, 12, 9, 12),
        },
      ],
    });
    expect(states(tracked)).toEqual([
      "done",
      "done",
      "done",
      "current",
      "todo",
    ]);
    expect(claimProgress(tracked)[1].sub).toBe(
      "Tracked automatically, before the claim · conversion 990000004",
    );
    const pending = claim({
      trackedConversions: [
        {
          conversionId: "990000005",
          status: "pending",
          offerName: "Shopee",
          convertedAt: null,
        },
      ],
    });
    expect(states(pending)).toEqual([
      "done",
      "done",
      "current",
      "todo",
      "todo",
    ]);
  });
});

describe("partnerAnswer", () => {
  it("given no partner record > then none", () => {
    expect(partnerAnswer(claim({ status: "under_review" }))).toBeNull();
  });

  it("given a linked rejected record > then its conversion, status, link time and reason", () => {
    expect(
      partnerAnswer(
        claim({
          status: "rejected",
          rejectionReason: "Not match with advertiser report",
          partnerRecord: {
            status: "rejected",
            conversionIds: ["990000051"],
            linkedAt: at(10, 11, 2, 0),
          },
        }),
      ),
    ).toEqual({
      conversionIds: ["990000051"],
      status: "Rejected",
      dateLabel: "Linked",
      date: at(10, 11, 2, 0),
      reason: "Not match with advertiser report",
    });
  });

  it("given a Tracking claim > then the conversion the partner tracked before the claim", () => {
    expect(
      partnerAnswer(
        claim({
          trackedConversions: [
            {
              conversionId: "990000004",
              status: "approved",
              offerName: "Shopee",
              convertedAt: at(10, 12, 9, 12),
            },
          ],
        }),
      ),
    ).toMatchObject({
      conversionIds: ["990000004"],
      status: "Approved",
      dateLabel: "Converted",
    });
  });
});

describe("proofUrl", () => {
  // Claims filed before uploads moved to object storage hold bare Google
  // Drive file ids. The admin stream refuses those, so they show as the Drive
  // thumbnail, the way withdraw slips do.
  it("given a bare legacy Drive id > then its Drive thumbnail", () => {
    expect(proofUrl("1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh")).toBe(
      "https://drive.google.com/thumbnail?id=1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh&sz=w640",
    );
  });

  it("given a stored-media ref > then the admin's private media stream", () => {
    expect(
      proofUrl("https://media.gogocash.co/missing-orders/abc/slip.webp"),
    ).toBe(
      "/api/backend/admin/stored-media/stream?ref=https%3A%2F%2Fmedia.gogocash.co%2Fmissing-orders%2Fabc%2Fslip.webp",
    );
    expect(proofUrl("missing-orders/abc/slip.webp")).toBe(
      "/api/backend/admin/stored-media/stream?ref=missing-orders%2Fabc%2Fslip.webp",
    );
  });
});
