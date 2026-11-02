import { describe, expect, it } from "vitest";
import type { CountryRecord } from "@gogocash/contracts";

import type { AppChromeView, MarketAvailabilityView } from "@/lib/api";

import {
  appMenuWords,
  buildMarketRows,
  closeConsequence,
  countryTabHref,
  countsForCountry,
  feeRuleWords,
  filterMarketRows,
  keepRowOrder,
  legalWords,
  openCheck,
  openConsequence,
  parseCountryTab,
  pauseConsequence,
  type MarketRow,
} from "./marketsModel";

const COUNTRIES: CountryRecord[] = [
  {
    iso2: "VN",
    name: "Vietnam",
    timezone: "Asia/Ho_Chi_Minh",
    locale_ids: ["en", "vi"],
    payout_rails: ["crypto"],
    fee_lane: "USD",
  },
  {
    iso2: "AF",
    name: "Afghanistan",
    timezone: "Asia/Kabul",
    locale_ids: ["en"],
    payout_rails: ["crypto"],
    fee_lane: "USD",
  },
  {
    iso2: "LA",
    name: "Laos",
    timezone: "Asia/Vientiane",
    locale_ids: ["en", "lo"],
    payout_rails: ["crypto"],
    fee_lane: "USD",
  },
  {
    iso2: "TH",
    name: "Thailand",
    timezone: "Asia/Bangkok",
    locale_ids: ["en", "th"],
    payout_rails: ["bank", "promptpay", "crypto"],
    fee_lane: "THB",
  },
  {
    iso2: "KH",
    name: "Cambodia",
    timezone: "Asia/Phnom_Penh",
    locale_ids: ["en"],
    payout_rails: ["crypto"],
    fee_lane: "USD",
  },
];

const VIEW: MarketAvailabilityView = {
  availability: {
    TH: { launched: true, withdrawalsEnabled: true },
    VN: { launched: true, withdrawalsEnabled: false },
    LA: { launched: false, withdrawalsEnabled: true },
    AF: { launched: false, withdrawalsEnabled: true },
  },
  recorded: [
    {
      market: "VN",
      launched: true,
      withdrawals_enabled: false,
      hold_reason: "Fee rule review",
      updated_at: "2026-10-27T03:15:00.000Z",
      updated_by: "krit.s@gogocash.co",
    },
  ],
  readiness: [
    { market: "TH", feeRule: "not-required", legalVariants: 0 },
    {
      market: "VN",
      feeRule: "ready",
      feeRuleCurrency: "USD",
      legalVariants: 2,
    },
    { market: "LA", feeRule: "missing", legalVariants: 0 },
    { market: "AF", feeRule: "lane-default", legalVariants: 1 },
  ],
};

const CHROME = {
  chrome: {
    TH: { bottom_nav_4: "quest", mobile: { density: 5 } },
    VN: { bottom_nav_4: "favorites", mobile: { density: 3 } },
  },
  recorded: [],
} as unknown as AppChromeView;

function rowFor(rows: MarketRow[], code: string): MarketRow {
  const row = rows.find((item) => item.code === code);
  if (!row) throw new Error(`no row ${code}`);
  return row;
}

describe("buildMarketRows", () => {
  const rows = buildMarketRows(COUNTRIES, VIEW, CHROME);

  it("puts the home country first, then open ones, then the launch seed, then the rest by name", () => {
    expect(rows.map((row) => row.code)).toEqual(["TH", "VN", "LA", "AF", "KH"]);
  });

  it("keeps a country the server sent no state for as unknown, never closed", () => {
    expect(rowFor(rows, "KH").state).toBeNull();
    expect(rowFor(rows, "LA").state).toEqual({
      launched: false,
      withdrawalsEnabled: true,
    });
  });

  it("marks the home country and carries who set a country, when and why", () => {
    expect(rowFor(rows, "TH").isHome).toBe(true);
    expect(rowFor(rows, "VN")).toMatchObject({
      isHome: false,
      setAt: "2026-10-27T03:15:00.000Z",
      setBy: "krit.s@gogocash.co",
      holdReason: "Fee rule review",
      feeRule: "ready",
      legalVariants: 2,
      menu: "3 tabs · Favorites",
    });
    expect(rowFor(rows, "KH")).toMatchObject({
      feeRule: null,
      legalVariants: null,
      menu: null,
      setAt: null,
    });
  });
});

