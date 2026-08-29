import type { ImageSourcePropType } from "react-native";

import { resolveRemoteImageUri } from "@mobile/api/mediaUrl";
import { HERO_BANNER_IMAGE_WIDTH } from "@mobile/api/optimizedImageUrl";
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
  const bannerRef = pickLocalizedMedia(
    locale,
    window?.bannerTh,
    window?.bannerEn,
  );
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
      HERO_BANNER_IMAGE_WIDTH,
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

/**
 * Height for a quest media card of a known width.
 *
 * `measuredRatio` is the artwork's own width/height, read once it has loaded.
 * The card follows the picture rather than the slot spec — the same call the
 * admin preview makes ("Previews take their height from the image, not from
 * the slot spec", `MediaSlotInput`). Forcing artwork into the registry box and
 * cropping to fit hid off-spec uploads: a cover-shaped banner lost roughly half
 * its width and nothing said so.
 *
 * The registry ratio stays as the fallback for every case where a measurement
 * is not usable yet — before load, on a failed load, and on any value that
 * would produce NaN or Infinity — so the card holds its designed shape instead
 * of collapsing to zero and jumping when the image arrives.
 */
export function questMediaHeight(
  width: number,
  measuredRatio: number | null | undefined,
  fallbackRatio: number,
): number {
  if (!Number.isFinite(width) || width <= 0) return 0;
  const usable =
    typeof measuredRatio === "number" &&
    Number.isFinite(measuredRatio) &&
    measuredRatio > 0;
  return width / (usable ? measuredRatio : fallbackRatio);
}

/**
 * The URI behind an image source, when there is one.
 *
 * `Image.resolveAssetSource` would answer this on native but does not exist on
 * react-native-web, so it cannot be the only route — calling it there throws
 * and takes the panel down. `Image.getSize` exists on both, and it wants a URI,
 * which every non-native source already carries: remote uploads arrive as
 * `{ uri }`, and the web bundler hands bundled fixtures over as plain strings.
 *
 * A native bundled asset is an opaque number with no URI; `undefined` tells the
 * caller to measure it another way rather than guessing.
 */
export function questMediaUri(
  source: ImageSourcePropType | null | undefined,
): string | undefined {
  if (typeof source === "string") return source || undefined;
  if (Array.isArray(source)) return questMediaUri(source[0]);
  if (source && typeof source === "object" && "uri" in source) {
    const { uri } = source as { uri?: unknown };
    return typeof uri === "string" && uri ? uri : undefined;
  }
  return undefined;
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
