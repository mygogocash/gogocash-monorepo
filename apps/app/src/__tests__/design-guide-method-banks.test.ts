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

  it("list > has the 17 confirmed banks and SME D Bank, in this order (#3415, D23)", () => {
    expect(THAI_BANKS.map((bank) => bank.id)).toEqual([
      "kbank",
      "scb",
      "bbl",
      "ktb",
      "bay",
      "ttb",
      "gsb",
      "baac",
      "ghb",
      "smebank",
      "uob",
      "cimb",
      "kkp",
      "lhb",
      "tisco",
      "icbc",
      "ibank",
      "tcrb",
    ]);
  });

  it("SME D Bank > found by its English, Thai or short name, and saved as its English name (#3415)", () => {
    expect(searchBanks("sme").map((bank) => bank.id)).toEqual(["smebank"]);
    expect(searchBanks("SME D").map((bank) => bank.id)).toEqual(["smebank"]);
    expect(searchBanks("ธพว").map((bank) => bank.id)).toEqual(["smebank"]);
    expect(searchBanks("เอสเอ็ม").map((bank) => bank.id)).toEqual(["smebank"]);
    const bank = findBankBySavedName("SME D Bank");
    expect(bank).toMatchObject({ id: "smebank", short: "SME", en: "SME D Bank" });
    expect(bank?.th).toBe(
      "เอสเอ็มอีดีแบงก์ (ธพว.)",
    );
    expect(findBankBySavedName(bank?.th ?? "")?.id).toBe("smebank");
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

describe("payout method · SME D Bank search aliases (#3415)", () => {
  it("search > given 'SME Bank', the name members use > finds SME D Bank", () => {
    expect(searchBanks("SME Bank").map((bank) => bank.id)).toEqual(["smebank"]);
  });

  it("search > given 'SME Development Bank' in lower case > finds SME D Bank", () => {
    expect(searchBanks("sme development bank").map((bank) => bank.id)).toEqual([
      "smebank",
    ]);
  });

  it("search > given padding and upper case around 'SME BANK' > finds SME D Bank", () => {
    expect(searchBanks("  SME BANK ").map((bank) => bank.id)).toEqual([
      "smebank",
    ]);
  });

  it("saved name > given an alias typed before the list > is not recognised, SME D Bank's own name still is", () => {
    expect(findBankBySavedName("SME Bank")).toBeNull();
    expect(findBankBySavedName("SME D Bank")?.id).toBe("smebank");
  });

  it("search > given the short name or a blank query > unchanged: SME finds SME D Bank, blank lists all 18", () => {
    expect(searchBanks("SME").map((bank) => bank.id)).toEqual(["smebank"]);
    expect(searchBanks("")).toHaveLength(18);
  });
});