describe("words", () => {
  it("names each fee rule as decided (Own / US dollar / global), Missing stays Missing", () => {
    expect(feeRuleWords("ready")).toBe("Own rule");
    expect(feeRuleWords("lane-default")).toBe("Uses the US dollar rule");
    expect(feeRuleWords("not-required")).toBe("Uses the global rule");
    expect(feeRuleWords("missing")).toBe("Missing");
  });

  it("legal documents: base documents, or the number of country versions", () => {
    expect(legalWords(0)).toBe("Base documents");
    expect(legalWords(1)).toBe("1 country version");
    expect(legalWords(3)).toBe("3 country versions");
  });

  it("app menu: the number of tabs and the fourth tab", () => {
    expect(
      appMenuWords({ bottom_nav_4: "quest", mobile: { density: 5 } }),
    ).toBe("5 tabs · Quest");
    expect(
      appMenuWords({ bottom_nav_4: "hidden", mobile: { density: 3 } }),
    ).toBe("3 tabs · No fourth tab");
  });
});

describe("filterMarketRows", () => {
  const rows = buildMarketRows(COUNTRIES, VIEW, CHROME);

  it("matches the country name or code, any case; blank keeps every row", () => {
    expect(filterMarketRows(rows, "  ").length).toBe(5);
    expect(filterMarketRows(rows, "viet").map((row) => row.code)).toEqual([
      "VN",
    ]);
    expect(filterMarketRows(rows, "kh").map((row) => row.code)).toEqual(["KH"]);
  });
});

describe("countsForCountry", () => {
  const summary = {
    summary: {
      counts: {},
      totals: {},
      items: {
        VN: {
          counts: { members: 1203, signups_7d: 31, withdrawals_in_review: 2 },
        },
      },
      asOf: "2026-11-01T00:00:00.000Z",
    },
  };

  it("reads Waiting on the server when the route answers 404 (not live yet)", () => {
    expect(
      countsForCountry({ status: "error", error: { status: 404 } }, "VN"),
    ).toEqual({ kind: "waiting" });
  });

  it("any other failure is a failure in the server's words, never zero", () => {
    expect(
      countsForCountry(
        {
          status: "error",
          error: { status: 403, data: { message: "Outside your countries" } },
        },
        "VN",
      ),
    ).toEqual({ kind: "failed", reason: "Outside your countries" });
  });

  it("a country the server left out has no counts; a listed one has its own", () => {
    expect(
      countsForCountry({ status: "success", data: summary }, "LA"),
    ).toEqual({ kind: "none" });
    expect(
      countsForCountry({ status: "success", data: summary }, "VN"),
    ).toEqual({
      kind: "ready",
      counts: { members: 1203, signups_7d: 31, withdrawals_in_review: 2 },
    });
    expect(countsForCountry({ status: "pending" }, "VN")).toEqual({
      kind: "loading",
    });
  });
});

