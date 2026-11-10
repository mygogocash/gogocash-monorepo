import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Globe as GlobeIcon, Search as SearchIcon } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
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
import { isDesignMixOn } from "@mobile/design/designMix";
import { DetectedRegionBanner } from "./DetectedRegionBanner";
import { HomeV2SearchPill } from "./HomeV2Header";
import { HomeV2QuestBadge } from "./HomeV2QuestBadge";
import { LineMiniAppStoreLaunchSection } from "@mobile/components/LineMiniAppStoreLaunchCard";
import { GoGoSpendHomeStrip } from "./GoGoSpendHomeStrip";
import { HomeHeroBanners } from "./HomeHeroBanners";
import { HomeBankHeaderTop } from "./HomeBankHeaderTop";
import {
  homeIconStrokeWidth,
  mobileTabletHeaderGradientStops,
  mobileTabletHeaderTopEdgeStops,
} from "./homeAssets";
import { LinearGradientFill } from "@mobile/components/GradientFill";
import { resolveMobileTabletHomeHeaderPaddingTop } from "./homeHeaderSafeArea";
import { useHomeScreenStyles } from "./homeScreenHooks";
import { MobileTabletGoLinkBannerCollapse } from "./MobileTabletGoLinkBannerCollapse";
import { type MobileTabletHomeHeaderProps } from "./homeTypes";

/** How far the header's green runs up past its top; a pull never stretches this far. */
const HEADER_OVERSCROLL = 1000;

/**
 * More header above the header, seen only when a pull drags the page past its
 * top: pull to refresh then shows green under the white spinner, as Quest
 * does, not a grey gap. A sibling of the header, which clips its children.
 */
function HomeHeaderOverscroll() {
  return (
    <View
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      style={{
        backgroundColor: mobileTabletHeaderGradientStops[1][1],
        bottom: "100%",
        height: HEADER_OVERSCROLL,
        left: 0,
        pointerEvents: "none",
        position: "absolute",
        right: 0,
      }}
      testID="home-header-overscroll"
    >
      <LinearGradientFill direction="toRight" stops={mobileTabletHeaderTopEdgeStops} />
    </View>
  );
}

export function MobileTabletHomeHeader(props: MobileTabletHomeHeaderProps) {
  return (
    <View>
      <HomeHeaderOverscroll />
      <MobileTabletHomeHeaderBand {...props} />
    </View>
  );
}

function MobileTabletHomeHeaderBand({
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
      {/* Local design mix: the bank-app top row (owner, 2026-10-07). */}
      {isDesignMixOn("homeBankHeader") ? (
        <HomeBankHeaderTop greetingName={greetingName} />
      ) : (
        <View style={styles.mobileTabletHeaderTopRow}>
          <View style={styles.mobileTabletHeaderCopy}>
            <Text style={styles.mobileTabletHeaderGreeting}>
              {greetingName
                ? tc("Hi {name}!").replaceAll("{name}", greetingName)
                : tc("Hi!")}
            </Text>
            <Text style={styles.mobileTabletHeaderSubcopy}>{tc("Earn cashback with GoGoCash")}</Text>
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
            {/* Local design mix: the new design's trophy replaces the search button (owner, 2026-10-07). */}
            {isDesignMixOn("homeQuestBadge") ? (
              <HomeV2QuestBadge />
            ) : (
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
            )}
          </View>
        </View>
      )}

      <DetectedRegionBanner onChangePress={() => setRegionSheetOpen(true)} />
      {/* Local design mix: the new design's search bar, under the region bar (owner, 2026-10-07). */}
      {isDesignMixOn("homeSearchBar") ? (
        // The header already spaces its rows 16 apart; -3 makes the region bar to
        // search bar gap 13, half of the first 26 (owner, 2026-10-07).
        <View style={{ flexDirection: "row", marginTop: -3 }}>
          <HomeV2SearchPill onSearch={onOpenSearchPopover} />
        </View>
      ) : null}
      <LineMiniAppStoreLaunchSection />
      <GoGoSpendHomeStrip />

      {/* Local design mix: the sheet arrow covers the main banner here, and the
          GoLink paste box leaves this area (owner, 2026-10-07). */}
      {isDesignMixOn("homeBannerCover") ? (
        <MobileTabletGoLinkBannerCollapse
          isCovered={isGoLinkCovered}
          onOpenGuideline={onOpenGoLinkGuideline}
          onResultHref={onGoLinkResultHref}
        >
          <HomeHeroBanners homeLayout={homeLayout} part="main" />
        </MobileTabletGoLinkBannerCollapse>
      ) : goLinkMode !== "hidden" ? (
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
