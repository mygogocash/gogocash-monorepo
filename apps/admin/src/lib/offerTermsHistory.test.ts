import { describe, expect, it } from "vitest";

import type { OfferTerms, OfferTermsHistoryEntry } from "@/types/api";

import {
  offerTermsChangeLines,
  offerTermsHistoryQueryKey,
  offerTermsSavedBy,
} from "./offerTermsHistory";

function entry(
  before: OfferTerms,
  after: OfferTerms,
  actor: OfferTermsHistoryEntry["actor"] = {
    id: "admin-7",
    label: "ploy.k",
    role: "superadmin",
  },
): OfferTermsHistoryEntry {
  return {
    id: "v1",
    effective_from: "2026-10-28T03:15:00.000Z",
    actor,
    before,
    after,
  };
}

describe("offerTermsChangeLines (#3106)", () => {
  it("given a Max cap switched on > then it reads Off → the amount with 2 decimals in the cap's currency", () => {
    expect(
      offerTermsChangeLines(
        entry(
          { max_cap: null, member_rate: 7 },
          { max_cap: 10, member_rate: 7 },
        ),
        "THB",
      ),
    ).toEqual(["Max cap: Off → 10.00 THB"]);
  });

  it("given a Max cap set to 0 > then 0 reads Off, as it pays (#2837)", () => {
    expect(
      offerTermsChangeLines(
        entry({ max_cap: 15, member_rate: 7 }, { max_cap: 0, member_rate: 7 }),
        "THB",
      ),
    ).toEqual(["Max cap: 15.00 THB → Off"]);
  });

  it("given amounts and rates past 2 decimals > then they are cut, never rounded", () => {
    expect(
      offerTermsChangeLines(
        entry(
          { max_cap: 10.129, member_rate: 7.555 },
          { max_cap: 1234.567, member_rate: 5.999 },
        ),
        "USD",
      ),
    ).toEqual([
      "Max cap: 10.12 USD → 1,234.56 USD",
      "Member rate: 7.55% → 5.99%",
    ]);
  });

  it("given a member rate set for the first time > then the old one reads Not set", () => {
    expect(
      offerTermsChangeLines(
        entry(
          { max_cap: null, member_rate: null },
          { max_cap: null, member_rate: 7 },
        ),
        "THB",
      ),
    ).toEqual(["Member rate: Not set → 7%"]);
  });

  it("given only the member rate moved > then only its line shows", () => {
    expect(
      offerTermsChangeLines(
        entry({ max_cap: 10, member_rate: 7 }, { max_cap: 10, member_rate: 5 }),
        "THB",
      ),
    ).toEqual(["Member rate: 7% → 5%"]);
  });
});

describe("offerTermsSavedBy (#3106)", () => {
  const terms: OfferTerms = { max_cap: null, member_rate: 7 };

  it("names the admin who saved it", () => {
    expect(offerTermsSavedBy(entry(terms, terms))).toBe("By ploy.k");
  });

  it("falls back to the admin id when no label was recorded", () => {
    expect(
      offerTermsSavedBy(
        entry(terms, terms, { id: "admin-7", label: null, role: null }),
      ),
    ).toBe("By admin-7");
  });

  it("says so when no admin was recorded", () => {
    expect(
      offerTermsSavedBy(
        entry(terms, terms, { id: null, label: null, role: null }),
      ),
    ).toBe("Who saved it was not recorded");
  });
});

describe("offerTermsHistoryQueryKey (#3106)", () => {
  it("changes when the stored Max cap or member rate changes, so a save reads the history again", () => {
    expect(offerTermsHistoryQueryKey("o1", 10, 7)).not.toEqual(
      offerTermsHistoryQueryKey("o1", 20, 7),
    );
    expect(offerTermsHistoryQueryKey("o1", 10, 7)).not.toEqual(
      offerTermsHistoryQueryKey("o1", 10, 6),
    );
    expect(offerTermsHistoryQueryKey("o1", undefined, undefined)).toEqual(
      offerTermsHistoryQueryKey("o1", null, null),
    );
  });
});
