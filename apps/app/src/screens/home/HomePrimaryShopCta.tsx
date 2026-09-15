import { Link } from "expo-router";
import { StyleSheet } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import {
  HOME_PRIMARY_CTA_HREF,
  HOME_PRIMARY_CTA_LABEL,
  HOME_PRIMARY_CTA_TEST_ID,
} from "@mobile/features/homePrimaryCta";
import { useCopy } from "@mobile/i18n/useCopy";
import { motion } from "@mobile/theme/motion";
import { Text } from "@mobile/theme/AppText";

import { useHomeScreenStyles } from "./homeScreenHooks";

export function HomePrimaryShopCta({
  variant = "default",
}: {
  readonly variant?: "default" | "onHero";
}) {
  const styles = useHomeScreenStyles();
  const tc = useCopy();
  const label = tc(HOME_PRIMARY_CTA_LABEL);
  const onHero = variant === "onHero";

  return (
    <Link asChild href={HOME_PRIMARY_CTA_HREF as never}>
      <MotionPressable
        accessibilityLabel={label}
        accessibilityRole="link"
        pressScale={motion.scale.press}
        style={StyleSheet.flatten([styles.homePrimaryShopCta, onHero ? styles.homePrimaryShopCtaOnHero : null])}
        testID={HOME_PRIMARY_CTA_TEST_ID}
      >
        <Text
          ellipsizeMode="tail"
          numberOfLines={2}
          style={StyleSheet.flatten([
            styles.homePrimaryShopCtaText,
            onHero ? styles.homePrimaryShopCtaTextOnHero : null,
          ])}
        >
          {label}
        </Text>
      </MotionPressable>
    </Link>
  );
}