describe("confirm consequences", () => {
  it("closing sign-ups names the home country and the member counts", () => {
    expect(
      closeConsequence("Vietnam", {
        kind: "ready",
        counts: { members: 1203, signups_7d: 31, withdrawals_in_review: 2 },
      }),
    ).toBe(
      "New sign-ups in Vietnam stop right away: new members who pick Vietnam are placed in Thailand instead. Members already there keep their accounts. 1,203 members can sign in there, and 31 joined in the last 7 days.",
    );
  });

  it("pausing withdrawals names the requests waiting for review", () => {
    expect(
      pauseConsequence("Vietnam", {
        kind: "ready",
        counts: { members: 1, signups_7d: 0, withdrawals_in_review: 1 },
      }),
    ).toBe(
      "Members in Vietnam cannot ask for a withdrawal until you resume it. 1 withdrawal request from Vietnam is waiting for review.",
    );
  });

  it("until the server is live the counts read Waiting on the server, never 0", () => {
    const close = closeConsequence("Vietnam", { kind: "waiting" });
    const pause = pauseConsequence("Vietnam", { kind: "waiting" });
    for (const text of [close, pause]) {
      expect(text).toMatch(/Counts: Waiting on the server\.$/);
      expect(text).not.toMatch(/\b0\b/);
    }
    expect(closeConsequence("Vietnam", { kind: "loading" })).toMatch(
      /Counting members…$/,
    );
    expect(
      pauseConsequence("Vietnam", { kind: "failed", reason: "Timed out" }),
    ).toMatch(/Counts could not be loaded: Timed out$/);
    expect(closeConsequence("Vietnam", { kind: "none" })).toMatch(
      /Counts: not available for this country\.$/,
    );
  });
});

describe("opening new sign-ups", () => {
  const rows = buildMarketRows(COUNTRIES, VIEW, CHROME);

  it("says withdrawals stay paused where they are paused, and asks for no tick", () => {
    const row = rowFor(rows, "VN");
    const closed = {
      ...row,
      state: { launched: false, withdrawalsEnabled: false },
    };
    expect(openConsequence(closed)).toBe(
      "New members who pick Vietnam are placed there from now on. Withdrawals there stay paused.",
    );
    expect(openCheck(row)).toBeUndefined();
  });

  it("says payouts start too where withdrawals run on a fee rule", () => {
    expect(openConsequence(rowFor(rows, "AF"))).toBe(
      "New members who pick Afghanistan are placed there from now on. Withdrawals are running there, so members in Afghanistan can also withdraw from now on.",
    );
    expect(openCheck(rowFor(rows, "AF"))).toBeUndefined();
  });

  it("warns, and asks for a tick, where withdrawals run with no fee rule", () => {
    expect(openConsequence(rowFor(rows, "LA"))).toBe(
      "New members who pick Laos are placed there from now on. Withdrawals are running there, so members in Laos can also withdraw from now on. Laos has no withdrawal fee rule yet: pause its withdrawals first, or add one in Fee structure.",
    );
    expect(openCheck(rowFor(rows, "LA"))).toBe(
      "I checked that members in Laos may withdraw before it has a fee rule.",
    );
  });
});

describe("keepRowOrder", () => {
  const rows = buildMarketRows(COUNTRIES, VIEW, CHROME);

  it("keeps the order the list opened with while the same countries are in it", () => {
    const flipped = buildMarketRows(
      COUNTRIES,
      {
        ...VIEW,
        availability: {
          ...VIEW.availability,
          VN: { launched: false, withdrawalsEnabled: false },
        },
      },
      CHROME,
    );
    // Ranked afresh, Vietnam drops below Laos.
    expect(flipped.map((row) => row.code)).toEqual([
      "TH",
      "LA",
      "VN",
      "AF",
      "KH",
    ]);
    expect(
      keepRowOrder(
        flipped,
        rows.map((row) => row.code),
      ).map((row) => row.code),
    ).toEqual(["TH", "VN", "LA", "AF", "KH"]);
  });

  it("ranks afresh when a country is added or none was kept yet", () => {
    expect(keepRowOrder(rows, [])).toEqual(rows);
    expect(keepRowOrder(rows, ["TH", "VN", "LA", "AF"])).toEqual(rows);
  });
});

describe("country tabs (1B)", () => {
  it("reads ?tab=, falling back to Sign-up and payouts", () => {
    expect(parseCountryTab("app-menu")).toBe("app-menu");
    expect(parseCountryTab("brands")).toBe("brands");
    expect(parseCountryTab("nope")).toBe("signup");
    expect(parseCountryTab(null)).toBe("signup");
  });

  it("links the first tab without a query, the rest with one", () => {
    expect(countryTabHref("VN", "signup")).toBe("/markets/VN");
    expect(countryTabHref("VN", "home-layout")).toBe(
      "/markets/VN?tab=home-layout",
    );
  });
});
