import { describe, expect, it } from "vitest";

import type {
  AppChromeView,
  ProductAccessGrantRow,
  ProductAccessView,
} from "@/lib/api";

import {
  apiBrakeFor,
  brakeWord,
  emptyListConsequence,
  everyoneConsequence,
  formatCount,
  grantLabel,
  joinNames,
  listCutNote,
  modeForLabel,
  offConsequence,
  offCountriesLabel,
  productCountries,
  withMode,
} from "./productAccessModel";

/**
 * A chrome matrix with only the parts this page reads. The API's matrix still
 * carries a `spend` feature (#6834 step 4 drops it); the page reads none of it.
 */
function chrome(
  live: Record<string, Array<"spend" | "compare">>,
  codes: readonly string[],
): AppChromeView["chrome"] {
  return Object.fromEntries(
    codes.map((code) => [
      code,
      {
        features: {
          spend: live[code]?.includes("spend") ? "live" : "hidden",
          compare: live[code]?.includes("compare") ? "live" : "hidden",
        },
      },
    ]),
  ) as unknown as AppChromeView["chrome"];
}

const NINE = ["TH", "VN", "PH", "LA", "MY", "ID", "SG", "KH", "MM"];

describe("productCountries", () => {
  it("given Thailand on of nine > then Thailand on and 8 off", () => {
    const countries = productCountries(
      chrome({ TH: ["compare"] }, NINE),
      "compare",
    );
    expect(countries.on).toEqual(["Thailand"]);
    expect(countries.offCount).toBe(8);
    expect(countries.total).toBe(9);
  });

  it("given a feature that is only hidden > then it is not on", () => {
    const countries = productCountries(chrome({}, NINE), "compare");
    expect(countries.on).toEqual([]);
    expect(countries.offCount).toBe(9);
  });

  it("given only another feature on in Thailand > then GoGoCompare is not on there", () => {
    const countries = productCountries(
      chrome({ TH: ["spend"] }, NINE),
      "compare",
    );
    expect(countries.on).toEqual([]);
    expect(countries.offCount).toBe(9);
  });
});

describe("offCountriesLabel", () => {
  it("names the rest after the ones that are on", () => {
    expect(offCountriesLabel({ on: ["Thailand"], offCount: 8, total: 9 })).toBe(
      "The other 8 countries",
    );
    expect(offCountriesLabel({ on: ["Thailand"], offCount: 1, total: 2 })).toBe(
      "The other country",
    );
  });

  it("says all when none is on, and nothing when all are on", () => {
    expect(offCountriesLabel({ on: [], offCount: 9, total: 9 })).toBe(
      "All 9 countries",
    );
    expect(offCountriesLabel({ on: [], offCount: 1, total: 1 })).toBe(
      "The one country",
    );
    expect(
      offCountriesLabel({ on: ["Thailand"], offCount: 0, total: 1 }),
    ).toBeNull();
  });
});

describe("joinNames", () => {
  it("joins one, two and three names in sentence form", () => {
    expect(joinNames(["Thailand"])).toBe("Thailand");
    expect(joinNames(["Thailand", "Vietnam"])).toBe("Thailand and Vietnam");
    expect(joinNames(["Thailand", "Vietnam", "Laos"])).toBe(
      "Thailand, Vietnam and Laos",
    );
  });
});

describe("modeForLabel", () => {
  it("maps each drawn choice to the API mode", () => {
    expect(modeForLabel("Off")).toBe("off");
    expect(modeForLabel("Only members on the list")).toBe("allowlist");
    expect(modeForLabel("Everyone")).toBe("everyone");
  });
});

describe("brakeWord", () => {
  it("given COMPARE_ENABLED=1 (api_brake_on true) > then the brake is off", () => {
    expect(brakeWord(true)).toBe("off");
  });

  it("given the API brake closed > then the brake is on", () => {
    expect(brakeWord(false)).toBe("on");
  });
});

function view(): ProductAccessView {
  return {
    compare: {
      product: "compare",
      mode: "off",
      grant_count: 0,
      api_brake_on: false,
    },
  };
}

