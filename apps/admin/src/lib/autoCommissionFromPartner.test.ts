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
});
