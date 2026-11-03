import { describe, expect, it } from "vitest";
import type { CountryRecord } from "@gogocash/contracts";

import type { AppChromeView, MarketAvailabilityView } from "@/lib/api";

import {
  SIGNUPS_FILTER_OPTIONS,
  appMenuWords,
  buildMarketRows,
  canSwitchMarket,
  closeConsequence,
  countLine,
  countryTabHref,
  countsForCountry,
  feeRuleWords,
  filterMarketRows,
  keepRowOrder,
  languagesWords,
  legalWords,
  openCheck,
  openConsequence,
  parseCountryTab,
  parseSignupsFilter,
  pauseConsequence,
  resumeConsequence,
  type MarketRow,
  type SignupsFilter,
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
      hold_reason: "  Fee rule review  ",
      updated_at: "2026-10-27T03:15:00.000Z",
      updated_by: "6710c2a9e4b0f1a2b3c4d5e6",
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

  it("marks the home country and carries who set a country, when and why (the reason trimmed)", () => {
    expect(rowFor(rows, "TH").isHome).toBe(true);
    expect(rowFor(rows, "VN")).toMatchObject({
      isHome: false,
      setAt: "2026-10-27T03:15:00.000Z",
      setBy: "6710c2a9e4b0f1a2b3c4d5e6",
      holdReason: "Fee rule review",
      feeRule: "ready",
      legalVariants: 2,
      menu: "3 tabs · Favorites",
      menuTabs: "3 tabs",
      languages: "Vietnamese, English",
    });
    expect(rowFor(rows, "KH")).toMatchObject({
      feeRule: null,
      legalVariants: null,
      menu: null,
      menuTabs: null,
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

  it("legal documents (board 1A): shared documents, or the number of its own", () => {
    expect(legalWords(0)).toBe("Shared documents");
    expect(legalWords(1)).toBe("1 own document");
    expect(legalWords(3)).toBe("3 own documents");
  });

  it("languages (board 1B): the country's own first, then English, by name", () => {
    expect(languagesWords(["en", "th"])).toBe("Thai, English");
    expect(languagesWords(["en", "vi"])).toBe("Vietnamese, English");
    expect(languagesWords(["fil", "en"])).toBe("Filipino, English");
    expect(languagesWords(["en"])).toBe("English");
    expect(languagesWords(["lo", "id", "ms"])).toBe("Lao, Indonesian, Malay");
    // Nothing sent is not "none": the line waits on the server instead.
    expect(languagesWords(undefined)).toBeNull();
    expect(languagesWords([])).toBeNull();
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

describe("countLine", () => {
  it("counts the countries and the open ones, one country in the singular, with the board's line", () => {
    const rule =
      "Switches work right away, with no app update. Closing a country stops new sign-ups there; members already there keep their accounts, but cannot withdraw until it opens again.";
    expect(countLine(1, 1)).toBe(`1 country, 1 open to new sign-ups. ${rule}`);
    expect(countLine(1203, 0)).toBe(
      `1,203 countries, 0 open to new sign-ups. ${rule}`,
    );
  });
});

describe("canSwitchMarket", () => {
  it("a Super Admin for every country switches any of them, under either role spelling", () => {
    for (const apiRole of ["superadmin", "super_admin"]) {
      expect(canSwitchMarket({ apiRole, countrySet: "all" }, "TH")).toBe(true);
      expect(canSwitchMarket({ apiRole, countrySet: undefined }, "LA")).toBe(
        true,
      );
    }
  });

  it("a Super Admin limited to some countries switches only those (#4922 is the server's half)", () => {
    const access = { apiRole: "superadmin", countrySet: ["VN"] };
    expect(canSwitchMarket(access, "VN")).toBe(true);
    expect(canSwitchMarket(access, "TH")).toBe(false);
    expect(canSwitchMarket(access, "LA")).toBe(false);
    expect(
      canSwitchMarket({ apiRole: "superadmin", countrySet: [] }, "VN"),
    ).toBe(false);
  });

  it("no other role switches anything", () => {
    for (const apiRole of ["admin", "approver", "viewer", undefined]) {
      expect(canSwitchMarket({ apiRole, countrySet: "all" }, "VN")).toBe(false);
    }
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

  it("matches a code only whole: one letter of a code matches nothing", () => {
    // No name here has a k in it; KH's code does.
    expect(filterMarketRows(rows, "k")).toEqual([]);
    expect(filterMarketRows(rows, " KH ").map((row) => row.code)).toEqual([
      "KH",
    ]);
  });

  it("New sign-ups: open, closed, or all; a country with no state shows only under All", () => {
    const codes = (filter: SignupsFilter, search = "") =>
      filterMarketRows(rows, search, filter).map((row) => row.code);
    expect(codes("all")).toEqual(["TH", "VN", "LA", "AF", "KH"]);
    expect(codes("open")).toEqual(["TH", "VN"]);
    expect(codes("closed")).toEqual(["LA", "AF"]);
    // Both narrow together.
    expect(codes("closed", "laos")).toEqual(["LA"]);
    expect(codes("open", "laos")).toEqual([]);
  });

  it("the filter's options read All, Open, Closed; any other value is All", () => {
    expect(SIGNUPS_FILTER_OPTIONS.map((option) => option.label)).toEqual([
      "All",
      "Open",
      "Closed",
    ]);
    expect(parseSignupsFilter("closed")).toBe("closed");
    expect(parseSignupsFilter("open")).toBe("open");
    expect(parseSignupsFilter("paused")).toBe("all");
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
  const rows = buildMarketRows(COUNTRIES, VIEW, CHROME);

  it("closing sign-ups names the home country, the member counts and the requests waiting", () => {
    expect(
      closeConsequence("Vietnam", {
        kind: "ready",
        counts: { members: 1203, signups_7d: 31, withdrawals_in_review: 2 },
      }),
    ).toBe(
      "New sign-ups in Vietnam stop right away: new members who pick Vietnam are placed in Thailand instead. Members already there keep their accounts, but cannot ask for a withdrawal until Vietnam opens again. 1,203 members can sign in there, and 31 joined in the last 7 days. 2 withdrawal requests from Vietnam are waiting for review.",
    );
  });

  it("closing sign-ups says members already there cannot withdraw, with or without counts", () => {
    // The withdraw gate needs launched AND the brake (isMarketWithdrawalEnabled).
    for (const counts of [
      { kind: "waiting" },
      { kind: "loading" },
      { kind: "none" },
      { kind: "failed", reason: "Timed out" },
    ] as const) {
      expect(closeConsequence("Vietnam", counts)).toContain(
        "Members already there keep their accounts, but cannot ask for a withdrawal until Vietnam opens again.",
      );
    }
  });

  it("pausing withdrawals names the requests waiting for review", () => {
    expect(
      pauseConsequence(rowFor(rows, "VN"), {
        kind: "ready",
        counts: { members: 1, signups_7d: 0, withdrawals_in_review: 1 },
      }),
    ).toBe(
      "Members in Vietnam cannot ask for a withdrawal until you resume it. 1 withdrawal request from Vietnam is waiting for review. Amount waiting to be asked for: Waiting on the server.",
    );
  });

  it("pausing in a closed country says withdrawals are already off and stay off once it opens", () => {
    expect(pauseConsequence(rowFor(rows, "LA"), { kind: "waiting" })).toBe(
      "Withdrawals in Laos are already off while it is closed. Paused, they stay off after it opens, until you resume them. Counts: Waiting on the server. Amount waiting to be asked for: Waiting on the server.",
    );
  });

  it("resuming promises withdrawals from now on only where the country is open", () => {
    expect(resumeConsequence(rowFor(rows, "VN"))).toBe(
      "Members in Vietnam can ask for a withdrawal again from now on.",
    );
    expect(resumeConsequence(rowFor(rows, "LA"))).toBe(
      "Withdrawals stay off until new sign-ups open in Laos: a closed country pays nothing out. From then on, members there can ask for a withdrawal.",
    );
    // The home country is never closed, whatever a state reads.
    const home = {
      ...rowFor(rows, "TH"),
      state: { launched: false, withdrawalsEnabled: false },
    };
    expect(resumeConsequence(home)).toBe(
      "Members in Thailand can ask for a withdrawal again from now on.",
    );
  });

  it("until the server is live the counts read Waiting on the server, never 0", () => {
    const close = closeConsequence("Vietnam", { kind: "waiting" });
    const pause = pauseConsequence(rowFor(rows, "VN"), { kind: "waiting" });
    expect(close).toMatch(/Counts: Waiting on the server\.$/);
    // 1E's amount waiting to be asked for has no server yet either.
    expect(pause).toMatch(
      /Counts: Waiting on the server\. Amount waiting to be asked for: Waiting on the server\.$/,
    );
    for (const text of [close, pause]) {
      expect(text).not.toMatch(/\b0\b/);
    }
    expect(closeConsequence("Vietnam", { kind: "loading" })).toMatch(
      /Counting members…$/,
    );
    expect(
      pauseConsequence(rowFor(rows, "VN"), {
        kind: "failed",
        reason: "Timed out",
      }),
    ).toMatch(
      /Counts could not be loaded: Timed out\. Amount waiting to be asked for: Waiting on the server\.$/,
    );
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
