import { type ReactNode } from "react";
import {
  Linking,
  StyleSheet,
  type StyleProp,
  View,
  type ViewStyle,
} from "react-native";
import { safeHttpsUrl } from "@mobile/api/safeHttpUrl";
import { type HomeHeroBanner } from "@mobile/account/homeBannerResource";
import { BrandDetailLink } from "@mobile/components/BrandDetailLink";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { trackPromotionSelect } from "@mobile/analytics/events";
import { motion } from "@mobile/theme/motion";

/**
 * #1412 — an admin-picked in-app destination must stay inside the app.
 *
 * Every banner used to render as an expo-router `Link`, which is right for a
 * relative route and wrong for an absolute URL: the GoGoQuest banner was
 * configured as `https://app.gogocash.co/quest`, so tapping it handed the member
 * to their phone browser to look at a page the app already has — web nav, no
 * session feel, and a back button to get home.
 *
 * `external` keeps that behaviour, because for a genuine partner URL leaving the
 * app IS correct. `app` resolves to a real route and pushes it in place.
 */
export function HeroBannerLink({
  banner,
  children,
  style,
}: {
  banner: HomeHeroBanner;
  children: ReactNode;
  style: StyleProp<ViewStyle>;
}) {
  const track = () =>
    trackPromotionSelect(null, {
      promotionId: banner.id,
      promotionName: banner.id,
      creativeSlot: banner.placement,
      destination: banner.href,
    });

  /*
   * Only an absolute URL ever needed the browser. A relative href — every
   * bundled fixture, and every resolved `app` destination — already routed
   * in-app through Link, so this narrows behaviour rather than changing it
   * broadly.
   */
  const isAbsoluteUrl = /^https?:\/\//i.test(banner.href);

  if (banner.linkKind !== "app" && isAbsoluteUrl) {
    // Partner pages open over https; a URL carrying credentials opens nothing.
    const externalHref = safeHttpsUrl(banner.href);
    if (!externalHref) {
      return <View style={StyleSheet.flatten(style)}>{children}</View>;
    }
    return (
      <MotionPressable
        accessibilityRole="link"
        onPress={() => {
          track();
          void Linking.openURL(externalHref);
        }}
        pressScale={motion.scale.subtlePress}
        style={StyleSheet.flatten(style)}
      >
        {children}
      </MotionPressable>
    );
  }

  return (
    <BrandDetailLink
      href={banner.href as never}
      onPress={track}
      sourceSection="home"
    >
      <MotionPressable
        pressScale={motion.scale.subtlePress}
        style={StyleSheet.flatten(style)}
      >
        {children}
      </MotionPressable>
    </BrandDetailLink>
  );
}
