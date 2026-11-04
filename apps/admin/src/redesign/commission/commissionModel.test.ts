import { describe, expect, it } from "vitest";

import {
  connectionWords,
  formatCap,
  formatPartnerRatePercent,
  formatRatePercent,
  lastSyncedLine,
  membersGetAfterFee,
  partnerNetworkRows,
  partnerSourceName,
  valuesDiffer,
} from "./commissionModel";

/** Fee Structure answered 30% (#5538: the fee as `useSystemFeePercent()` gives it). */
const CONFIGURED_30 = { feePercent: 30, isFallback: false, isPending: false };

describe("commissionModel", () => {
  it("names coverage sources with the network display words", () => {
    expect(partnerSourceName("involve")).toBe("Involve Asia");
    expect(partnerSourceName("optimise")).toBe("Optimise");
    expect(partnerSourceName("manual")).toBe("Manual");
  });

  it("draws connection with a Connected or Keys missing label", () => {
    expect(connectionWords(true)).toEqual({
      label: "Connected",
      tone: "positive",
    });
    expect(connectionWords(false)).toEqual({
      label: "Keys missing",
      tone: "warning",
    });
  });

  it("keeps awaiting-review off the partner rows", () => {
    const rows = partnerNetworkRows([
      {
        source: "involve",
        enabled: true,
        total: 10,
        approved: 7,
        pending_review: 3,
        rejected: 0,
        last_synced_at: "2026-10-27T10:05:00.000Z",
      },
    ]);
    expect(rows).toEqual([
      expect.objectContaining({
        name: "Involve Asia",
        programsSent: 10,
        liveInGoGoCash: 7,
      }),
    ]);
    expect(rows[0]).not.toHaveProperty("pending_review");
    expect(Object.keys(rows[0]!)).not.toContainEqual("awaiting");
  });

  it("formats rates, caps and the after-fee member line", () => {
    expect(formatRatePercent(5.6)).toBe("5.6%");
    expect(formatRatePercent(null)).toBe("—");
    expect(formatCap(1290, "THB")).toBe("1,290.00 THB");
    expect(membersGetAfterFee(10, CONFIGURED_30)).toBe(
      "Members get 7% after the fee",
    );
    expect(valuesDiffer("5%", "6%")).toBe(true);
    expect(lastSyncedLine(null)).toBe("Never");
  });

  // #5491: Get best rate answers the partner's rate exactly as the member-rate
  // limit reads it. The page shows that number, and members get it with the
  // fee taken off once: 1.4286 x 0.7 = 1.00002 is 1%, the limit. Shown cut to
  // 1.42%, the partner rate would not add up to what members get.
  it("shows the partner rate exactly as Get best rate answers it, and members get the fee taken off it once", () => {
    expect(formatPartnerRatePercent(1.4286)).toBe("1.4286%");
    expect(formatPartnerRatePercent(5.05)).toBe("5.05%");
    expect(formatPartnerRatePercent(7)).toBe("7%");
    // More than 4 decimals stays whole too (#5491 review): rounded to 2%, it
    // would sit beside "Members get 1.39%", which no 2% gives.
    expect(formatPartnerRatePercent(1.99995)).toBe("1.99995%");
    expect(membersGetAfterFee(1.99995, CONFIGURED_30)).toBe(
      "Members get 1.39% after the fee",
    );
    expect(formatPartnerRatePercent(null)).toBe("—");
    expect(formatPartnerRatePercent(Number.NaN)).toBe("—");
    expect(membersGetAfterFee(1.4286, CONFIGURED_30)).toBe(
      "Members get 1% after the fee",
    );
    expect(membersGetAfterFee(4.2857, CONFIGURED_30)).toBe(
      "Members get 2.99% after the fee",
    );
  });

  // #5491 review: Get best rate answers 0 when no partner rate is a plain
  // percent (#5125), for rows such as "Up to 12%" too. That is not "the
  // partner pays 0%": the page shows no partner rate and asks for a check by
  // hand, never "Members get 0%".
  it("a 0 answer shows no partner rate and asks for a check by hand, never 0%", () => {
    expect(formatPartnerRatePercent(0)).toBe("—");
    expect(membersGetAfterFee(0, CONFIGURED_30)).toBe(
      "No partner rate is a plain percent. Check the partner terms by hand.",
    );
  });
});

describe("membersGetAfterFee and Fee Structure's state (#5538)", () => {
  it("given Fee Structure has not answered > then it shows no rate worked through the fallback", () => {
    expect(
      membersGetAfterFee(10, {
        feePercent: 30,
        isFallback: true,
        isPending: true,
      }),
    ).toBe(
      "Loading the fee structure. What members get shows once it answers.",
    );
  });

  it("given Fee Structure failed > then it names the 30% fallback it used", () => {
    expect(
      membersGetAfterFee(10, {
        feePercent: 30,
        isFallback: true,
        isPending: false,
      }),
    ).toBe(
      "Members get 7% after the fee. Fee structure has not loaded, so 30% is used.",
    );
  });

  it("given a configured 5% fee > then it takes 5% off", () => {
    expect(
      membersGetAfterFee(10, {
        feePercent: 5,
        isFallback: false,
        isPending: false,
      }),
    ).toBe("Members get 9.5% after the fee");
  });
});
