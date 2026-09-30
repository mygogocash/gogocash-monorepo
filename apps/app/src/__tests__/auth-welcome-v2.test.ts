import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { COMPILED_COUNTRY_CODES } from "@gogocash/contracts";
import { toValidPhoneE164 } from "@mobile/auth/phoneE164";
import { webAuthPage } from "@mobile/design/webDesignParity";
import { translateCopy } from "@mobile/i18n/messages";
import {
  orderCountriesLaunchFirst,
  resolveAuthCountryForRegion,
  splitWelcomeProviders,
} from "@mobile/screens/v2/auth/authWelcomeModel";

/*
 * Welcome & Get started, Builder B (auth): the pure rules behind the merged
 * "Log in or sign up" screen. The render suite drives the screen; this file
 * pins the lists and orders it is built from.
 */

describe("phone country list", () => {
  it("includes Laos (+856), a launch market, in every presentation", () => {
    expect(webAuthPage.countries).toContainEqual({
      code: "LA",
      dialCode: "+856",
      flag: "🇱🇦",
      label: "Laos",
    });
    // One row per code: a duplicate would render two radios with one key.
    const codes = webAuthPage.countries.map((country) => country.code);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("every launch market in the registry can be picked for a phone number", () => {
    const codes = webAuthPage.countries.map((country) => country.code);
    for (const launch of COMPILED_COUNTRY_CODES) {
      expect(codes).toContain(launch);
    }
  });

  it("a Lao mobile number validates against the Lao numbering plan", () => {
    expect(toValidPhoneE164("LA", "020 5555 1234")).toBe("+8562055551234");
    expect(toValidPhoneE164("LA", "123")).toBeNull();
  });

  it("launch markets come first (registry order), then the rest in their existing order", () => {
    const ordered = orderCountriesLaunchFirst(webAuthPage.countries, COMPILED_COUNTRY_CODES);
    expect(ordered.map((country) => country.code)).toEqual([
      "TH",
      "VN",
      "PH",
      "LA",
      ...webAuthPage.countries
        .map((country) => country.code)
        .filter((code) => !COMPILED_COUNTRY_CODES.includes(code)),
    ]);
    // Same rows, only reordered.
    expect(ordered).toHaveLength(webAuthPage.countries.length);
  });

  it("the chip defaults to the detected region, else Thailand", () => {
    expect(resolveAuthCountryForRegion(webAuthPage.countries, "VN").code).toBe("VN");
    expect(resolveAuthCountryForRegion(webAuthPage.countries, "LA").dialCode).toBe("+856");
    expect(resolveAuthCountryForRegion(webAuthPage.countries, "ph").code).toBe("PH");
    expect(resolveAuthCountryForRegion(webAuthPage.countries, "ZZ").code).toBe("TH");
    expect(resolveAuthCountryForRegion(webAuthPage.countries, null).code).toBe("TH");
  });
});

describe("provider order (D11)", () => {
  const byId = (ids: string[]) =>
    ids.map((id) => {
      const provider = webAuthPage.socialProviders.find((p) => p.id === id);
      if (!provider) throw new Error(id);
      return provider;
    });

  it("LINE, Google, Apple up front; everything else under More options, order kept", () => {
    const split = splitWelcomeProviders(webAuthPage.socialProviders);
    expect(split.primary.map((p) => p.id)).toEqual(["line", "google", "apple"]);
    expect(split.more.map((p) => p.id)).toEqual([
      "facebook",
      "telegram",
      "x",
      "microsoft",
      "wallet",
    ]);
  });

  it("only offers what the screen resolved (no provider is invented)", () => {
    const split = splitWelcomeProviders(byId(["apple", "facebook", "google"]));
    expect(split.primary.map((p) => p.id)).toEqual(["google", "apple"]);
    expect(split.more.map((p) => p.id)).toEqual(["facebook"]);
    expect(splitWelcomeProviders([])).toEqual({ primary: [], more: [] });
  });
});

describe("Welcome v2 auth copy is translated (TH first, VI too)", () => {
  const strings = [
    "Log in or sign up",
    "One account for cashback at every brand.",
    "Sign in to get your cashback",
    "Sign in to get cashback at {brand}",
    "or",
    "More options",
    "Fewer options",
    "Try another method",
    "Have an invite code?",
    "Close sign in",
    "Welcome back, {name}",
    "Welcome back",
    "You're in",
    "You're in. Opening the shop for you.",
    "Welcome to GoGoCash, {name}",
    "Welcome to GoGoCash",
    "You're ready to earn cashback.",
    "Set up how you get paid",
    "You can add a payout method now or when you first withdraw.",
  ];

  it.each(strings)("%s has Thai and Vietnamese", (english) => {
    expect(translateCopy(english, "th")).not.toBe(english);
    expect(translateCopy(english, "vi")).not.toBe(english);
  });

  it("reuses reviewed catalogue strings rather than new near-duplicates", () => {
    for (const english of ["Continue", "Phone number", "Close", "Language", "Start shopping"]) {
      expect(translateCopy(english, "th")).not.toBe(english);
    }
  });

  it.each([
    "Get paid back every time you shop",
    "Cashback at 10,000 brands",
    "Free to join",
    "Withdraw to your bank",
  ])("login band copy %s has Thai and Vietnamese", (english) => {
    expect(translateCopy(english, "th")).not.toBe(english);
    expect(translateCopy(english, "vi")).not.toBe(english);
  });

  it.each([
    "Welcome to GoGoCash!",
    "Enter or create an account in a few easy steps.",
    "Log in",
    "I'm new, sign me up",
    "Issue with number?",
    "By continuing, you agree to our",
    "You also confirm you are at least 20 years old.",
    "Back",
  ])("Gojek-flow copy %s has Thai and Vietnamese (owner call 2026-09-30)", (english) => {
    expect(translateCopy(english, "th")).not.toBe(english);
    expect(translateCopy(english, "vi")).not.toBe(english);
  });

  it("the legal notice keeps the 20-year threshold in every language", () => {
    for (const locale of ["th", "vi"] as const) {
      expect(translateCopy("You also confirm you are at least 20 years old.", locale)).toContain(
        "20",
      );
    }
  });

  it("the band's only figure is the owner-confirmed 10,000 brands", () => {
    expect(translateCopy("Cashback at 10,000 brands", "th")).toContain("10,000");
    expect(translateCopy("Cashback at 10,000 brands", "vi")).toContain("10.000");
  });

  it("no welcome-reward or member-count claim sneaks into the new copy (D3, D4)", () => {
    for (const english of strings) {
      expect(english).not.toMatch(/bonus|reward|฿|\d{2,}\+|brands\b.*\d/i);
    }
  });
});

describe("signup_started wiring on /login (source read; the render suite covers the phone path)", () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const screenSource = fs.readFileSync(
    path.resolve(testDir, "../screens/CustomerAuthScreen.tsx"),
    "utf8",
  );
  const socialStart = screenSource.indexOf("const handleSocialSignIn = (provider: SocialProvider) => {");
  const social = screenSource.slice(socialStart, screenSource.indexOf("if (provider.id === \"line\")", socialStart));

  it("a provider tap counts only once consent passed and a real provider will run", () => {
    const emitAt = social.indexOf("emitSignupStarted(provider.id, authIntent.sourceSection);");
    expect(emitAt).toBeGreaterThan(-1);
    // After the consent refusal return and after the fixtures-mode return.
    expect(emitAt).toBeGreaterThan(social.indexOf("setConsentErrorVisible(true);"));
    expect(emitAt).toBeGreaterThan(social.indexOf("if (!liveAuth) {"));
  });

  it("the phone path counts when the code is sent, in both live and fixtures builds", () => {
    expect(
      screenSource.split('emitSignupStarted("phone", authIntent.sourceSection);').length - 1,
    ).toBe(2);
  });
});

describe("v2 sign-in primary button (owner call 2026-09-30: white label)", () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url));
  const source = fs.readFileSync(
    path.resolve(testDir, "../screens/v2/auth/AuthPrimaryButtonV2.tsx"),
    "utf8",
  );

  function luminance(hex: string): number {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const v = parseInt(hex.slice(i, i + 2), 16) / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  it("uses the white on-primary label on the deep brand green, in both themes", () => {
    expect(source).toContain("lightColors.accentSoft");
    expect(source).toContain("colors.onPrimary;");
  });

  it("that pair clears WCAG AA (white on the bright green would be 2.08:1)", async () => {
    const { lightColors } = await import("@mobile/theme/colorPalettes");
    const ratio = 1.05 / (luminance(lightColors.accentSoft) + 0.05);
    expect(ratio).toBeGreaterThanOrEqual(4.5);
    expect(lightColors.onPrimary).toBe("#FFFFFF");
  });
});
