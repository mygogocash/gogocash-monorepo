import { useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type View as RNView,
} from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { sessionMembershipMarket } from "@mobile/i18n/regionCatalogFilter";
import { webLocaleRegionPanel } from "@mobile/design/webDesignParity";
import { Globe } from "@mobile/theme/icons";
import { resolveLocaleGlobeColor } from "@mobile/theme/localeGlobeColor";
import { motion } from "@mobile/theme/motion";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { getThemeSurfaces, type ThemeSurfaces } from "@mobile/theme/themeSurfaces";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, typography } from "@mobile/theme/tokens";

type CustomerLocaleRegionControlProps = {
  readonly onExpandedChange?: (expanded: boolean) => void;
};

function useLocaleRegionControlStyles() {
  const { colors, resolved } = useTheme();
  const surfaces = getThemeSurfaces(colors, resolved);
  return useThemedStyles((palette) => createLocaleRegionControlStyles(palette, surfaces));
}

export function CustomerLocaleRegionControl({
  onExpandedChange,
}: CustomerLocaleRegionControlProps) {
  const { colors } = useTheme();
  const styles = useLocaleRegionControlStyles();
  const [localePanelOpen, setLocalePanelOpen] = useState(false);
  const [localePanelMounted, setLocalePanelMounted] = useState(false);
  const { locale, region, setLocale, setRegion } = useLocale();
  const membershipMarket = sessionMembershipMarket(useMobileSessionSnapshot());
  const lockShoppingCountry = Boolean(membershipMarket);
  const localePanelProgress = useMemo(() => new Animated.Value(0), []);
  const rootRef = useRef<RNView>(null);

  useEffect(() => {
    onExpandedChange?.(localePanelOpen || localePanelMounted);
  }, [localePanelMounted, localePanelOpen, onExpandedChange]);

  // Dismiss on outside click or Escape (web). Native keeps the globe toggle.
  // Mirrors CustomerProfileNav / auth country menu: capture-phase pointerdown so
  // the panel closes before the outside click lands on another control.
  useEffect(() => {
    if (!localePanelOpen || typeof document === "undefined") {
      return undefined;
    }

    const onPointerDown = (event: Event) => {
      const root = rootRef.current as unknown as HTMLElement | null;
      const target = event.target;
      if (
        root &&
        target instanceof Node &&
        !root.contains(target)
      ) {
        setLocalePanelOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setLocalePanelOpen(false);
      }
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [localePanelOpen]);

  useEffect(() => {
    localePanelProgress.stopAnimation();

    if (localePanelOpen) {
      setLocalePanelMounted(true);
      Animated.timing(localePanelProgress, {
        duration: motion.duration.base,
        easing: motion.easing.out,
        toValue: 1,
        useNativeDriver: motion.useNativeDriver,
      }).start();

      return () => localePanelProgress.stopAnimation();
    }

    if (localePanelMounted) {
      Animated.timing(localePanelProgress, {
        duration: motion.duration.fast,
        easing: motion.easing.in,
        toValue: 0,
        useNativeDriver: motion.useNativeDriver,
      }).start(({ finished }) => {
        if (finished) {
          setLocalePanelMounted(false);
        }
      });

      return () => localePanelProgress.stopAnimation();
    }

    return undefined;
  }, [localePanelMounted, localePanelOpen, localePanelProgress]);

  const desktopLocalePopoverMotion = {
    opacity: localePanelProgress,
    transform: [
      {
        translateY: localePanelProgress.interpolate({
          inputRange: [0, 1],
          outputRange: [-8, 0],
        }),
      },
      {
        scale: localePanelProgress.interpolate({
          inputRange: [0, 1],
          outputRange: [0.98, 1],
        }),
      },
    ],
  };
  const desktopLocaleIconMotion = {
    transform: [
      {
        scale: localePanelProgress.interpolate({
          inputRange: [0, 1],
          outputRange: [1, 1.1],
        }),
      },
    ],
  };

  return (
    <View ref={rootRef} style={styles.desktopLocaleRoot}>
      <MotionPressable
        accessibilityLabel="Language and region"
        accessibilityRole="button"
        accessibilityState={{ expanded: localePanelOpen }}
        onPress={() => {
          if (!localePanelOpen) {
            setLocalePanelMounted(true);
          }
          setLocalePanelOpen((open) => !open);
        }}
        pressScale={motion.scale.subtlePress}
        style={[
          styles.desktopLocaleButton,
          localePanelOpen ? styles.desktopLocaleButtonOpen : null,
        ]}
      >
        <Animated.View style={desktopLocaleIconMotion}>
          <Globe
            color={resolveLocaleGlobeColor(colors, localePanelOpen)}
            size={22}
            weight="regular"
          />
        </Animated.View>
      </MotionPressable>
      {localePanelMounted ? (
        <Animated.View
          {...({ role: "dialog" } as const)}
          accessibilityLabel={webLocaleRegionPanel.ariaLabel}
          style={[styles.desktopLocalePopover, desktopLocalePopoverMotion]}
        >
          <LocaleSectionTitle>{webLocaleRegionPanel.sections.language}</LocaleSectionTitle>
          <View style={styles.desktopLocaleOptionStack}>
            {webLocaleRegionPanel.languages.map((language) => (
              <LocaleOption
                flag={language.flag}
                key={language.code}
                label={language.label}
                selected={locale === language.code}
                onPress={() => setLocale(language.code)}
              />
            ))}
          </View>
          {lockShoppingCountry ? null : (
            <>
              <View style={styles.desktopLocaleDivider} />
              <LocaleSectionTitle>{webLocaleRegionPanel.sections.region}</LocaleSectionTitle>
              <ScrollView
                contentContainerStyle={styles.desktopLocaleRegionList}
                showsVerticalScrollIndicator
                style={styles.desktopLocaleRegionScroller}
              >
                {webLocaleRegionPanel.regions.map((regionOption) => (
                  <LocaleOption
                    flag={regionOption.flag}
                    key={regionOption.code}
                    label={regionOption.label}
                    selected={region === regionOption.code}
                    onPress={() => setRegion(regionOption.code)}
                  />
                ))}
              </ScrollView>
            </>
          )}
        </Animated.View>
      ) : null}
    </View>
  );
}

// Exported for the mobile bottom-sheet edition (CustomerLocaleRegionSheet) so
// both presentations share one option row and section-title implementation.
export function LocaleSectionTitle({ children }: { children: string }) {
  const styles = useLocaleRegionControlStyles();
  return <Text style={styles.desktopLocaleSectionTitle}>{children}</Text>;
}

export function LocaleOption({
  flag,
  label,
  onPress,
  selected,
}: {
  flag: string;
  label: string;
  onPress: () => void;
  selected: boolean;
}) {
  const styles = useLocaleRegionControlStyles();
  return (
    <MotionPressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      pressScale={motion.scale.subtlePress}
      style={[styles.desktopLocaleOption, selected ? styles.desktopLocaleOptionSelected : null]}
    >
      <Text style={styles.desktopLocaleOptionFlag}>{flag}</Text>
      <Text
        style={[
          styles.desktopLocaleOptionLabel,
          selected ? styles.desktopLocaleOptionLabelSelected : null,
        ]}
      >
        {label}
      </Text>
    </MotionPressable>
  );
}

function createLocaleRegionControlStyles(colors: ThemeColors, surfaces: ThemeSurfaces) {
  return StyleSheet.create({
  desktopLocaleButton: {
    alignItems: "center",
    backgroundColor: surfaces.localeButtonBackground,
    borderColor: surfaces.localeButtonBorder,
    borderRadius: radii.chip,
    borderWidth: 1,
    boxShadow: pickThemed(
      colors,
      "0 2px 8px rgba(15, 23, 42, 0.12)",
      "0 2px 8px rgba(0, 0, 0, 0.35)",
    ),
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  desktopLocaleButtonOpen: {
    backgroundColor: surfaces.localeButtonOpenBackground,
    borderColor: surfaces.localeButtonOpenBorder,
  },
  desktopLocaleRoot: {
    position: "relative",
    zIndex: 90,
  },
  desktopLocalePopover: {
    backgroundColor: colors.card,
    borderColor: colors.border,
    borderRadius: 16,
    borderWidth: 1,
    boxShadow: "0 18px 40px rgba(15, 23, 42, 0.16)",
    padding: 16,
    position: "absolute",
    right: 0,
    top: 52,
    width: 288,
    zIndex: 100,
  },
  desktopLocaleSectionTitle: {
    color: colors.muted,
    fontFamily: typography.family,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0,
    lineHeight: 16,
    textTransform: "uppercase",
  },
  desktopLocaleOptionStack: {
    gap: 2,
    marginTop: 8,
  },
  desktopLocaleOption: {
    alignItems: "center",
    borderRadius: 8,
    flexDirection: "row",
    gap: 10,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  desktopLocaleOptionSelected: {
    backgroundColor: pickThemed(colors, "#E8FAF5", colors.primarySoft),
  },
  desktopLocaleOptionFlag: {
    fontSize: 18,
    lineHeight: 20,
  },
  desktopLocaleOptionLabel: {
    color: colors.ink,
    fontFamily: typography.family,
    fontSize: 14,
    fontWeight: typography.bodyWeight,
    lineHeight: 20,
  },
  desktopLocaleOptionLabelSelected: {
    color: colors.primary,
  },
  desktopLocaleDivider: {
    backgroundColor: colors.fieldMuted,
    height: 1,
    marginBottom: 16,
    marginTop: 16,
  },
  desktopLocaleRegionScroller: {
    height: 192,
    marginTop: 8,
    overflow: "hidden",
  },
  desktopLocaleRegionList: {
    gap: 2,
    paddingRight: 4,
  },
});
}

