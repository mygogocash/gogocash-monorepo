import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { socialLinkFailureCopy } from "@mobile/account/socialLinkOutcome";
import { translateCopy } from "@mobile/i18n/messages";

// Founder (2026-07-12): tc()-wrapped strings whose English is not a catalog value
// fall back silently to English. Social linking ships a whole new set of states,
// so every one of them is pinned here — including the LINE callback's link-intent
// copy, which is authored in the screen and easy to add without a catalog entry.

const read = (rel: string) => readFileSync(resolve(__dirname, "..", rel), "utf8");

function expectTranslatedToThai(strings: readonly string[]): void {
  expect(strings.filter((value) => translateCopy(value, "th") === value)).toEqual([]);
}

describe("social account linking — copy coverage", () => {
  it("failure copy > given every failure code > then each resolves to Thai", () => {
    const values = Object.values(socialLinkFailureCopy);
    // Guards against a code being added to the union without copy for it.
    expect(values).toHaveLength(14);
    expectTranslatedToThai(values);
  });

  it("row + toast copy > given the Profile social section > then each resolves to Thai", () => {
    expectTranslatedToThai([
      "Link",
      "Linked",
      "Unlink",
      "Linking…",
      "Unlinking…",
      "Account linked.",
      "Account unlinked.",
      "Link your accounts for one-click sign-in",
    ]);
  });

  it("LINE link callback copy > given intent=link states > then each resolves to Thai", () => {
    expectTranslatedToThai([
      "Linking your LINE account",
      "Attaching your LINE account to your GoGoCash profile.",
      "LINE account linked",
      "Your LINE account is linked. Redirecting now.",
      "Could not link LINE",
      "We couldn't link your LINE account. Please try again from your profile.",
      "Something went wrong. Please try again from your profile.",
      "LINE linking expired",
      "Your LINE session expired. Start linking again from your profile.",
      "Back to profile",
    ]);
  });

  it("LINE callback screen > given the link branch > then it uses the catalog strings verbatim", () => {
    const screen = read("screens/CustomerLineAuthCallbackScreen.tsx");
    // A reworded literal here would render English under a Thai locale, which is
    // exactly the failure mode this suite exists for.
    expect(screen).toContain('title: "LINE account linked"');
    expect(screen).toContain('tc("Back to profile")');
  });
});
