import { Image } from "expo-image";
import { useState } from "react";
import { View } from "react-native";

import { resolveOfferMediaUrl } from "@mobile/api/mediaUrl";
import { getMobileEnv } from "@mobile/config/env";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { useGuide } from "@mobile/design/guide/useGuide";

/**
 * A shop's round brand mark: renders the resolved offer logo on a neutral card
 * background when present, falling back to the shop's first letter on Tint if
 * the logo is missing or fails to load (knowledge/cashback/logo-resolution.md).
 */
export function GoGoTrackShopMark({
  logoUrl,
  mark,
  name,
  ring = false,
  size,
}: {
  logoUrl?: string | null;
  mark: string;
  name?: string;
  ring?: boolean;
  size: 32 | 36 | 40 | 48;
}) {
  const g = useGuide();
  const resolvedUri = resolveOfferMediaUrl(logoUrl, getMobileEnv().apiUrl, {
    width: size * 2,
  });
  const [failedUri, setFailedUri] = useState<string | null>(null);

  const showImage = Boolean(resolvedUri) && failedUri !== resolvedUri;
  const radius = size / 2;

  return (
    <View
      style={{
        alignItems: "center",
        backgroundColor: showImage ? g.card : g.tint,
        borderColor: ring ? g.card : showImage ? g.line : g.card,
        borderRadius: GUIDE_ROUND,
        borderWidth: ring ? 2 : showImage ? 1 : 0,
        height: size,
        justifyContent: "center",
        overflow: "hidden",
        width: size,
      }}
    >
      {showImage ? (
        <Image
          accessibilityLabel={name ? `${name} logo` : undefined}
          cachePolicy="memory-disk"
          contentFit="contain"
          onError={() => setFailedUri(resolvedUri ?? null)}
          recyclingKey={resolvedUri}
          source={{ uri: resolvedUri }}
          style={{
            borderRadius: radius,
            // Percent sizing (not absoluteFill): expo-image on Android new arch
            // can collapse to 0x0 with absolute-fill alone.
            height: "100%",
            width: "100%",
          }}
        />
      ) : (
        <GText
          bold
          color={g.greenText}
          size={size === 48 ? 16 : size === 40 ? 14 : 12}
        >
          {mark}
        </GText>
      )}
    </View>
  );
}
