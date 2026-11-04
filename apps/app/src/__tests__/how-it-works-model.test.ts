import { describe, expect, it } from "vitest";

import type { TopBrandCard } from "@mobile/account/topBrandResource";
import {
  HOW_IT_WORKS_COPY,
  HOW_IT_WORKS_COPY_LIST,
  HOW_IT_WORKS_FLAG_DEFAULT,
  HOW_IT_WORKS_FLAG_KEY,
  HOW_IT_WORKS_FLAG_VARIANTS,
  HOW_IT_WORKS_PAYOUT_COPY,
  HOW_IT_WORKS_ROUTE,
  resolveHowItWorksCountryName,
  resolveHowItWorksPayoutLine,
  resolveHowItWorksStoreRow,
} from "@mobile/howItWorks/howItWorksModel";
import { translateCopy } from "@mobile/i18n/messages";
import { findRouteById } from "@mobile/navigation/routes";

function brand(name: string, logoUri = `https://cdn.example/${name}.png`): TopBrandCard {
  return { brand: name, cashback: "5%", id: name, label: "Grab Coupon", logoUri, showGrabCoupon: false, tint: "#000000" };
}

describe("How GoGoCash works · flag", () => {
  it("flag > given the entry points > then one PostHog UI flag gates them, default off", () => {
    expect(HOW_IT_WORKS_FLAG_KEY).toBe("how-it-works-v1");
    expect(HOW_IT_WORKS_FLAG_VARIANTS).toEqual(["off", "on"]);
    expect(HOW_IT_WORKS_FLAG_DEFAULT).toBe("off");
  });

  it("route > given the catalog > then /how-it-works is a public page titled as drawn", () => {
    const route = findRouteById("howItWorks");
    expect(route.nativePath).toBe(HOW_IT_WORKS_ROUTE);
    expect(route.webPath).toBe(HOW_IT_WORKS_ROUTE);
    expect(route.title).toBe(HOW_IT_WORKS_COPY.title);
    // Reached from the first-launch intro and the public store page, before any sign-in.
    expect(route.requiresAuth).toBe(false);
  });
});

describe("How GoGoCash works · copy", () => {
  it("i18n > given every line the page and its entry points render > then each has Thai and Vietnamese", () => {
    const missingTh = HOW_IT_WORKS_COPY_LIST.filter((line) => translateCopy(line, "th") === line);
    const missingVi = HOW_IT_WORKS_COPY_LIST.filter((line) => translateCopy(line, "vi") === line);
    expect({ missingTh, missingVi }).toEqual({ missingTh: [], missingVi: [] });
  });

  it("i18n > given the caption > then the country slot survives translation", () => {
    for (const locale of ["th", "vi"] as const) {
      expect(translateCopy(HOW_IT_WORKS_COPY.popularIn, locale, { country: "X" })).toContain("X");
    }
  });

  it("confirm time > given stores confirm on their own schedule > then no line invents a number of days", () => {
    for (const line of HOW_IT_WORKS_COPY_LIST) expect(line).not.toMatch(/\d+\s*days?|\[N\]/i);
  });
});

describe("How GoGoCash works · payout rails", () => {
  it("rails > given bank and crypto > then the line matches the onboarding payouts card", () => {
    expect(resolveHowItWorksPayoutLine(["promptpay", "bank", "crypto"])).toBe(HOW_IT_WORKS_PAYOUT_COPY.all);
    expect(HOW_IT_WORKS_PAYOUT_COPY.all.toLowerCase()).toContain("bank transfer, promptpay or a crypto wallet");
  });

  it("rails > given a build that hides crypto > then crypto is not offered", () => {
    const line = resolveHowItWorksPayoutLine(["promptpay", "bank"]);
    expect(line).toBe(HOW_IT_WORKS_PAYOUT_COPY.noCrypto);
    expect(line?.toLowerCase()).not.toContain("crypto");
  });

  it("rails > given a stablecoin-only market > then only the crypto wallet is offered", () => {
    expect(resolveHowItWorksPayoutLine(["crypto"])).toBe(HOW_IT_WORKS_PAYOUT_COPY.cryptoOnly);
  });

  it("rails > given no rail at all > then there is no payout line", () => {
    expect(resolveHowItWorksPayoutLine([])).toBeNull();
  });
});

describe("How GoGoCash works · store row", () => {
  it("stores > given five catalog brands > then the first four show", () => {
    const row = resolveHowItWorksStoreRow("ready", ["A", "B", "C", "D", "E"].map((name) => brand(name)));
    expect(row.kind).toBe("ready");
    expect(row.kind === "ready" ? row.stores.map((store) => store.brand) : []).toEqual(["A", "B", "C", "D"]);
  });

  it("stores > given a brand without a logo > then it is left out rather than drawn as a blank tile", () => {
    const row = resolveHowItWorksStoreRow("ready", [brand("A", ""), brand("B")]);
    expect(row.kind === "ready" ? row.stores.map((store) => store.brand) : []).toEqual(["B"]);
  });

  it("stores > given the catalog still loading > then the row is a skeleton", () => {
    expect(resolveHowItWorksStoreRow("loading", [])).toEqual({ kind: "loading" });
  });

  it("stores > given an empty, failed or offline catalog > then there is no row", () => {
    for (const status of ["ready", "empty", "error", "offline", "disabled"] as const) {
      expect(resolveHowItWorksStoreRow(status, [])).toEqual({ kind: "empty" });
    }
  });

  it("caption > given a listed market > then it names the country; an unlisted one has no caption", () => {
    expect(resolveHowItWorksCountryName("th")).toBe("Thailand");
    expect(resolveHowItWorksCountryName("SEA")).toBe("Southeast Asia");
    expect(resolveHowItWorksCountryName("ZZ")).toBeNull();
  });
});