describe("apiBrakeFor", () => {
  it("given GoGoCompare > then its api_brake_on", () => {
    expect(apiBrakeFor(view(), "compare")).toBe(false);
    const open = view();
    open.compare.api_brake_on = true;
    expect(apiBrakeFor(open, "compare")).toBe(true);
  });
});

describe("withMode", () => {
  it("given a saved GoGoCompare mode > then only GoGoCompare's mode changes", () => {
    const before = view();
    expect(withMode(before, "compare", "everyone")).toEqual({
      ...before,
      compare: { ...before.compare, mode: "everyone" },
    });
    expect(before.compare.mode).toBe("off");
  });
});

describe("grantLabel", () => {
  const row: ProductAccessGrantRow = {
    user_id: "64f2a1c9e3b07d5a1c2e9f40",
    email: "nattaya@example.com",
    phone: "+66812345678",
    granted_by: "admin",
    granted_at: "2026-10-12T03:00:00.000Z",
  };

  it("prefers the email, then the phone", () => {
    expect(grantLabel(row)).toBe("nattaya@example.com");
    expect(grantLabel({ ...row, email: null })).toBe("+66812345678");
  });

  it("is null when the row has neither", () => {
    expect(grantLabel({ ...row, email: null, phone: null })).toBeNull();
  });
});

describe("everyoneConsequence", () => {
  it("given the count > then the countries and the number, and the list stays", () => {
    const text = everyoneConsequence("compare", ["Thailand"], {
      kind: "count",
      value: 41280,
    });
    expect(text).toContain(
      "Every member in Thailand can use GoGoCompare at once.",
    );
    expect(text).toContain("Members it reaches: 41,280.");
    expect(text).toContain("The member list stays saved.");
  });

  it("given a refusal (R112) > then the API's words and no number", () => {
    const text = everyoneConsequence("compare", ["Thailand", "Vietnam"], {
      kind: "refused",
      words: "This record is outside your assigned markets.",
    });
    expect(text).toContain("Thailand and Vietnam");
    expect(text).toContain(
      "Members it reaches: not shown. This record is outside your assigned markets.",
    );
    expect(text).not.toMatch(/\d/);
  });

  it("given no route yet > then waiting on the server", () => {
    expect(
      everyoneConsequence("compare", ["Thailand"], { kind: "waiting" }),
    ).toContain("Members it reaches: waiting on the server.");
  });

  it("given a failed count > then could not count with the words", () => {
    expect(
      everyoneConsequence("compare", ["Thailand"], {
        kind: "failed",
        words: "Internal server error",
      }),
    ).toContain("Members it reaches: could not count. Internal server error");
  });

  it("given GoGoCompare > then visitors who are not signed in are named", () => {
    expect(
      everyoneConsequence("compare", ["Thailand"], { kind: "count", value: 5 }),
    ).toContain(
      "Visitors who are not signed in can use it too; they are not counted.",
    );
  });

  // Review r1 L2: `/compare/rank` lets guests in on Everyone with no country
  // check, so "nobody" is not true for GoGoCompare.
  it("given GoGoCompare with no country on > then no member in the app, and guests still can", () => {
    const text = everyoneConsequence("compare", [], {
      kind: "count",
      value: 0,
    });
    expect(text).not.toContain("nobody");
    expect(text).toBe(
      'GoGoCompare is switched on in no country, so no member can use it in the app until a country is switched on in Markets. Visitors who are not signed in can still use it; they are not counted. The member list stays saved. Switch back to "Only members on the list" to use it again.',
    );
  });

  // Review r2 L8: with the safety brake on (`api_brake_on` false),
  // `/compare/rank` answers 404, so "can use it at once" needs the brake.
  it("given GoGoCompare with the safety brake on > then price checks stay stopped", () => {
    expect(
      everyoneConsequence(
        "compare",
        ["Thailand"],
        { kind: "count", value: 5 },
        false,
      ),
    ).toBe(
      'Every member in Thailand can use GoGoCompare at once. Members it reaches: 5. Price checks stay stopped while the safety brake is on. Visitors who are not signed in can use it too; they are not counted. The member list stays saved. Switch back to "Only members on the list" to use it again.',
    );
  });

  it("given GoGoCompare with the safety brake off, or no brake value > then no brake sentence", () => {
    const brake = "Price checks stay stopped";
    expect(
      everyoneConsequence(
        "compare",
        ["Thailand"],
        { kind: "count", value: 5 },
        true,
      ),
    ).not.toContain(brake);
    // Only a brake that is known to be on says so; an unread one says nothing.
    expect(
      everyoneConsequence("compare", ["Thailand"], { kind: "count", value: 5 }),
    ).not.toContain(brake);
  });
});

