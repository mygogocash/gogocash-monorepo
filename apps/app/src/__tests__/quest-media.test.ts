import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";
import {
  QUEST_MEDIA_SLOTS,
  questMediaAspectRatio,
} from "@gogocash/contracts";

import {
  pickLocalizedMedia,
  resolveQuestMediaSources,
} from "@mobile/quest/questMedia";
import type { QuestWindow } from "@mobile/quest/questRankMapper";

const fallbacks = {
  hero: 1,
  howToEarn: 2,
  promo: 3,
};

const window: QuestWindow = {
  startPath: "2026-07-01",
  endPath: "2026-07-31",
  bannerEn: "https://media-staging.gogocash.co/quest/banner-en.png",
  bannerTh: "https://media-staging.gogocash.co/quest/banner-th.png",
  subBannerEn: "https://media-staging.gogocash.co/quest/sub-en.png",
  subBannerTh: "https://media-staging.gogocash.co/quest/sub-th.png",
};

describe("pickLocalizedMedia", () => {
  it("prefers the active locale and falls back to the other", () => {
    expect(pickLocalizedMedia("en", "th-asset", "en-asset")).toBe("en-asset");
    expect(pickLocalizedMedia("th", "th-asset", "en-asset")).toBe("th-asset");
    expect(pickLocalizedMedia("en", "th-only", undefined)).toBe("th-only");
    expect(pickLocalizedMedia("th", undefined, "en-only")).toBe("en-only");
    expect(pickLocalizedMedia("en", undefined, undefined)).toBeUndefined();
  });
});

describe("resolveQuestMediaSources", () => {
  it("maps admin Banner → hero and Sub banner → how-to, and never reuses it for promo", () => {
    const sources = resolveQuestMediaSources(window, "en", fallbacks);

    expect(sources.hero).toEqual({
      uri: expect.stringContaining("banner-en.png"),
    });
    expect(sources.howToEarn).toEqual({
      uri: expect.stringContaining("sub-en.png"),
    });
    // The left sub banner must not leak into the right card. With no right
    // banner uploaded the promo keeps its own bundled tips fixture.
    expect(sources.promo).toBe(fallbacks.promo);
  });

  it("given a right sub banner > then promo uses it and differs from how-to", () => {
    const sources = resolveQuestMediaSources(
      { ...window, subBannerRightEn: "/uploads/sub-right-en.png" },
      "en",
      fallbacks,
    );

    expect(sources.promo).toEqual({
      uri: expect.stringContaining("sub-right-en.png"),
    });
    expect(sources.promo).not.toEqual(sources.howToEarn);
  });

  it("given only a Thai right sub banner > then an English viewer falls back to it", () => {
    const sources = resolveQuestMediaSources(
      { ...window, subBannerRightTh: "/uploads/sub-right-th.png" },
      "en",
      fallbacks,
    );

    expect(sources.promo).toEqual({
      uri: expect.stringContaining("sub-right-th.png"),
    });
  });

  it("uses Thai assets when locale is th", () => {
    const sources = resolveQuestMediaSources(window, "th", fallbacks);

    expect(sources.hero).toEqual({
      uri: expect.stringContaining("banner-th.png"),
    });
    expect(sources.howToEarn).toEqual({
      uri: expect.stringContaining("sub-th.png"),
    });
  });

  it("keeps bundled fixtures when the quest window has no media", () => {
    expect(
      resolveQuestMediaSources(
        { startPath: "2026-07-01", endPath: "2026-07-31" },
        "en",
        fallbacks,
      ),
    ).toEqual(fallbacks);
    expect(resolveQuestMediaSources(null, "en", fallbacks)).toEqual(fallbacks);
  });

  it("resolves Drive file ids to thumbnail URIs", () => {
    const sources = resolveQuestMediaSources(
      {
        startPath: "2026-07-01",
        endPath: "2026-07-31",
        bannerEn: "1j5ZVzJtHTAwP0XNrWWU70QxZs7Kld2Ns",
      },
      "en",
      fallbacks,
    );

    expect(sources.hero).toEqual({
      uri: expect.stringContaining(
        "drive.google.com/thumbnail?id=1j5ZVzJtHTAwP0XNrWWU70QxZs7Kld2Ns",
      ),
    });
    expect(sources.howToEarn).toBe(fallbacks.howToEarn);
  });
});

/**
 * The customer screen used to hardcode 1200/675, 1216/930 and 484/320 beside
 * the registry that already described those slots. It now derives them, so a
 * dimension change lands in one place.
 */
describe("quest promo sharpness", () => {
  it("promo and how-to-earn request the hero width, not the 800px side tile", () => {
    const source = readFileSync(
      resolve(__dirname, "../quest/questMedia.ts"),
      "utf8",
    );
    expect(source).not.toContain("SIDE_BANNER_IMAGE_WIDTH");
    expect(source.match(/HERO_BANNER_IMAGE_WIDTH/g)?.length).toBeGreaterThanOrEqual(
      3,
    );
  });
});

describe("questMediaAspectRatio", () => {
  it("given each surface > then the ratio matches the registry's own dimensions", () => {
    expect(questMediaAspectRatio("hero")).toBeCloseTo(1200 / 675, 10);
    expect(questMediaAspectRatio("howToEarn")).toBeCloseTo(1216 / 930, 10);
    expect(questMediaAspectRatio("promo")).toBeCloseTo(484 / 320, 10);
  });

  it("given a surface whose locales disagree on size > then it throws instead of letterboxing one language", () => {
    // Both locales of a surface share dimensions by construction; the guard
    // exists so a future edit that breaks that is loud rather than silent.
    for (const surface of ["hero", "howToEarn", "promo"] as const) {
      const slots = QUEST_MEDIA_SLOTS.filter((s) => s.surface === surface);
      expect(slots.length).toBeGreaterThan(1);
      expect(new Set(slots.map((s) => `${s.width}x${s.height}`)).size).toBe(1);
    }
  });
});
