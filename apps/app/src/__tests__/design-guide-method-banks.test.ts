import { describe, expect, it } from "vitest";

import {
  THAI_BANKS,
  findBankBySavedName,
  searchBanks,
} from "@mobile/screens/guide/method/thaiBanks";

/*
 * The bank list behind the payout page's "ชื่อธนาคาร" (owner picked B,
 * 2026-10-09): members pick their bank instead of typing its name, and the
 * pick is saved as the bank's English name so every record reads the same.
 */

describe("payout method · Thai bank list", () => {
  it("list > has the banks members use, each once, with a Thai and an English name", () => {
    const ids = THAI_BANKS.map((bank) => bank.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining(["kbank", "scb", "bbl", "ktb", "bay", "ttb", "gsb"]),
    );
    for (const bank of THAI_BANKS) {
      expect(bank.th.length).toBeGreaterThan(0);
      expect(bank.en.length).toBeGreaterThan(0);
      expect(bank.short.length).toBeGreaterThan(0);
      // Fits the 32 round mark.
      expect(bank.short.length).toBeLessThanOrEqual(3);
    }
  });

  it("search > given Thai, English or the short name, any case > finds the bank", () => {
    expect(searchBanks("กสิกร").map((bank) => bank.id)).toEqual(["kbank"]);
    expect(searchBanks("siam").map((bank) => bank.id)).toEqual(["scb"]);
    expect(searchBanks("KTB").map((bank) => bank.id)).toEqual(["ktb"]);
    expect(searchBanks("  ").length).toBe(THAI_BANKS.length);
  });

  it("search > given nothing that matches > an empty list", () => {
    expect(searchBanks("zzz")).toEqual([]);
  });

  it("saved name > given a picked bank's English name, or its Thai one > finds it again", () => {
    expect(findBankBySavedName("Kasikorn Bank")?.id).toBe("kbank");
    expect(findBankBySavedName(" kasikorn bank ")?.id).toBe("kbank");
    expect(findBankBySavedName("กสิกรไทย")?.id).toBe("kbank");
  });

  it("saved name > given a name a member typed themselves before > none (shown as typed)", () => {
    expect(findBankBySavedName("my bank")).toBeNull();
    expect(findBankBySavedName("")).toBeNull();
  });
});
