import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  COMPILED_COUNTRIES,
  COUNTRY_PAYOUT_RAILS,
  IDENTITY_COUNTRIES,
} from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { WELCOME_SCENE_ART } from "@mobile/onboarding/v2/onboardingV2Model";
import {
  ONBOARDING_BRAND_LOGO_IDS,
  WELCOME_GOLINK_DEMOS,
  WELCOME_LOGO_SETS,
  buildWelcomeModel,
  payoutRailsForMarket,
  payoutRailsLine,
  welcomePagerTarget,
} from "@mobile/onboarding/v2/welcomeModel";

/*
 * Welcome & Get started (brief §4.1, §6): the Welcome slides as pure data.
 * Everything a slide claims comes from a source of truth for the member's
 * market: payout rails from the compiled country registry, logos from an
 * authored per-market set, GoGoLink only where the market has it live. A
 * market nobody authored gets less, never another market's claims.
 */

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (rel: string) => readFileSync(resolve(appRoot, rel), "utf8");

const NEUTRAL_HOOK_BADGES = [
  { kind: "icon", id: "storefront" },
  { kind: "icon", id: "cart" },
  { kind: "icon", id: "ticket" },
];

const TH_RAILS_LINE = "Withdraw to a bank account, PromptPay or a crypto wallet.";
const CRYPTO_RAILS_LINE = "Withdraw to a crypto wallet.";

describe("payout rails", () => {
  it.each(COMPILED_COUNTRIES.map((country) => [country.iso2, country.payout_rails] as const))(
    "given %s > then the rails are exactly the registry's",
    (iso2, rails) => {
      expect(payoutRailsForMarket(iso2)).toEqual(rails);
      // Case and whitespace from the region picker never change the answer.
      expect(payoutRailsForMarket(` ${iso2.toLowerCase()} `)).toEqual(rails);
    },
  );

  it("given Thailand > then the line names bank, PromptPay and crypto, and nothing else", () => {
    expect(payoutRailsLine(payoutRailsForMarket("TH"))).toBe(TH_RAILS_LINE);
  });

  it.each(["VN", "PH", "LA"])("given %s > then the line names a crypto wallet only", (iso2) => {
    expect(payoutRailsLine(payoutRailsForMarket(iso2))).toBe(CRYPTO_RAILS_LINE);
  });

  it("given the rails in another order > then the same line is chosen", () => {
    expect(payoutRailsLine(["crypto", "bank", "promptpay"])).toBe(TH_RAILS_LINE);
  });

  it.each([
    ["an identity tenant that is not a payout market", IDENTITY_COUNTRIES[0].iso2],
    ["a browse region with no registry row", "US"],
    ["the Southeast Asia pseudo-region", "SEA"],
    ["nothing at all", undefined],
  ])("given %s > then there are no rails and no line (fail closed)", (_label, market) => {
    expect(payoutRailsForMarket(market)).toEqual([]);
    expect(payoutRailsLine(payoutRailsForMarket(market))).toBeNull();
  });

  it("given a rail set nobody wrote a sentence for > then there is no line rather than a wrong one", () => {
    expect(payoutRailsLine(["bank"])).toBeNull();
    expect(payoutRailsLine(["bank", "crypto"])).toBeNull();
    expect(payoutRailsLine([])).toBeNull();
  });

  it("gives every compiled payout market a line, so a registry change cannot silently drop W2's rails", () => {
    for (const country of COMPILED_COUNTRIES) {
      expect(payoutRailsLine(country.payout_rails), country.iso2).not.toBeNull();
    }
  });

  it("never names a rail the registry does not have (no LINE Pay, GCash or MoMo)", () => {
    expect([...COUNTRY_PAYOUT_RAILS]).toEqual(["bank", "promptpay", "crypto"]);
    for (const line of [TH_RAILS_LINE, CRYPTO_RAILS_LINE]) {
      expect(line).not.toMatch(/LINE Pay|GCash|MoMo|MetaMask|Telegram|World|Base/i);
    }
  });

  it.each(["th", "vi"] as const)("given a %s member > then both rail lines are translated", (locale) => {
    for (const line of [TH_RAILS_LINE, CRYPTO_RAILS_LINE]) {
      expect(translateCopy(line, locale)).not.toBe(line);
      expect(translateCopy(line, locale)).not.toMatch(/LINE Pay/i);
    }
  });
});

