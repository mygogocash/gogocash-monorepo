import type {
  MissingOrderClaim,
  MissingOrderPartnerSettlement,
} from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import {
  STAGE_FILTER_OPTIONS,
  canFileWithPartner,
  claimProgress,
  claimStage,
  failedTapsText,
  fileTickText,
  partnerAnswer,
  proofUrl,
  purchaseDay,
  stageCounts,
  stageFilterCaption,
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

function settlement(
  over: Partial<MissingOrderPartnerSettlement> = {},
): MissingOrderPartnerSettlement {
  return {
    payment: "approved",
    paymentKnown: true,
    partnerPaid: false,
    conversionIds: ["990000041"],
    updatedAt: at(10, 14, 3, 20),
    cashback: 39,
    currency: "THB",
    withdrawable: false,
    ...over,
  };
}

/** Board 2F: the partner paid GoGoCash, and the wallet would pay the member. */
const PAID = claim({
  status: "approved",
  resolvedAt: at(10, 12, 2, 5),
  partnerRecord: {
    status: "approved",
    conversionIds: ["990000041"],
    linkedAt: at(10, 12, 2, 5),
  },
  partnerSettlement: settlement({
    payment: "paid",
    partnerPaid: true,
    withdrawable: true,
  }),
});

/** Board 2E: the partner approved the order and has not paid GoGoCash. */
const APPROVED = claim({
  status: "approved",
  resolvedAt: at(10, 13, 2, 10),
  partnerRecord: {
    status: "approved",
    conversionIds: ["990000021"],
    linkedAt: at(10, 13, 2, 10),
  },
  partnerSettlement: settlement({
    conversionIds: ["990000021"],
    updatedAt: at(10, 13, 2, 10),
    cashback: 51.61,
  }),
});

describe("claimStage", () => {
  it("given each stored status > then the stage the guide names", () => {
    expect(claimStage(claim())).toBe("new");
    expect(claimStage(claim({ status: "under_review" }))).toBe("submitted");
    expect(claimStage(claim({ status: "approved" }))).toBe("approved");
    expect(claimStage(claim({ status: "rejected" }))).toBe("rejected");
  });

  it("given an approved claim the partner paid > then Paid; approved and not paid stays Approved", () => {
    expect(claimStage(PAID)).toBe("paid");
    expect(claimStage(APPROVED)).toBe("approved");
  });

  it("given the partner's paid word is lost, or the settlement says paid without partnerPaid > then never Paid", () => {
    // A folded `approved` row with no word left: the API never claims Paid.
    expect(
      claimStage(
        claim({
          status: "approved",
          partnerSettlement: settlement({ paymentKnown: false }),
        }),
      ),
    ).toBe("approved");
    expect(
      claimStage(
        claim({
          status: "approved",
          partnerSettlement: settlement({
            payment: "paid",
            partnerPaid: false,
          }),
        }),
      ),
    ).toBe("approved");
  });

  it("given a claim not approved by us but carrying a paid settlement > then its stored stage wins", () => {
    // Paid is a kind of approved claim; a pending or submitted claim stays where it is.
    const paid = settlement({ payment: "paid", partnerPaid: true });
    expect(
      claimStage(claim({ status: "under_review", partnerSettlement: paid })),
    ).toBe("submitted");
    expect(
      claimStage(claim({ status: "rejected", partnerSettlement: paid })),
    ).toBe("rejected");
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

  it("given an approved claim > then 'Not paid yet' under the pill; a paid claim has no line", () => {
    expect(statusSub(APPROVED)).toBe("Not paid yet");
    expect(statusSub(claim({ status: "approved" }))).toBe("Not paid yet");
    expect(statusSub(PAID)).toBeUndefined();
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

  it("given a paid claim the wallet would pay > then every step done, the partner's payment time and the member's cashback", () => {
    expect(states(PAID)).toEqual(["done", "done", "done", "done", "done"]);
    const steps = claimProgress(PAID);
    expect(steps[2].sub).toBe("Conversion 990000041 · 12/10/2026 · 02:05");
    expect(steps[3].sub).toBe("14/10/2026 · 03:20");
    expect(steps[4].sub).toBe("39.00 THB cashback is withdrawable");
  });

  it("given a paid claim the wallet holds back > then the withdraw step is next and says so", () => {
    const held = claim({
      ...PAID,
      partnerSettlement: settlement({
        payment: "paid",
        partnerPaid: true,
        withdrawable: false,
      }),
    });
    expect(states(held)).toEqual(["done", "done", "done", "done", "current"]);
    expect(claimProgress(held)[4].sub).toBe("Not withdrawable yet");
  });

  it("given a paid claim with no price or time > then the steps say no number they do not have", () => {
    const bare = claim({
      ...PAID,
      partnerSettlement: settlement({
        payment: "paid",
        partnerPaid: true,
        withdrawable: true,
        cashback: null,
        updatedAt: null,
      }),
    });
    const steps = claimProgress(bare);
    expect(steps[3].sub).toBeUndefined();
    expect(steps[4].sub).toBe("Cashback is withdrawable");
  });

  it("given an approved claim the partner has not paid > then the partner's payment is next", () => {
    expect(states(APPROVED)).toEqual([
      "done",
      "done",
      "done",
      "current",
      "todo",
    ]);
    expect(claimProgress(APPROVED)[3].sub).toBe(
      "Only after this is the member paid",
    );
  });

  it("given an approved claim the wallet already lets withdraw, with the partner not paid > then step 4 is still next, never done", () => {
    // Board 2E in the mock, and folded pre-cutoff rows in production: the
    // wallet gate passes before the partner's paid word is known. Steps 4 and
    // 5 follow the partner's payment only (the money rule).
    const early = claim({
      ...APPROVED,
      partnerSettlement: settlement({
        conversionIds: ["990000021"],
        updatedAt: at(10, 13, 2, 10),
        cashback: 51.61,
        partnerPaid: false,
        withdrawable: true,
      }),
    });
    expect(states(early)).toEqual(["done", "done", "done", "current", "todo"]);
    const steps = claimProgress(early);
    expect(steps[3].sub).not.toBe("13/10/2026 · 02:10");
    expect(steps[4].sub).not.toContain("withdrawable");
  });

  it("given cashback the API sent uncut > then the steps cut it to 2 decimals, never round (#3106)", () => {
    const paidWith = (cashback: number) =>
      claimProgress(
        claim({
          ...PAID,
          partnerSettlement: settlement({
            payment: "paid",
            partnerPaid: true,
            withdrawable: true,
            cashback,
          }),
        }),
      )[4].sub;
    expect(paidWith(24.958)).toBe("24.95 THB cashback is withdrawable");
    expect(paidWith(9.999)).toBe("9.99 THB cashback is withdrawable");
    expect(paidWith(39.005)).toBe("39.00 THB cashback is withdrawable");
  });

  it("given a Tracking claim whose conversion the partner paid > then it follows that payment", () => {
    const tracked = claim({
      trackedConversions: [
        {
          conversionId: "990000004",
          status: "approved",
          offerName: "Shopee",
          convertedAt: at(10, 12, 9, 12),
        },
      ],
      partnerSettlement: settlement({
        payment: "paid",
        partnerPaid: true,
        withdrawable: true,
        conversionIds: ["990000004"],
      }),
    });
    expect(claimStage(tracked)).toBe("tracking");
    expect(states(tracked)).toEqual(["done", "done", "done", "done", "done"]);
    expect(claimProgress(tracked)[4].sub).toBe(
      "39.00 THB cashback is withdrawable",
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

  // Review round 2 (M1): a claim stays Submitted until the partner-record
  // sync writes (dry-run since R73), while the API already sends the
  // partner's conversion. Steps 3 to 5 follow that conversion, as Partner's
  // answer does; the stored stage still names the pill.
  const SUBMITTED = claim({
    status: "under_review",
    partnerSubmittedAt: at(10, 10, 7, 0),
    partnerSubmittedByName: "ploy.k",
  });

  it("given a Submitted claim the partner already paid > then every step done, as Partner's answer says, and the pill stays Submitted", () => {
    const paid = claim({
      ...SUBMITTED,
      partnerSettlement: settlement({
        payment: "paid",
        partnerPaid: true,
        withdrawable: true,
      }),
    });
    expect(claimStage(paid)).toBe("submitted");
    expect(statusSub(paid)).toBe("10/10/2026");
    expect(states(paid)).toEqual(["done", "done", "done", "done", "done"]);
    const steps = claimProgress(paid);
    expect(steps[1].sub).toBe(
      "Submitted to the partner by ploy.k · 10/10/2026 · 07:00",
    );
    // Step 4 carries when the partner's status changed; step 3 names the
    // conversion only, so the one time is not read as the approval time.
    expect(steps[2].sub).toBe("Conversion 990000041");
    expect(steps[3].sub).toBe("14/10/2026 · 03:20");
    expect(steps[4].sub).toBe("39.00 THB cashback is withdrawable");
    expect(partnerAnswer(paid)?.status).toBe("Paid");
  });

  it("given a Submitted claim the partner approved and has not paid > then step 3 done with its conversion and time, and the partner's payment next", () => {
    const approved = claim({
      ...SUBMITTED,
      partnerSettlement: settlement({ withdrawable: true }),
    });
    expect(claimStage(approved)).toBe("submitted");
    expect(states(approved)).toEqual([
      "done",
      "done",
      "done",
      "current",
      "todo",
    ]);
    const steps = claimProgress(approved);
    expect(steps[2].sub).toBe("Conversion 990000041 · 14/10/2026 · 03:20");
    expect(steps[3].sub).toBe("Only after this is the member paid");
    expect(steps[4].sub).toBe("Never paid from this page");
  });

  it("given a Submitted claim whose conversion the partner rejected > then step 3 failed, nothing after it, and no cashback", () => {
    const rejected = claim({
      ...SUBMITTED,
      partnerSettlement: settlement({ payment: "rejected", cashback: 39 }),
    });
    expect(claimStage(rejected)).toBe("submitted");
    expect(states(rejected)).toEqual([
      "done",
      "done",
      "failed",
      "todo",
      "todo",
    ]);
    expect(claimProgress(rejected)[2].sub).toBe(
      "Rejected · Conversion 990000041",
    );
    expect(partnerAnswer(rejected)).toMatchObject({
      status: "Rejected",
      cashback: null,
    });
  });

  it("given a Submitted claim whose conversion is still pending, or no conversion yet > then the partner decides next", () => {
    for (const sent of [
      SUBMITTED,
      claim({
        ...SUBMITTED,
        partnerSettlement: settlement({ payment: "pending" }),
      }),
    ]) {
      expect(states(sent)).toEqual(["done", "done", "current", "todo", "todo"]);
      expect(claimProgress(sent)[2].sub).toBe(
        "The partner decides, on its own conversion",
      );
    }
  });

  it("given a Tracking claim over two order lines, the newest rejected and the other paid > then the steps read the settlement's line, as Partner's answer does (L3)", () => {
    const tracked = claim({
      trackedConversions: [
        {
          conversionId: "990000062",
          status: "rejected",
          offerName: "Shopee",
          convertedAt: at(10, 12, 9, 12),
        },
        {
          conversionId: "990000061",
          status: "approved",
          offerName: "Shopee",
          convertedAt: at(10, 12, 9, 12),
        },
      ],
      partnerSettlement: settlement({
        payment: "paid",
        partnerPaid: true,
        withdrawable: true,
        conversionIds: ["990000061", "990000062"],
      }),
    });
    expect(claimStage(tracked)).toBe("tracking");
    expect(states(tracked)).toEqual(["done", "done", "done", "done", "done"]);
    expect(claimProgress(tracked)[2].sub).toBe("Approved");
    expect(partnerAnswer(tracked)?.status).toBe("Paid");
  });

  it("given a Tracking claim whose newest line is approved but the settlement says rejected > then the steps follow the settlement", () => {
    const tracked = claim({
      trackedConversions: [
        {
          conversionId: "990000071",
          status: "approved",
          offerName: "Shopee",
          convertedAt: at(10, 12, 9, 12),
        },
      ],
      partnerSettlement: settlement({
        payment: "rejected",
        conversionIds: ["990000071"],
      }),
    });
    expect(states(tracked)).toEqual(["done", "done", "failed", "todo", "todo"]);
    expect(claimProgress(tracked)[2].sub).toBe("Rejected");
    expect(partnerAnswer(tracked)?.cashback).toBeNull();
  });

  it("given a settlement that says paid without the known paid word > then steps 4 and 5 stay ahead, never done (L2)", () => {
    // Not sent by today's API (paid is always known), but the rule is
    // `partnerPaid`, not the payment word.
    const unknown = claim({
      status: "approved",
      resolvedAt: at(10, 12, 2, 5),
      partnerSettlement: settlement({
        payment: "paid",
        partnerPaid: false,
        withdrawable: true,
      }),
    });
    expect(states(unknown)).toEqual([
      "done",
      "done",
      "done",
      "current",
      "todo",
    ]);
    expect(claimProgress(unknown)[3].sub).toBe(
      "Only after this is the member paid",
    );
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
      cashback: null,
      reason: "Not match with advertiser report",
    });
  });

  it("given a paid claim > then the partner's conversion, Paid, when it changed and the withdrawable cashback", () => {
    expect(partnerAnswer(PAID)).toEqual({
      conversionIds: ["990000041"],
      status: "Paid",
      dateLabel: "Updated",
      date: at(10, 14, 3, 20),
      cashback: { text: "39.00 THB · withdrawable", tone: "accent" },
      reason: null,
    });
  });

  it("given an approved claim > then Approved, and cashback the wallet does not pay until the partner pays", () => {
    expect(partnerAnswer(APPROVED)).toMatchObject({
      conversionIds: ["990000021"],
      status: "Approved",
      dateLabel: "Updated",
      cashback: {
        text: "51.61 THB · not withdrawable until the partner pays",
      },
    });
    expect(partnerAnswer(APPROVED)?.cashback?.tone).toBeUndefined();
  });

  it("given an approved claim the wallet gate already passes > then it never says withdrawable until the partner pays (founder, 2 Nov)", () => {
    // A folded `approved` row can pass the withdraw gate with partnerPaid
    // false. Only a partner-paid claim says "withdrawable"; until then the
    // line says what is still missing, and makes no claim about the wallet.
    const folded = claim({
      ...APPROVED,
      partnerSettlement: settlement({
        paymentKnown: false,
        withdrawable: true,
        cashback: 51.61,
      }),
    });
    expect(claimStage(folded)).toBe("approved");
    expect(partnerAnswer(folded)?.cashback).toEqual({
      text: "51.61 THB · waiting for the partner to pay",
    });
  });

  it("given cashback the API could not price > then 'Not known yet', never a zero", () => {
    expect(
      partnerAnswer(
        claim({
          ...APPROVED,
          partnerSettlement: settlement({ cashback: null }),
        }),
      )?.cashback,
    ).toEqual({ text: "Not known yet", tone: "muted" });
  });

  it("given cashback the API sent uncut > then it is cut to 2 decimals, never rounded, as the wallet and the classic page show it (#3106)", () => {
    const answerWith = (
      cashback: number,
      over: Partial<MissingOrderPartnerSettlement> = {},
    ) =>
      partnerAnswer(
        claim({
          ...PAID,
          partnerSettlement: settlement({
            payment: "paid",
            partnerPaid: true,
            withdrawable: true,
            cashback,
            ...over,
          }),
        }),
      )?.cashback?.text;
    expect(answerWith(24.958)).toBe("24.95 THB · withdrawable");
    expect(answerWith(9.999)).toBe("9.99 THB · withdrawable");
    expect(answerWith(39.005)).toBe("39.00 THB · withdrawable");
    expect(answerWith(1234.567)).toBe("1,234.56 THB · withdrawable");
    expect(
      answerWith(24.958, {
        partnerPaid: false,
        payment: "approved",
        withdrawable: false,
      }),
    ).toBe("24.95 THB · not withdrawable until the partner pays");
  });

  it("given cashback that is not a finite number > then 'Not known yet', never a zero or a dash", () => {
    expect(
      partnerAnswer(
        claim({
          ...APPROVED,
          partnerSettlement: settlement({ cashback: Number.NaN }),
        }),
      )?.cashback,
    ).toEqual({ text: "Not known yet", tone: "muted" });
  });

  it("given the settlement's own currency > then it wins over the claim's; with none, the claim's", () => {
    const answerIn = (
      claimCurrency: string,
      settlementCurrency: string | null,
    ) =>
      partnerAnswer(
        claim({
          ...PAID,
          currency: claimCurrency,
          partnerSettlement: settlement({
            payment: "paid",
            partnerPaid: true,
            withdrawable: true,
            cashback: 1.5,
            currency: settlementCurrency,
          }),
        }),
      )?.cashback?.text;
    expect(answerIn("THB", "USD")).toBe("1.50 USD · withdrawable");
    expect(answerIn("VND", null)).toBe("1.50 VND · withdrawable");
  });

  it("given a rejected claim whose settlement is still approved and priced > then no cashback line", () => {
    // Our rejection wins: the member is owed nothing on a rejected claim.
    const answer = partnerAnswer(
      claim({
        status: "rejected",
        rejectionReason: "Duplicate of another claim",
        partnerSettlement: settlement({ payment: "approved", cashback: 39 }),
      }),
    );
    expect(answer?.cashback).toBeNull();
    expect(answer?.reason).toBe("Duplicate of another claim");
  });

  it("given a rejected settlement > then no cashback line, and the partner's reason", () => {
    const answer = partnerAnswer(
      claim({
        status: "rejected",
        rejectionReason: "Order cancelled",
        partnerSettlement: settlement({
          payment: "rejected",
          cashback: null,
          conversionIds: ["990000051"],
        }),
      }),
    );
    expect(answer).toMatchObject({
      status: "Rejected",
      cashback: null,
      reason: "Order cancelled",
    });
  });

  it("given a submitted claim whose conversion the partner reported pending > then the answer shows Pending", () => {
    expect(
      partnerAnswer(
        claim({
          status: "under_review",
          partnerSettlement: settlement({ payment: "pending" }),
        }),
      ),
    ).toMatchObject({ status: "Pending", conversionIds: ["990000041"] });
  });

  it("given a settlement with no conversion ID > then the linked record's IDs", () => {
    expect(
      partnerAnswer(
        claim({
          ...APPROVED,
          partnerSettlement: settlement({ conversionIds: [] }),
        }),
      )?.conversionIds,
    ).toEqual(["990000021"]);
  });

  it("given a paid claim the wallet holds back > then the partner paid, so 'not withdrawable yet', never 'until the partner pays' (L2)", () => {
    expect(
      partnerAnswer(
        claim({
          ...PAID,
          partnerSettlement: settlement({
            payment: "paid",
            partnerPaid: true,
            withdrawable: false,
          }),
        }),
      )?.cashback,
    ).toEqual({ text: "39.00 THB · not withdrawable yet" });
  });

  it("given a Submitted or Tracking claim whose partner conversion was rejected > then no cashback line, priced or not (L2)", () => {
    const rejectedConversion = settlement({
      payment: "rejected",
      cashback: 39,
    });
    expect(
      partnerAnswer(
        claim({
          status: "under_review",
          partnerSettlement: rejectedConversion,
        }),
      )?.cashback,
    ).toBeNull();
    expect(
      partnerAnswer(
        claim({
          trackedConversions: [
            {
              conversionId: "990000041",
              status: "rejected",
              offerName: "Shopee",
              convertedAt: at(10, 12, 9, 12),
            },
          ],
          partnerSettlement: rejectedConversion,
        }),
      )?.cashback,
    ).toBeNull();
  });

  it("given a settlement that says paid without the known paid word > then Approved, never Paid (L2)", () => {
    expect(
      partnerAnswer(
        claim({
          status: "approved",
          partnerSettlement: settlement({
            payment: "paid",
            partnerPaid: false,
          }),
        }),
      )?.status,
    ).toBe("Approved");
  });

  it("given a settlement with no update time > then the tracked conversion's time on a Tracking claim, the link time on a linked one (L2)", () => {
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
          partnerSettlement: settlement({
            conversionIds: ["990000004"],
            updatedAt: null,
          }),
        }),
      ),
    ).toMatchObject({ dateLabel: "Converted", date: at(10, 12, 9, 12) });
    expect(
      partnerAnswer(
        claim({
          ...APPROVED,
          partnerSettlement: settlement({ updatedAt: null }),
        }),
      ),
    ).toMatchObject({ dateLabel: "Linked", date: at(10, 13, 2, 10) });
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

describe("stageCounts: the frames", () => {
  const BY_STATUS = { pending: 7, under_review: 12, approved: 22, rejected: 9 };

  it("given the API's stage counts > then the frames read them, paid apart from approved", () => {
    expect(
      stageCounts({
        byStatus: BY_STATUS,
        byStage: {
          toSend: 7,
          submitted: 12,
          approved: 13,
          paid: 9,
          rejected: 9,
          noAnswer: 3,
        },
        stageCountCapped: false,
      }),
    ).toEqual({
      toSend: 7,
      submitted: 12,
      approved: 13,
      paid: 9,
      rejected: 9,
      noAnswer: 3,
      capped: false,
    });
  });

  it("given an older API with no stage counts > then approved and paid are not known, never guessed", () => {
    expect(stageCounts({ byStatus: BY_STATUS })).toEqual({
      toSend: 7,
      submitted: 12,
      approved: null,
      paid: null,
      rejected: 9,
      noAnswer: null,
      capped: false,
    });
  });

  it("given the paid split read only the newest approved claims > then capped", () => {
    expect(
      stageCounts({
        byStatus: {},
        byStage: {
          toSend: 0,
          submitted: 0,
          approved: 150,
          paid: 50,
          rejected: 0,
        },
        stageCountCapped: true,
      }),
    ).toMatchObject({ capped: true, noAnswer: null });
  });
});

describe("the Status filter", () => {
  it("given the choices > then every frame, then the classic page's no-answer view", () => {
    expect(STAGE_FILTER_OPTIONS.map((option) => option.label)).toEqual([
      "All",
      "To send",
      "Submitted",
      "Approved",
      "Paid",
      "Rejected",
      "No partner answer (30+ days)",
    ]);
    expect(STAGE_FILTER_OPTIONS.map((option) => option.value)).toEqual([
      "",
      "to_send",
      "submitted",
      "approved",
      "paid",
      "rejected",
      "no_answer",
    ]);
  });

  it("given a filed range > then the caption names it, the no-answer view too (L4)", () => {
    expect(stageFilterCaption("no_answer", "7 days")).toBe(
      "Claims submitted 30 or more days ago with no partner answer filed in the last 7 days, oldest submitted first. Sale amounts are what the member paid the shop, not cashback.",
    );
    expect(stageFilterCaption("paid", "30 days")).toBe(
      "Paid claims filed in the last 30 days, newest filed first. Sale amounts are what the member paid the shop, not cashback.",
    );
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
