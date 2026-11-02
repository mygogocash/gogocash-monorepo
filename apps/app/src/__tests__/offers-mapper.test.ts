import { describe, expect, it } from "vitest";
import { isMyOfferList, type MyOfferRecord } from "../api/offersTypes";
import { mapMyOffersToRows, resolveMyOfferRows, type MyOfferRow } from "../api/offersMapper";

// POST /offer/my-offers returns bare lean Deeplink docs joined with offer_name.
const liveDeeplink = {
  _id: "684a40ffddc06da72b9852bb",
  createdAt: "2026-03-28T07:00:00.000Z",
  deeplink: "https://invol.co/aff_m?offer_id=1024&url=...",
  merchant_id: 2048,
  offer_id: 1024,
  offer_name: "Agoda Summer Cashback",
  user_id: "owner-id",
};

const demoRows: readonly MyOfferRow[] = [
  {
    createdAt: "28 Mar 2026",
    deeplink: "https://gogoca.sh/offer/agoda-summer",
    id: "row-1",
    offer_id: "OFFER-1024",
    offer_name: "Agoda Summer Cashback",
    shareRestricted: false,
  },
  {
    createdAt: "22 Mar 2026",
    deeplink: "https://gogoca.sh/offer/shopee-daily",
    id: "row-2",
    offer_id: "OFFER-1008",
    offer_name: "Shopee Daily Deal",
    shareRestricted: false,
  },
];

describe("isMyOfferList", () => {
  it("given a bare array (or empty) > then narrows", () => {
    expect(isMyOfferList([liveDeeplink])).toBe(true);
    expect(isMyOfferList([])).toBe(true);
  });

  it("given an envelope or null > then rejects", () => {
    expect(isMyOfferList({ data: [] })).toBe(false);
    expect(isMyOfferList(null)).toBe(false);
  });
});

describe("mapMyOffersToRows", () => {
  it("given lean deeplink docs > then maps to the screen row shape", () => {
    expect(mapMyOffersToRows([liveDeeplink])).toEqual([
      {
        createdAt: "28 Mar 2026",
        deeplink: "https://invol.co/aff_m?offer_id=1024&url=...",
        id: "684a40ffddc06da72b9852bb",
        offer_id: "1024",
        offer_name: "Agoda Summer Cashback",
        shareRestricted: false,
      },
    ]);
  });

  it("given missing optional fields > then renders safe blanks rather than dropping the row", () => {
    const rows = mapMyOffersToRows([{ _id: "x1", deeplink: "https://gogoca.sh/d" }]);

    expect(rows[0]).toEqual({
      createdAt: "",
      deeplink: "https://gogoca.sh/d",
      id: "x1",
      offer_id: "",
      offer_name: "",
      shareRestricted: false,
    });
  });

  // #4938 (D12): the API marks Shopee TH rows; the screen hides Copy on them.
  it("given share_restricted true > then the row is marked share-restricted", () => {
    expect(mapMyOffersToRows([{ ...liveDeeplink, share_restricted: true }])[0]?.shareRestricted).toBe(true);
  });

  it("given share_restricted missing or not exactly true (an older API) > then the row is not marked", () => {
    for (const share_restricted of [undefined, false, "true", 1]) {
      const record = { ...liveDeeplink, share_restricted } as unknown as MyOfferRecord;
      expect(mapMyOffersToRows([record])[0]?.shareRestricted).toBe(false);
    }
  });
});

// #3673 — live must never fall back to hard-coded Agoda/Shopee demo rows when the
// backend payload is not a bare my-offers list (envelope, null, malformed).
describe("resolveMyOfferRows", () => {
  it("fixtures mode > then returns the demo rows even when data is missing", () => {
    expect(
      resolveMyOfferRows({ data: null, fixtureRows: demoRows, source: "fixtures" }),
    ).toEqual(demoRows);
  });

  it("backend list > then maps live deeplinks", () => {
    const rows = resolveMyOfferRows({
      data: [liveDeeplink],
      fixtureRows: demoRows,
      source: "backend",
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.offer_name).toBe("Agoda Summer Cashback");
    expect(rows[0]?.offer_id).toBe("1024");
  });

  it("backend envelope or null > then returns empty — never Agoda/Shopee demos", () => {
    for (const data of [{ data: [] }, { message: "ok" }, null, undefined] as const) {
      const rows = resolveMyOfferRows({ data, fixtureRows: demoRows, source: "backend" });
      expect(rows).toEqual([]);
      expect(rows.map((row) => row.offer_name).join("|")).not.toMatch(/Agoda|Shopee/);
    }
  });

  it("disabled source > then never substitutes demo rows", () => {
    expect(
      resolveMyOfferRows({ data: { data: [] }, fixtureRows: demoRows, source: "disabled" }),
    ).toEqual([]);
  });
});