describe("buildWelcomeModel", () => {
  const th = { market: "TH", questsLive: true, brandCount: 128 };

  it("given Thailand > then it is the three-slide mascot flow in order (owner call 2026-09-30)", () => {
    const model = buildWelcomeModel(th);
    expect(model.slides).toEqual(["hook", "brands_wall", "rewards"]);
    expect(model.market).toBe("TH");
  });

  it.each([
    [128, 120],
    [120, 120],
    [70, 70],
    [10, 10],
  ])(
    "given %i shoppable brands > then the wall claims %i+, rounded down so it is never an overstatement",
    (brandCount, floor) => {
      expect(buildWelcomeModel({ ...th, brandCount }).brandCountFloor).toBe(floor);
    },
  );

  it.each([[null], [undefined], [0], [9], [Number.NaN], [-5]])(
    "given a brand count of %s > then no number is claimed at all",
    (brandCount) => {
      expect(
        buildWelcomeModel({ ...th, brandCount: brandCount as number | null })
          .brandCountFloor,
      ).toBeNull();
    },
  );

  it("given quests live or not > then the rewards slide says so", () => {
    expect(buildWelcomeModel(th).questsLive).toBe(true);
    expect(buildWelcomeModel({ ...th, questsLive: false }).questsLive).toBe(false);
  });

  it("given Thailand > then the logo wall is the authored Thai set", () => {
    expect(buildWelcomeModel(th).logoIds).toEqual(WELCOME_LOGO_SETS.TH);
    expect(WELCOME_LOGO_SETS.TH.length).toBeGreaterThan(0);
  });

  it.each(["VN", "PH", "LA", "US", "SEA"])(
    "given %s, which has no authored logo set > then the wall is empty rather than borrowing Thai-only brands (KTC)",
    (market) => {
      expect(buildWelcomeModel({ ...th, market }).logoIds).toEqual([]);
    },
  );

  it("given no market > then nothing market-specific is claimed", () => {
    const model = buildWelcomeModel({
      market: undefined,
      questsLive: false,
      brandCount: null,
    });
    expect(model).toEqual({
      market: undefined,
      slides: ["hook", "brands_wall", "rewards"],
      logoIds: [],
      hookBadges: NEUTRAL_HOOK_BADGES,
      brandCountFloor: null,
      questsLive: false,
    });
  });

  /*
   * The cashback slide's art has three empty white bubbles above the mascot
   * (owner report: they "seem lost"). The app fills them, largest first:
   * partner marks only where the market's authored logo set has them.
   */
  it("given Thailand > then the cashback bubbles carry Shopee, Lazada and Klook, one per disc, largest first", () => {
    const badges = buildWelcomeModel(th).hookBadges;
    expect(badges).toEqual([
      { kind: "brand", id: "shopee" },
      { kind: "brand", id: "lazada" },
      { kind: "brand", id: "klook" },
    ]);
    expect(badges).toHaveLength(WELCOME_SCENE_ART.cashback.bubbles.length);
    for (const badge of badges) expect(WELCOME_LOGO_SETS.TH).toContain(badge.id);
  });

  it.each(["VN", "PH", "LA", "US", "SEA", undefined])(
    "given %s, which has no authored logo set > then the bubbles get neutral icons and no brand mark",
    (market) => {
      const badges = buildWelcomeModel({ ...th, market }).hookBadges;
      expect(badges).toEqual(NEUTRAL_HOOK_BADGES);
      expect(badges).toHaveLength(WELCOME_SCENE_ART.cashback.bubbles.length);
      expect(badges.filter((badge) => badge.kind === "brand")).toEqual([]);
    },
  );

  it("only authors logos that are bundled with the app", () => {
    // onboardingCards.ts require()s the WebP marks, which the node suite
    // cannot load, so the check reads its source for the ids it bundles.
    const cards = read("src/onboarding/onboardingCards.ts");
    const bundled = [...cards.matchAll(/id: "([\w-]+)",\s*source: require\(/g)].map(
      (match) => match[1],
    );
    expect(new Set(bundled)).toEqual(new Set(ONBOARDING_BRAND_LOGO_IDS));
    for (const ids of Object.values(WELCOME_LOGO_SETS)) {
      for (const id of ids) expect(ONBOARDING_BRAND_LOGO_IDS).toContain(id);
    }
  });

  it("only authors link demos for markets that have a logo set, on the market's own domain", () => {
    for (const [market, demo] of Object.entries(WELCOME_GOLINK_DEMOS)) {
      expect(WELCOME_LOGO_SETS[market], market).toBeDefined();
      expect(WELCOME_LOGO_SETS[market]).toContain(demo.brandId);
    }
    expect(WELCOME_GOLINK_DEMOS.TH.url).toMatch(/^https:\/\/[\w.-]+\.co\.th\//);
  });
});

describe("welcomePagerTarget", () => {
  it("steps forward and back, and stops at both ends (no wrap, no auto-finish)", () => {
    expect(welcomePagerTarget(0, "increment", 3)).toBe(1);
    expect(welcomePagerTarget(2, "increment", 3)).toBe(2);
    expect(welcomePagerTarget(1, "decrement", 3)).toBe(0);
    expect(welcomePagerTarget(0, "decrement", 3)).toBe(0);
  });

  it("jumps to a tapped story segment, clamped to the slides that exist", () => {
    expect(welcomePagerTarget(0, 2, 3)).toBe(2);
    expect(welcomePagerTarget(2, 0, 3)).toBe(0);
    expect(welcomePagerTarget(0, 7, 3)).toBe(2);
    expect(welcomePagerTarget(1, -1, 3)).toBe(0);
  });

  it("given a slide list that shrank under the member > then the current index is clamped too", () => {
    expect(welcomePagerTarget(2, "increment", 2)).toBe(1);
    expect(welcomePagerTarget(0, "increment", 0)).toBe(0);
  });
});
