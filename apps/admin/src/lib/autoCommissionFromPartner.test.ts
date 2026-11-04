import { describe, expect, it } from "vitest";
import {
  bestPartnerRawFromCommissions,
  commissionFieldsFromPartnerRaw,
} from "./autoCommissionFromPartner";

describe("commissionFieldsFromPartnerRaw", () => {
  it("given positive raw percent > then returns raw string and net after 30% fee", () => {
    expect(commissionFieldsFromPartnerRaw(10)).toEqual({
      commissionRaw: "10",
      commission_store: 7,
    });
  });

  // #5491: the member rate is partner x (1 - fee), cut once, the member-rate
  // limit's own formula (`memberCeiling`). Cutting the partner rate first and
  // then the member rate cut twice and could land 0.01 under the limit.
  it("#5491 > keeps the partner's exact rate and takes the fee off it once, cut, never rounded", () => {
    // 2.958 x 0.7 = 2.0706, cut once to 2.07. Cut first, 2.95 x 0.7 = 2.065
    // gave 2.06.
    expect(commissionFieldsFromPartnerRaw(2.958)).toEqual({
      commissionRaw: "2.958",
      commission_store: 2.07,
    });
    // The #5482 review's case: 1.4286 x 0.7 = 1.00002 is 1.00, never 0.99.
    expect(commissionFieldsFromPartnerRaw(1.4286, 30)).toEqual({
      commissionRaw: "1.4286",
      commission_store: 1,
    });
  });

  it("given zero or invalid raw > then returns null", () => {
    expect(commissionFieldsFromPartnerRaw(0)).toBeNull();
    expect(commissionFieldsFromPartnerRaw(NaN)).toBeNull();
  });

  it("given an explicit fee percent > then nets with that fee instead of 30", () => {
    expect(commissionFieldsFromPartnerRaw(10, 20)).toEqual({
      commissionRaw: "10",
      commission_store: 8,
    });
    expect(commissionFieldsFromPartnerRaw(10, 0)).toEqual({
      commissionRaw: "10",
      commission_store: 10,
    });
  });
});

describe("bestPartnerRawFromCommissions", () => {
  it("given Involve commission rows > then returns highest percent", () => {
    expect(
      bestPartnerRawFromCommissions([
        { Commission: "2.80%" },
        { Commission: "6.50%" },
      ]),
    ).toBe(6.5);
  });

  // #5491: the rows on file are read as the API's member-rate limit reads
  // them (`parsePartnerRate`): a value is read whole, a range as its top.
  it("#5491 > reads partner rows as the member-rate limit does, exactly", () => {
    expect(
      bestPartnerRawFromCommissions([
        { Commission: "4.2857%" },
        { "New users": "Up to 12%" },
      ]),
    ).toBe(4.2857);
    expect(
      bestPartnerRawFromCommissions([{ Commission: "0.49% - 1.479%" }]),
    ).toBe(1.479);
    expect(bestPartnerRawFromCommissions([{ Commission: "7.25" }])).toBe(7.25);
    expect(
      bestPartnerRawFromCommissions([
        { Commission: "3%" },
        "12% for new users",
        { Single: "THB 50" },
      ]),
    ).toBe(3);
  });

  it("#5491 > answers 0 when no partner rate the limit can read is on file", () => {
    expect(bestPartnerRawFromCommissions([])).toBe(0);
    expect(bestPartnerRawFromCommissions([{ Commission: "Up to 12%" }])).toBe(
      0,
    );
    expect(
      bestPartnerRawFromCommissions(["Flat 10 THB", { Single: "USD 9.10" }]),
    ).toBe(0);
  });

  // #5491 review (H1): AccessTrade writes a percent with its sign and a fixed
  // reward as a plain number; rows synced before the API wrote that number as
  // an amount hold it bare (`{ CPC: "100" }`, a THB amount per click). On an
  // AccessTrade row a value without % is not a percent, as the API reads it,
  // so Auto on the rows on file suggests 3.50 at a 30% fee, never 70.
  it("#5491 review > on an AccessTrade row a value without % is not a percent: [5%, CPC 100] reads 5", () => {
    const rows = [{ CPA_SALES: "5%" }, { CPC: "100" }];

    expect(bestPartnerRawFromCommissions(rows, "accesstrade")).toBe(5);
    expect(
      commissionFieldsFromPartnerRaw(
        bestPartnerRawFromCommissions(rows, "accesstrade"),
        30,
      ),
    ).toEqual({ commissionRaw: "5", commission_store: 3.5 });
    expect(bestPartnerRawFromCommissions([{ CPC: 100 }], "accesstrade")).toBe(
      0,
    );
    expect(bestPartnerRawFromCommissions([{ CPC: "100" }], "accesstrade")).toBe(
      0,
    );
  });

  // #5491 review round 2 (M1): Impact writes a percent with its sign too, and
  // its bulk import stored a flat amount with no currency bare before #5176
  // (`{ Commission: "5" }`). On an Impact row a value without % is no percent,
  // as the API reads it, so Auto on the rows on file suggests no member rate
  // from that amount, never 3.50 at a 30% fee.
  it("#5491 review round 2 > on an Impact row a value without % is not a percent: a bare flat amount reads 0", () => {
    expect(bestPartnerRawFromCommissions([{ Commission: "5" }], "impact")).toBe(
      0,
    );
    expect(bestPartnerRawFromCommissions([{ Commission: 5 }], "impact")).toBe(
      0,
    );
    expect(
      commissionFieldsFromPartnerRaw(
        bestPartnerRawFromCommissions([{ Commission: "5" }], "impact"),
        30,
      ),
    ).toBeNull();
    expect(
      bestPartnerRawFromCommissions(
        [{ Commission: "35% - 45%" }, { Commission: "USD 50.00" }],
        "impact",
      ),
    ).toBe(45);
  });

  it("#5491 review > other networks still read a bare number as a percent", () => {
    expect(
      bestPartnerRawFromCommissions(
        [{ payout: "CPS 5%" }, { commission: "5" }],
        "optimise",
      ),
    ).toBe(5);
    expect(
      bestPartnerRawFromCommissions([{ Commission: "7.25" }], "involve"),
    ).toBe(7.25);
    expect(bestPartnerRawFromCommissions([5.5, "2%"], null)).toBe(5.5);
  });
});
