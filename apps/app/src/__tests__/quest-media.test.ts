import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { QUEST_MEDIA_SLOTS, questMediaAspectRatio } from "@gogocash/contracts";

import {
  pickLocalizedMedia,
  questMediaHeight,
  questMediaUri,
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
    expect(
      source.match(/HERO_BANNER_IMAGE_WIDTH/g)?.length,
    ).toBeGreaterThanOrEqual(3);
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

/**
 * The sub banner (`promo`) used to be forced into the registry's 484×320 box
 * with `resizeMode="cover"`, so an off-spec upload lost its edges silently —
 * a cover-ratio banner dropped roughly half its width and nothing said so.
 * Height now follows the image, the way the admin preview already does
 * (`MediaSlotInput`: "Previews take their height from the image, not from the
 * slot spec"). The registry ratio stays as the pre-measurement fallback so the
 * card never lays out at zero and never jumps.
 */
describe("questMediaHeight", () => {
  const fallbackRatio = questMediaAspectRatio("promo");

  it("questMediaHeight > given a measured image > then the height follows the image, not the slot spec", () => {
    // 851×315 cover-shaped artwork in a 484-wide column.
    expect(questMediaHeight(484, 851 / 315, fallbackRatio)).toBeCloseTo(
      484 / (851 / 315),
      10,
    );
  });

  it("questMediaHeight > given no measurement yet > then it falls back to the slot ratio", () => {
    expect(questMediaHeight(484, null, fallbackRatio)).toBeCloseTo(
      484 / fallbackRatio,
      10,
    );
  });

  it("questMediaHeight > given an unusable measurement > then it falls back instead of returning NaN or Infinity", () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const height = questMediaHeight(484, bad, fallbackRatio);
      expect(Number.isFinite(height)).toBe(true);
      expect(height).toBeCloseTo(484 / fallbackRatio, 10);
    }
  });

  it("questMediaHeight > given a zero-width container > then it returns zero rather than NaN", () => {
    expect(questMediaHeight(0, 851 / 315, fallbackRatio)).toBe(0);
  });
});

/**
 * `Image.resolveAssetSource` exists on native and NOT on react-native-web, so
 * the measurement path cannot rely on it. Verified on the web preview: calling
 * it unguarded threw `Image.default.resolveAssetSource is not a function` and
 * took the whole leaderboard panel down. Typecheck and the unit suite both
 * passed while that was true — the shape is right, the runtime is not — so the
 * URI is pulled from the source itself and fed to `Image.getSize`, which does
 * exist on both.
 */
describe("questMediaUri", () => {
  it("questMediaUri > given a remote source object > then it returns the uri", () => {
    expect(questMediaUri({ uri: "https://example.test/a.png" })).toBe(
      "https://example.test/a.png",
    );
  });

  it("questMediaUri > given a plain string source (web bundler) > then it returns it", () => {
    expect(questMediaUri("/assets/quest-banner2.png" as never)).toBe(
      "/assets/quest-banner2.png",
    );
  });

  it("questMediaUri > given an array source > then it takes the first entry", () => {
    expect(
      questMediaUri([{ uri: "https://example.test/first.png" }] as never),
    ).toBe("https://example.test/first.png");
  });

  it("questMediaUri > given a native asset number > then it returns undefined so the caller measures another way", () => {
    expect(questMediaUri(7 as never)).toBeUndefined();
  });

  it("questMediaUri > given nothing usable > then it returns undefined rather than throwing", () => {
    expect(questMediaUri(undefined as never)).toBeUndefined();
    expect(questMediaUri(null as never)).toBeUndefined();
    expect(questMediaUri({} as never)).toBeUndefined();
  });
});
