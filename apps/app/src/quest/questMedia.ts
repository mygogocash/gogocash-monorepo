import type { ImageSourcePropType } from "react-native";

import { resolveRemoteImageUri } from "@mobile/api/mediaUrl";
import {
  HERO_BANNER_IMAGE_WIDTH,
  SIDE_BANNER_IMAGE_WIDTH,
} from "@mobile/api/optimizedImageUrl";
import type { QuestWindow } from "@mobile/quest/questRankMapper";

export type QuestMediaFallbacks = {
  hero: ImageSourcePropType;
  howToEarn: ImageSourcePropType;
  promo: ImageSourcePropType;
};

export type QuestMediaSources = QuestMediaFallbacks;

/**
 * Admin exposes one upload role per customer surface:
 *   hero      ← banner_{locale}
 *   howToEarn ← sub_banner_{locale}
 *   promo     ← sub_banner_right_{locale}
 *
 * The right-hand promo card used to reuse `sub_banner_{locale}`, which made
 * both cards render the same artwork once any sub banner was uploaded. It has
 * its own role now, and callers hide the promo card when nothing resolves —
 * showing the same image twice is worse than showing one card.
 *
 * Missing/unresolved remote refs keep the bundled PNG fixtures so design and
 * offline builds still render.
 */
export function resolveQuestMediaSources(
  window: QuestWindow | null | undefined,
  locale: string,
  fallbacks: QuestMediaFallbacks,
  apiBaseUrl?: string,
): QuestMediaSources {
  const bannerRef = pickLocalizedMedia(locale, window?.bannerTh, window?.bannerEn);
  const subBannerRef = pickLocalizedMedia(
    locale,
    window?.subBannerTh,
    window?.subBannerEn,
  );
  const subBannerRightRef = pickLocalizedMedia(
    locale,
    window?.subBannerRightTh,
    window?.subBannerRightEn,
  );

  return {
    hero: toImageSource(
      bannerRef,
      fallbacks.hero,
      apiBaseUrl,
      HERO_BANNER_IMAGE_WIDTH,
    ),
    howToEarn: toImageSource(
      subBannerRef,
      fallbacks.howToEarn,
      apiBaseUrl,
      HERO_BANNER_IMAGE_WIDTH,
    ),
    promo: toImageSource(
      subBannerRightRef,
      fallbacks.promo,
      apiBaseUrl,
      SIDE_BANNER_IMAGE_WIDTH,
    ),
  };
}

/** Prefer the active locale asset, then fall back to the other locale. */
export function pickLocalizedMedia(
  locale: string,
  th?: string,
  en?: string,
): string | undefined {
  const primary = locale === "th" ? th : en;
  const secondary = locale === "th" ? en : th;
  return firstNonEmpty(primary, secondary);
}

function firstNonEmpty(
  ...values: Array<string | undefined>
): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

function toImageSource(
  ref: string | undefined,
  fallback: ImageSourcePropType,
  apiBaseUrl: string | undefined,
  width: number,
): ImageSourcePropType {
  const uri = resolveRemoteImageUri(ref, apiBaseUrl, { width });
  return uri ? { uri } : fallback;
}
