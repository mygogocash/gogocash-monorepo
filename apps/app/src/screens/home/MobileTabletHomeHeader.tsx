import { useState } from "react";
import { Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Globe as GlobeIcon, Search as SearchIcon } from "@mobile/theme/icons";
import { CustomerLocaleRegionSheet } from "@mobile/components/CustomerLocaleRegionSheet";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { resolveGoLinkMode } from "@mobile/config/featureFlags";
import { webLocaleRegionPanel } from "@mobile/design/webDesignParity";
import { useRegion } from "@mobile/i18n/LocaleProvider";
import { useCopy } from "@mobile/i18n/useCopy";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { motion } from "@mobile/theme/motion";
import { DetectedRegionBanner } from "./DetectedRegionBanner";
import { MyCashbackSetupNudgeBanner } from "./MyCashbackSetupNudgeBanner";
import { homeIconStrokeWidth, mobileTabletHeaderGradientStops } from "./homeAssets";
import { LinearGradientFill } from "@mobile/components/GradientFill";
import { resolveMobileTabletHomeHeaderPaddingTop } from "./homeHeaderSafeArea";
import { useHomeScreenStyles } from "./homeScreenHooks";
import { MobileTabletGoLinkBannerCollapse } from "./MobileTabletGoLinkBannerCollapse";
import { type MobileTabletHomeHeaderProps } from "./homeTypes";

export function MobileTabletHomeHeader({
  greetingName,
  homeLayout,
  isGoLinkCovered,
  onGoLinkResultHref,
  onOpenGoLinkGuideline,
  onOpenSearchPopover,
}: MobileTabletHomeHeaderProps) {
  const styles = useHomeScreenStyles();
  const { colors } = useTheme();
  const tc = useCopy();
  const { region } = useRegion();
  const insets = useSafeAreaInsets();
  const [regionSheetOpen, setRegionSheetOpen] = useState(false);
  const isTabletFrame = homeLayout.contentWidth === 768;
  const horizontalPadding = isTabletFrame ? homeLayout.contentHorizontalPadding : 16;
  const headerActionIconSize = isTabletFrame ? 24 : 20;
  const regionFlag =
    webLocaleRegionPanel.regions.find((option) => option.code === region)?.flag ?? "";
  const headerIconColor = pickThemed(colors, "#303846", "rgba(255, 255, 255, 0.92)");
  // GoLink 3-state: render the paste box unless HIDDEN; coming-soon shows it disabled.
  const goLinkMode = resolveGoLinkMode();
  const headerPaddingTop = resolveMobileTabletHomeHeaderPaddingTop(insets.top, {
    isTabletFrame,
  });

  return (
    <View
      style={[
        styles.mobileTabletHomeHeader,
        isTabletFrame ? styles.mobileTabletHomeHeaderTablet : null,
        {
          paddingHorizontal: horizontalPadding,
          paddingTop: headerPaddingTop,
        },
      ]}
    >
      {/* Painted with svg so the PHONE gets the fade too — backgroundImage was
          web-only and native fell back to the flat #009D78 beneath it. */}
      <LinearGradientFill
        direction="diagonal135"
        stops={mobileTabletHeaderGradientStops}
      />
      <View style={styles.mobileTabletHeaderTopRow}>
        <View style={styles.mobileTabletHeaderCopy}>
          <Text style={styles.mobileTabletHeaderGreeting}>
            {greetingName
              ? tc("Hi {name}!").replaceAll("{name}", greetingName)
              : tc("Hi!")}
          </Text>
          <Text style={styles.mobileTabletHeaderSubcopy}>{tc("Earn cashback with GoGoLink")}</Text>
        </View>
        <View style={styles.mobileTabletHeaderActions}>
          <MotionPressable
            accessibilityLabel={tc("Language and region")}
            accessibilityRole="button"
            onPress={() => setRegionSheetOpen(true)}
            pressScale={motion.scale.subtlePress}
            style={[
              styles.mobileTabletHeaderIconButton,
              !isTabletFrame ? styles.mobileHeaderIconButtonSmall : null,
            ]}
          >
            <GlobeIcon color={headerIconColor} size={headerActionIconSize} weight="regular" />
            {regionFlag ? (
              <Text style={styles.mobileHeaderRegionFlagBadge}>{regionFlag}</Text>
            ) : null}
          </MotionPressable>
          <MotionPressable
            accessibilityLabel={tc("Search")}
            accessibilityRole="button"
            onPress={onOpenSearchPopover}
            pressScale={motion.scale.subtlePress}
            style={[
              styles.mobileTabletHeaderIconButton,
              !isTabletFrame ? styles.mobileHeaderIconButtonSmall : null,
            ]}
          >
            <SearchIcon
              color={headerIconColor}
              size={headerActionIconSize}
              strokeWidth={homeIconStrokeWidth}
            />
          </MotionPressable>
        </View>
      </View>

      <DetectedRegionBanner onChangePress={() => setRegionSheetOpen(true)} />
      <MyCashbackSetupNudgeBanner />

      {goLinkMode !== "hidden" ? (
        <MobileTabletGoLinkBannerCollapse
          comingSoon={goLinkMode === "comingSoon"}
          isCovered={isGoLinkCovered}
          onOpenGuideline={onOpenGoLinkGuideline}
          onResultHref={onGoLinkResultHref}
        />
      ) : null}

      {regionSheetOpen ? (
        <CustomerLocaleRegionSheet onClose={() => setRegionSheetOpen(false)} />
      ) : null}
    </View>
  );
}
