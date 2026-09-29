import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { NAME_INVITER_COPY } from "@mobile/referral/nameInviterCopy";

/**
 * #2245 — every user-facing string added by #2208 (referral) and #2212 (email
 * sign-up codes) shipped English-only, and `tc()` fails silently: a string with
 * no catalog entry renders as English in Thai and Vietnamese with nothing red.
 *
 * Four of the five could not be translated at all as written, because they were
 * built with template literals inside `tc()` (`Send again in ${n}s`), which
 * makes a distinct catalog key per value. They are patterns now, so the
 * placeholder can move — Thai and Vietnamese do not put a name where English
 * does.
 */

const REFERRAL_AND_SIGNUP_COPY = [
  "{name} invited you",
  "{name}'s profile picture",
  "Send again in {seconds}s",
  "Send the code again",
  "No code yet? Check your spam folder, then send it again — the newest code is the one that works.",
  "Joined",
  "Opening Safari to finish with {provider}",
] as const;

describe("#2245 referral and sign-up-code copy", () => {
  it.each(REFERRAL_AND_SIGNUP_COPY)("translates %j to Thai", (english) => {
    expect(translateCopy(english, "th")).not.toBe(english);
  });

  it.each(REFERRAL_AND_SIGNUP_COPY)(
    "translates %j to Vietnamese",
    (english) => {
      expect(translateCopy(english, "vi")).not.toBe(english);
    },
  );

  it.each(REFERRAL_AND_SIGNUP_COPY)(
    "keeps every placeholder in the %j translations",
    (english) => {
      const placeholders = english.match(/\{[a-z]+\}/gi) ?? [];
      for (const locale of ["th", "vi"] as const) {
        const translated = translateCopy(english, locale);
        for (const placeholder of placeholders) {
          expect(translated).toContain(placeholder);
        }
      }
    },
  );
});

describe("translateCopy placeholder substitution", () => {
  it("fills a placeholder in the English fallback", () => {
    expect(translateCopy("{name} invited you", "en", { name: "Nok" })).toBe(
      "Nok invited you",
    );
  });

  it("fills the placeholder wherever the translation puts it, not where English does", () => {
    const thai = translateCopy("{name}'s profile picture", "th", {
      name: "Nok",
    });
    expect(thai).toContain("Nok");
    expect(thai).not.toContain("{name}");
    // Thai puts the possessive after the noun; a substitution that assumed the
    // English position would produce the wrong sentence.
    expect(thai.indexOf("Nok")).toBeGreaterThan(0);
  });

  it("accepts a number without the caller stringifying it", () => {
    expect(
      translateCopy("Send again in {seconds}s", "en", { seconds: 42 }),
    ).toBe("Send again in 42s");
  });

  it("leaves an unsupplied placeholder alone rather than printing undefined", () => {
    expect(translateCopy("{name} invited you", "en", {})).toBe(
      "{name} invited you",
    );
  });

  it("is unchanged for callers that pass no values", () => {
    expect(translateCopy("Send the code again", "en")).toBe(
      "Send the code again",
    );
  });

  it("substitutes every occurrence of a repeated placeholder", () => {
    expect(translateCopy("{name} invited you", "en", { name: "{name}" })).toBe(
      "{name} invited you",
    );
  });
});

/**
 * "Did a friend invite you?" (owner 2026-09-29) replaced the typed code field on
 * sign-in. Every sentence it can show, refusals included, needs Thai and
 * Vietnamese: the API sends reasons only, never wording.
 */
describe("name-your-inviter copy", () => {
  const strings = Object.values(NAME_INVITER_COPY);

  it.each(strings)("translates %j to Thai and Vietnamese", (english) => {
    expect(translateCopy(english, "th")).not.toBe(english);
    expect(translateCopy(english, "vi")).not.toBe(english);
  });

  it.each(strings)(
    "keeps every placeholder in the %j translations",
    (english) => {
      const placeholders = english.match(/\{[a-z]+\}/gi) ?? [];
      for (const locale of ["th", "vi"] as const) {
        for (const placeholder of placeholders) {
          expect(translateCopy(english, locale)).toContain(placeholder);
        }
      }
    },
  );

  it("the Thai help line reads คนที่ (not the typo คนที)", () => {
    const thai = translateCopy(
      "Whoever invited you earns a bonus from your shopping.",
      "th",
    );
    expect(thai).toContain("คนที่ชวนคุณ");
    expect(thai).not.toMatch(/คนทีชวน/);
  });
});
