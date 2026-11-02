import { describe, expect, it } from "vitest";

import {
  connectionWords,
  formatCap,
  formatRatePercent,
  lastSyncedLine,
  membersGetAfterFee,
  partnerNetworkRows,
  partnerSourceName,
  valuesDiffer,
} from "./commissionModel";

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
    expect(membersGetAfterFee(10, 30)).toBe("Members get 7% after the fee");
    expect(valuesDiffer("5%", "6%")).toBe(true);
    expect(lastSyncedLine(null)).toBe("Never");
  });
});
