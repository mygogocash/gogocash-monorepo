import { useState } from "react";
import { Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Globe as GlobeIcon, Search as SearchIcon } from "@mobile/theme/icons";
import { CustomerLocaleRegionSheet } from "@mobile/components/CustomerLocaleRegionSheet";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { useMarketGoLinkMode } from "@mobile/navigation/appChrome";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { resolveRegionPickerOption } from "@mobile/i18n/regionPickerOptions";
import { useRegionPickerOptions } from "@mobile/i18n/useRegionPickerOptions";
import { useCopy } from "@mobile/i18n/useCopy";
import { pickThemed } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { motion } from "@mobile/theme/motion";
import { DetectedRegionBanner } from "./DetectedRegionBanner";
import { LineMiniAppStoreLaunchSection } from "@mobile/components/LineMiniAppStoreLaunchCard";
import { GoGoSpendHomeStrip } from "./GoGoSpendHomeStrip";
import { MyCashbackSetupNudgeBanner } from "./MyCashbackSetupNudgeBanner";
import { homeIconStrokeWidth, mobileTabletHeaderGradientStops } from "./homeAssets";
import { LinearGradientFill } from "@mobile/components/GradientFill";
import { resolveMobileTabletHomeHeaderPaddingTop } from "./homeHeaderSafeArea";
import { useHomeScreenStyles } from "./homeScreenHooks";
import { HomePrimaryShopCta } from "./HomePrimaryShopCta";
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
  const catalogCountry = useCatalogCountry();
  const { options: regionOptions } = useRegionPickerOptions();
  const insets = useSafeAreaInsets();
  const [regionSheetOpen, setRegionSheetOpen] = useState(false);
  const isTabletFrame = homeLayout.contentWidth === 768;
  const horizontalPadding = isTabletFrame ? homeLayout.contentHorizontalPadding : 16;
  const headerActionIconSize = isTabletFrame ? 24 : 20;
  const regionFlag =
    resolveRegionPickerOption(regionOptions, catalogCountry)?.flag ?? "";
  const headerIconColor = pickThemed(colors, "#303846", "rgba(255, 255, 255, 0.92)");
  // GoLink 3-state: render the paste box unless HIDDEN; coming-soon shows it disabled.
  const goLinkMode = useMarketGoLinkMode();
  const headerPaddingTop = resolveMobileTabletHomeHeaderPaddingTop(insets.top, {
    isTabletFrame,
  });
  const [fillSize, setFillSize] = useState<{ height: number; width: number } | null>(
    null,
  );

  return (
    <View
      onLayout={(event) => {
        const { height, width } = event.nativeEvent.layout;
        if (width <= 0 || height <= 0) {
          return;
        }
        setFillSize((prev) =>
          prev && prev.width === width && prev.height === height
            ? prev
            : { height, width },
        );
      }}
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
          web-only and native fell back to the flat #009D78 beneath it.
          Numeric onLayout size (not a stale 100%) so the fade still covers
          after GoLink height changes; 1.2 overscan hides the mint fallback. */}
      <LinearGradientFill
        key={fillSize ? `${fillSize.width}x${fillSize.height}` : "pending"}
        direction="diagonal135"
        heightScale={1.2}
        size={fillSize ?? undefined}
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
      <LineMiniAppStoreLaunchSection />
      <MyCashbackSetupNudgeBanner />
      <GoGoSpendHomeStrip />

      <HomePrimaryShopCta variant="onHero" />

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
