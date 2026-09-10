import { describe, expect, it } from "vitest";

import { SUPPORTED_LOCALES } from "@mobile/i18n/locales";
import { translateCopy } from "@mobile/i18n/messages";
import {
  LIVE_ACTIVITY_DAY_MANY,
  LIVE_ACTIVITY_DAY_ONE,
  LIVE_ACTIVITY_ENGLISH_STRINGS,
  LIVE_ACTIVITY_STEP_CONFIRM,
  LIVE_ACTIVITY_STEP_PURCHASE,
  LIVE_ACTIVITY_STEP_TRACKING,
} from "@mobile/liveactivity/clickoutLiveActivityCopy";
import { buildClickoutLiveActivityProps } from "@mobile/liveactivity/clickoutSession";

const TRANSLATED_LOCALES = ["th", "vi"] as const;

const baseInput = {
  brandId: "shopee-th",
  brandName: "Shopee",
  openMethod: "external",
  platformOS: "ios",
  enabled: true,
} as const;

describe("live activity copy > catalog coverage", () => {
  it.each(TRANSLATED_LOCALES)(
    "given %s > then every widget string is translated, not silently left English",
    (locale) => {
      for (const english of LIVE_ACTIVITY_ENGLISH_STRINGS) {
        const translated = translateCopy(english, locale);
        expect(
          translated,
          `"${english}" has no ${locale} translation — translateCopy falls back to English silently`,
        ).not.toBe(english);
      }
    },
  );

  it.each(TRANSLATED_LOCALES)(
    "given %s > then the reused step labels resolve without new catalog debt",
    (locale) => {
      for (const english of [
        LIVE_ACTIVITY_STEP_PURCHASE,
        LIVE_ACTIVITY_STEP_TRACKING,
        LIVE_ACTIVITY_STEP_CONFIRM,
      ]) {
        expect(translateCopy(english, locale)).not.toBe(english);
      }
    },
  );

  it("given th and vi > then the day phrases are identical in both forms, because neither language inflects", () => {
    // English needs "1 day" vs "{n} days"; Thai and Vietnamese do not. Pinning
    // the identity stops a future author "fixing" the duplication and inventing
    // a plural form that does not exist in those languages.
    for (const locale of TRANSLATED_LOCALES) {
      const one = translateCopy(LIVE_ACTIVITY_DAY_ONE, locale);
      const many = translateCopy(LIVE_ACTIVITY_DAY_MANY, locale, { n: 1 });
      expect(many).toBe(one);
    }
  });

  it("given each new English string > then it resolves to our overlay entry, not a shadowing web-catalog key", () => {
    // EN_VALUE_TO_KEY is built web-catalog-first and is first-key-wins, so an
    // English value duplicated in packages/i18n/messages/en.json would resolve
    // to THAT key and silently shadow the overlay translation.
    for (const english of LIVE_ACTIVITY_ENGLISH_STRINGS) {
      expect(translateCopy(english, "en")).toBe(english);
      for (const locale of TRANSLATED_LOCALES) {
        expect(translateCopy(english, locale)).not.toBe(english);
      }
    }
  });
});

describe("live activity copy > the 30-day invariant", () => {
  it.each(SUPPORTED_LOCALES)(
    "given %s and both card states > then the tracking day count is printed on the card",
    (locale) => {
      for (const state of ["active", "done"] as const) {
        const props = buildClickoutLiveActivityProps(
          { ...baseInput, locale },
          state,
        );
        expect(props).not.toBeNull();
        expect(
          props!.body,
          `${locale}/${state} body must carry the real timescale`,
        ).toContain("30");
      }
    },
  );

  it.each(SUPPORTED_LOCALES)(
    "given %s > then no card state claims tracking is presently running",
    (locale) => {
      // A present-tense status is a claim that ENDS when the card disappears.
      // Real attribution is 30 days; the card lives hours. Past tense about the
      // LINK is the only phrasing a vanishing card cannot contradict.
      for (const state of ["active", "done"] as const) {
        const props = buildClickoutLiveActivityProps(
          { ...baseInput, locale },
          state,
        );
        const text = `${props!.headline} ${props!.body}`;
        expect(text).not.toMatch(/tracking (is )?(active|live|on|now|running)/i);
        expect(text).not.toMatch(/now tracking/i);
        expect(text).not.toContain("กำลังติดตาม");
        expect(text).not.toContain("đang theo dõi");
      }
    },
  );

  it.each(SUPPORTED_LOCALES)(
    "given %s > then no slot instructs a tap, because the Dynamic Island cannot honour one",
    (locale) => {
      // expo/expo#47872: tapping the Dynamic Island opens the app but drops the
      // deep link. Promising a tap destination would break on every Island tap,
      // so we promise nothing and the tap stays an undocumented convenience.
      for (const state of ["active", "done"] as const) {
        const props = buildClickoutLiveActivityProps(
          { ...baseInput, locale },
          state,
        );
        const text = Object.values(props!).join(" ");
        expect(text).not.toMatch(/\btap\b/i);
        expect(text).not.toContain("แตะ");
        expect(text).not.toContain("nhấn");
      }
    },
  );

  it.each(SUPPORTED_LOCALES)(
    "given %s > then the active and done headlines open with the same clause",
    (locale) => {
      // The active -> done transition must not read as a status change.
      const active = buildClickoutLiveActivityProps(
        { ...baseInput, locale },
        "active",
      )!;
      const done = buildClickoutLiveActivityProps(
        { ...baseInput, locale },
        "done",
      )!;
      expect(done.headline.startsWith(active.headline)).toBe(true);
    },
  );

  it("given any state > then the content state carries no timestamp a countdown could be built from", () => {
    // No time value in the props means a timer is not merely discouraged, it is
    // unrenderable. A ticking clock is the strongest possible cue that cashback
    // stops when the clock does.
    const props = buildClickoutLiveActivityProps(
      { ...baseInput, locale: "en" },
      "active",
    )!;
    for (const banned of ["startedAt", "endsAt", "deadline", "expiresAt"]) {
      expect(Object.keys(props)).not.toContain(banned);
    }
    expect(JSON.stringify(props)).not.toMatch(/\d{13}/);
  });
});

describe("live activity copy > interpolation", () => {
  it("given a non-default tracking window > then the real number is rendered, not a literal token", () => {
    const props = buildClickoutLiveActivityProps(
      { ...baseInput, locale: "en", trackingDays: 7 },
      "active",
    )!;
    expect(props.body).toContain("7 days");
    expect(props.body).not.toContain("{window}");
    expect(props.body).not.toContain("{n}");
  });

  it("given a one-day window > then English uses the singular form", () => {
    const props = buildClickoutLiveActivityProps(
      { ...baseInput, locale: "en", trackingDays: 1 },
      "active",
    )!;
    expect(props.body).toContain("1 day");
    expect(props.body).not.toContain("1 days");
  });

  it("given a rate > then the chip renders it with no leftover token", () => {
    const props = buildClickoutLiveActivityProps(
      { ...baseInput, locale: "en", cashbackRate: "5%" },
      "active",
    )!;
    expect(props.rateLabel).toBe("Up to 5%");
  });

  it("given no rate > then the chip is empty rather than showing a bare token", () => {
    const props = buildClickoutLiveActivityProps(
      { ...baseInput, locale: "en" },
      "active",
    )!;
    expect(props.rateLabel).toBe("");
  });
});