// Founder decision, 2 Nov 2026 (#4215 item 5): Everyone to Off asks first.
// Review r5 L2: with no country on in Markets no member uses it now, so the
// question does not say every member loses it. Null countries (they could not
// be read again) keep the words that say every member loses it.
describe("offConsequence", () => {
  it("given GoGoCompare on in a country > then every member and visitors who are not signed in lose it, and the list stays", () => {
    expect(offConsequence("compare", ["Thailand"])).toBe(
      "Every member loses access to GoGoCompare at once, and so do visitors who are not signed in. Nobody can use it until it is switched back on here. The member list stays saved.",
    );
  });

  it("given GoGoCompare on in no country > then no member in the app, and its visitors who are not signed in lose it", () => {
    expect(offConsequence("compare", [])).toBe(
      "GoGoCompare is switched on in no country, so no member can use it in the app now. Visitors who are not signed in lose it at once. Nobody can use it until it is switched back on here. The member list stays saved.",
    );
  });

  it("given countries that could not be read again > then every member loses access", () => {
    expect(offConsequence("compare", null)).toBe(
      offConsequence("compare", ["Thailand"]),
    );
  });
});

// Review r5 M2: an empty list lets nobody in, so leaving Everyone for it cuts
// every member off, as Off does, and asks first.
describe("emptyListConsequence", () => {
  it("given GoGoCompare on in a country > then the list is empty and every member and visitor loses it", () => {
    expect(emptyListConsequence("compare", ["Thailand"])).toBe(
      "The list is empty. Every member loses access to GoGoCompare at once, and so do visitors who are not signed in. Only members added to the list can use it.",
    );
  });

  it("given no country on > then no member uses it in the app now", () => {
    expect(emptyListConsequence("compare", [])).toBe(
      "The list is empty. GoGoCompare is switched on in no country, so no member can use it in the app now. Visitors who are not signed in lose it at once. Only members added to the list can use it.",
    );
  });

  it("given countries that could not be read again > then every member loses access", () => {
    expect(emptyListConsequence("compare", null)).toBe(
      emptyListConsequence("compare", ["Thailand"]),
    );
  });

  // #5302 review r1 L1: a region lead's count covers only its own
  // countries, so the list may hold members elsewhere, who keep access.
  it("given a count of the admin's countries only > then says no member in your countries is on the list", () => {
    expect(emptyListConsequence("compare", ["Thailand"], true)).toBe(
      "No member in your countries is on the list. Every member in your countries loses access to GoGoCompare at once, and so do visitors who are not signed in. Only members added to the list can use it.",
    );
    expect(emptyListConsequence("compare", [], true)).toBe(
      "No member in your countries is on the list. GoGoCompare is switched on in no country, so no member can use it in the app now. Visitors who are not signed in lose it at once. Only members added to the list can use it.",
    );
  });
});

// Review r1 L4: the API returns the newest 200 rows; the heading counts all.
describe("listCutNote", () => {
  it("given every row shown > then no note", () => {
    expect(listCutNote(3, 3)).toBeNull();
    expect(listCutNote(0, 0)).toBeNull();
  });

  it("given fewer rows than the count > then names both numbers", () => {
    expect(listCutNote(200, 1245)).toBe(
      "Showing the newest 200 of 1,245 members.",
    );
  });
});

// Review r2 L7: the heading count reads like the note under it.
describe("formatCount", () => {
  it("groups thousands", () => {
    expect(formatCount(1245)).toBe("1,245");
    expect(formatCount(3)).toBe("3");
  });
});
