import { useEffect, useState } from "react";
import { Image, type ImageSourcePropType } from "react-native";

import { questMediaUri } from "@mobile/quest/questMedia";

/**
 * The aspect ratio of the artwork actually loaded, or `null` until it is known.
 *
 * Both sub banners are CARDS that size to their own picture rather than to the
 * slot spec. Forcing artwork into the registry box and cropping to fit hid
 * off-spec uploads: a cover-shaped banner lost roughly half its width and
 * nothing said so.
 *
 * `null` is the honest answer before a measurement lands and if one never
 * does. Callers pair it with `questMediaHeight`, which holds the slot ratio as
 * the fallback, so a card keeps its designed shape instead of collapsing to
 * zero and jumping when the image arrives.
 *
 * Lived inline on the promo card first. Extracted when the how-to-earn card
 * needed the same treatment — forty lines of measurement logic copied into a
 * second component is how the two quietly stop behaving the same way.
 */
export function useMeasuredImageRatio(
  source: ImageSourcePropType | null | undefined,
): number | null {
  const [ratio, setRatio] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Dropped up front: holding the previous image's height while the next one
    // loads makes the layout jump twice instead of once.
    setRatio(null);
    if (!source) return;

    // Native only: bundled assets carry their dimensions and answer instantly.
    // react-native-web has no `resolveAssetSource` at all, so this is a probe,
    // not a call we can assume lands.
    const resolveAssetSource = (
      Image as unknown as {
        resolveAssetSource?: (source: ImageSourcePropType) => {
          uri?: string;
          width?: number;
          height?: number;
        } | null;
      }
    ).resolveAssetSource;
    const resolved =
      typeof resolveAssetSource === "function"
        ? resolveAssetSource(source)
        : null;
    if (resolved?.width && resolved?.height) {
      setRatio(resolved.width / resolved.height);
      return;
    }

    const uri = resolved?.uri ?? questMediaUri(source);
    if (!uri) return;
    Image.getSize(
      uri,
      (width, height) => {
        if (!cancelled && height > 0) setRatio(width / height);
      },
      // A failed measure is not an error state: the card keeps the slot ratio
      // and the image still renders.
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [source]);

  return ratio;
}
