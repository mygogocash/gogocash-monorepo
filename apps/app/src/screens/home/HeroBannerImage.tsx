import { Platform, type ImageStyle, type StyleProp } from "react-native";
import { Image, type ImageErrorEventData, type ImageLoadEventData } from "expo-image";

import { type HomeHeroBanner } from "@mobile/account/homeBannerResource";
import {
  HOME_HERO_BANNER_CONTENT_FIT,
} from "@mobile/lib/heroBannerImage";
import { resolveHeroBannerImageSource } from "./homeHelpers";

export function HeroBannerImage({
  banner,
  onError,
  onLoad,
  style,
}: {
  banner: HomeHeroBanner;
  /** The image could not be fetched or decoded (the v2 carousel drops the slide). */
  onError?: (event: ImageErrorEventData) => void;
  /** The image decoded; `source` carries its pixel size. */
  onLoad?: (event: ImageLoadEventData) => void;
  style: StyleProp<ImageStyle>;
}) {
  const source = resolveHeroBannerImageSource(banner);

  return (
    <Image
      accessibilityLabel={`${banner.id} promotion banner`}
      allowDownscaling={false}
      cachePolicy="memory-disk"
      contentFit={HOME_HERO_BANNER_CONTENT_FIT}
      contentPosition="center"
      loading={Platform.OS === "web" ? "eager" : undefined}
      onError={onError}
      onLoad={onLoad}
      placeholderContentFit={HOME_HERO_BANNER_CONTENT_FIT}
      priority="high"
      recyclingKey={banner.imageUri ?? banner.asset ?? banner.id}
      source={source}
      style={style}
    />
  );
}
