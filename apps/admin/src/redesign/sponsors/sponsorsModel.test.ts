import { describe, expect, it } from "vitest";

import {
  campaignStatusWord,
  formatSatangMoney,
  isCpaInvoiceLocked,
  parseSponsorsTab,
  questDisplayName,
  thbToSatang,
} from "./sponsorsModel";

describe("sponsors model", () => {
  it("cuts satang to THB with two decimals, never rounded", () => {
    expect(formatSatangMoney(129_099)).toBe("1,290.99 THB");
    expect(formatSatangMoney(129_000.9)).toBe("1,290.00 THB");
    expect(formatSatangMoney(50_050)).toBe("500.50 THB");
  });

  it("parses THB text to satang by cutting", () => {
    expect(thbToSatang("1,290.99")).toBe(129_099);
    expect(thbToSatang("1.239")).toBe(123);
  });

  it("maps campaign statuses to board words", () => {
    expect(campaignStatusWord("draft")).toBe("Waiting for approval");
    expect(campaignStatusWord("pending_payment")).toBe("Waiting for payment");
    expect(campaignStatusWord("paid")).toBe("Live");
    expect(campaignStatusWord("live")).toBe("Live");
  });

  it("shows the quest name, never the id", () => {
    const names = new Map([["quest_oct", "GGQ October 2026"]]);
    expect(questDisplayName("quest_oct", names)).toBe("GGQ October 2026");
    expect(questDisplayName("missing", names)).toBe("—");
  });

  it("locks CPA issued and paid invoices until #2466", () => {
    expect(
      isCpaInvoiceLocked({
        _id: "1",
        campaign_id: "c",
        kind: "cpa",
        status: "issued",
        amount_satang: 100,
      }),
    ).toBe(true);
    expect(
      isCpaInvoiceLocked({
        _id: "2",
        campaign_id: "c",
        kind: "slot",
        status: "issued",
        amount_satang: 100,
      }),
    ).toBe(false);
  });

  it("defaults the tab to campaigns", () => {
    expect(parseSponsorsTab(null)).toBe("campaigns");
    expect(parseSponsorsTab("missions")).toBe("missions");
  });
});
