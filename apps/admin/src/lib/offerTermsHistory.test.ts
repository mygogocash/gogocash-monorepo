import { describe, expect, it } from "vitest";

import type { OfferTerms, OfferTermsHistoryEntry } from "@/types/api";

import {
  offerTermsChangeLines,
  offerTermsHistoryQueryKey,
  offerTermsSavedBy,
  offerTermsShowsUnrecordedCurrency,
  offerTermsVersionsShown,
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

/** The version as the server sends it: each side with its caps' currency. */
function inCurrency(
  version: OfferTermsHistoryEntry,
  capCurrency: "THB" | "USD",
): OfferTermsHistoryEntry {
  return {
    ...version,
    before: {
      ...version.before,
      cap_currency: version.before.cap_currency ?? capCurrency,
    },
    after: {
      ...version.after,
      cap_currency: version.after.cap_currency ?? capCurrency,
    },
  };
}

describe("offerTermsChangeLines (#3106)", () => {
  it("given a version that recorded each side's caps currency > then each side reads in its own (#5438)", () => {
    expect(
      offerTermsChangeLines(
        inCurrency(
          {
            id: "v-5438",
            effective_from: "2026-11-06T03:00:00.000Z",
            actor: { id: null, label: null, role: null },
            before: { max_cap: 500, member_rate: 3, cap_currency: "THB" },
            after: { max_cap: 15, member_rate: 3, cap_currency: "USD" },
          },
          "USD",
        ),
      ),
    ).toEqual(["Max cap: 500.00 THB → 15.00 USD"]);
  });

  it("given a Max cap switched on > then it reads Off → the amount with 2 decimals in the cap's currency", () => {
    expect(
      offerTermsChangeLines(
        inCurrency(
          entry(
            { max_cap: null, member_rate: 7 },
            { max_cap: 10, member_rate: 7 },
          ),
          "THB",
        ),
      ),
    ).toEqual(["Max cap: Off → 10.00 THB"]);
  });

  it("given a Max cap set to 0 > then 0 reads Off, as it pays (#2837)", () => {
    expect(
      offerTermsChangeLines(
        inCurrency(
          entry(
            { max_cap: 15, member_rate: 7 },
            { max_cap: 0, member_rate: 7 },
          ),
          "THB",
        ),
      ),
    ).toEqual(["Max cap: 15.00 THB → Off"]);
  });

  it("given amounts and rates past 2 decimals > then they are cut, never rounded", () => {
    expect(
      offerTermsChangeLines(
        inCurrency(
          entry(
            { max_cap: 10.129, member_rate: 7.555 },
            { max_cap: 1234.567, member_rate: 5.999 },
          ),
          "USD",
        ),
      ),
    ).toEqual([
      "Max cap: 10.12 USD → 1,234.56 USD",
      "Member rate: 7.55% → 5.99%",
    ]);
  });

  it("given a member rate set for the first time > then the old one reads Not set", () => {
    expect(
      offerTermsChangeLines(
        inCurrency(
          entry(
            { max_cap: null, member_rate: null },
            { max_cap: null, member_rate: 7 },
          ),
          "THB",
        ),
      ),
    ).toEqual(["Member rate: Not set → 7%"]);
  });

  it("given only the member rate moved > then only its line shows", () => {
    expect(
      offerTermsChangeLines(
        inCurrency(
          entry(
            { max_cap: 10, member_rate: 7 },
            { max_cap: 10, member_rate: 5 },
          ),
          "THB",
        ),
      ),
    ).toEqual(["Member rate: 7% → 5%"]);
  });

  it("given a save that stored 0 over a Max cap never set > then no line shows, because both read Off", () => {
    expect(
      offerTermsChangeLines(
        inCurrency(
          entry(
            { max_cap: null, member_rate: 7 },
            { max_cap: 0, member_rate: 7 },
          ),
          "THB",
        ),
      ),
    ).toEqual([]);
  });

  it("given a save that stored 0 over a member rate never set > then no line shows, because both read Not set", () => {
    expect(
      offerTermsChangeLines(
        inCurrency(
          entry(
            { max_cap: 10, member_rate: null },
            { max_cap: 10, member_rate: 0 },
          ),
          "THB",
        ),
      ),
    ).toEqual([]);
  });

  it("given a member rate set to 0 > then 0 reads Not set, as members are shown no rate (#3129)", () => {
    expect(
      offerTermsChangeLines(
        inCurrency(
          entry(
            { max_cap: null, member_rate: 5 },
            { max_cap: null, member_rate: 0 },
          ),
          "THB",
        ),
      ),
    ).toEqual(["Member rate: 5% → Not set"]);
  });

  it("given values that differ only past 2 decimals > then no line shows, because both read the same", () => {
    expect(
      offerTermsChangeLines(
        inCurrency(
          entry(
            { max_cap: 10, member_rate: 5 },
            { max_cap: 10.004, member_rate: 5.009 },
          ),
          "THB",
        ),
      ),
    ).toEqual([]);
  });
  describe("a side with no recorded caps currency (#5438 slice 3, review round 3, M1)", () => {
    it("given neither side recorded one > then both amounts print with no code, never a guessed one", () => {
      expect(
        offerTermsChangeLines(
          entry(
            { max_cap: 300, member_rate: 3, cap_currency: null },
            { max_cap: 1234.567, member_rate: 3 },
          ),
        ),
      ).toEqual(["Max cap: 300.00 → 1,234.56"]);
    });

    it("given only the newer side recorded one > then only that side carries a code", () => {
      expect(
        offerTermsChangeLines(
          entry(
            { max_cap: 300, member_rate: 3, cap_currency: null },
            { max_cap: 15, member_rate: 3, cap_currency: "USD" },
          ),
        ),
      ).toEqual(["Max cap: 300.00 → 15.00 USD"]);
    });

    it("given a side with no cap > then it reads Off, with or without a recorded currency", () => {
      expect(
        offerTermsChangeLines(
          entry(
            { max_cap: 0, member_rate: 3, cap_currency: null },
            { max_cap: 15, member_rate: 3, cap_currency: null },
          ),
        ),
      ).toEqual(["Max cap: Off → 15.00"]);
    });

    it("reviewer probe Q5: after an accept, the October THB caps read in THB once the server filled them, and with no code when it could not", () => {
      const actor = { id: null, label: null, role: null };
      const accept: OfferTermsHistoryEntry = {
        id: "v2",
        effective_from: "2026-12-01T03:00:00.000Z",
        actor,
        before: { max_cap: 500, member_rate: 3, cap_currency: "THB" },
        after: { max_cap: 15, member_rate: 3, cap_currency: "USD" },
      };
      const october: OfferTermsHistoryEntry = {
        id: "v1",
        effective_from: "2026-10-01T03:00:00.000Z",
        actor,
        before: { max_cap: 300, member_rate: 3, cap_currency: "THB" },
        after: { max_cap: 500, member_rate: 3, cap_currency: "THB" },
      };
      expect(
        offerTermsVersionsShown([accept, october]).map(({ lines }) => lines),
      ).toEqual([
        ["Max cap: 500.00 THB → 15.00 USD"],
        ["Max cap: 300.00 THB → 500.00 THB"],
      ]);
      const unfilled = {
        ...october,
        before: { ...october.before, cap_currency: null },
        after: { ...october.after, cap_currency: null },
      };
      expect(offerTermsVersionsShown([unfilled])[0].lines).toEqual([
        "Max cap: 300.00 → 500.00",
      ]);
    });
  });
});

describe("offerTermsVersionsShown (#3106)", () => {
  it("given versions where one changed nothing that reads differently > then that one is left out and the rest keep their order and lines", () => {
    const raised = inCurrency(
      {
        ...entry(
          { max_cap: null, member_rate: 7 },
          { max_cap: 10, member_rate: 7 },
        ),
        id: "v3",
      },
      "THB",
    );
    const noop = inCurrency(
      {
        ...entry(
          { max_cap: null, member_rate: null },
          { max_cap: 0, member_rate: 0 },
        ),
        id: "v2",
      },
      "THB",
    );
    const lowered = inCurrency(
      {
        ...entry(
          { max_cap: 15, member_rate: 7 },
          { max_cap: 15, member_rate: 5 },
        ),
        id: "v1",
      },
      "THB",
    );
    expect(offerTermsVersionsShown([raised, noop, lowered])).toEqual([
      { version: raised, lines: ["Max cap: Off → 10.00 THB"] },
      { version: lowered, lines: ["Member rate: 7% → 5%"] },
    ]);
  });
});

describe("offerTermsShowsUnrecordedCurrency (#5438, review round 4, Low 1)", () => {
  const shownOf = (before: OfferTerms, after: OfferTerms) =>
    offerTermsVersionsShown([entry(before, after)]);

  it("given a listed Max cap amount with no recorded currency > then it is true", () => {
    expect(
      offerTermsShowsUnrecordedCurrency(
        shownOf(
          { max_cap: 300, member_rate: 3, cap_currency: null },
          { max_cap: 15, member_rate: 3, cap_currency: "USD" },
        ),
      ),
    ).toBe(true);
  });

  it.each([
    [
      "every amount carries its currency",
      { max_cap: 300, member_rate: 3, cap_currency: "THB" as const },
      { max_cap: 500, member_rate: 3, cap_currency: "THB" as const },
    ],
    [
      "the side with no currency is Off",
      { max_cap: 0, member_rate: 3, cap_currency: null },
      { max_cap: 15, member_rate: 3, cap_currency: "USD" as const },
    ],
    [
      "only the member rate line is listed",
      { max_cap: 300, member_rate: 3, cap_currency: null },
      { max_cap: 300, member_rate: 5, cap_currency: null },
    ],
  ])("given %s > then it is false", (_label, before, after) => {
    expect(offerTermsShowsUnrecordedCurrency(shownOf(before, after))).toBe(
      false,
    );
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
