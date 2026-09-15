import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import { ChevronRight } from "@mobile/theme/icons";
import { Text } from "@mobile/theme/AppText";
import {
  LocaleOption,
} from "@mobile/components/LocaleRegionPrimitives";
import { CustomerLocaleRegionSheet } from "@mobile/components/CustomerLocaleRegionSheet";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { webLocaleRegionPanel } from "@mobile/design/webDesignParity";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { sessionMembershipMarket } from "@mobile/i18n/regionCatalogFilter";
import { resolveRegionPickerOption } from "@mobile/i18n/regionPickerOptions";
import { useRegionPickerOptions } from "@mobile/i18n/useRegionPickerOptions";
import { useCopy } from "@mobile/i18n/useCopy";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";

/**
 * "Language & Country" for the Account Setting screen — which lives at the
 * /language route yet historically carried no language or region UI (the only
 * picker was the desktop header globe). Language switches inline; the country
 * row opens the same bottom sheet the mobile home header uses.
 */
export function LanguageRegionSection() {
  const tc = useCopy();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { locale, region, setLocale } = useLocale();
  const { options: regionOptions } = useRegionPickerOptions();
  const membershipMarket = sessionMembershipMarket(useMobileSessionSnapshot());
  const [sheetOpen, setSheetOpen] = useState(false);
  const displayRegion = membershipMarket ?? region;
  const active = resolveRegionPickerOption(regionOptions, displayRegion);

  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{tc("Language & Country")}</Text>
      <Text style={styles.helper}>
        {membershipMarket
          ? tc(
              "Your shopping country is set by your account. You can still change language.",
            )
          : tc("Choose your language and the country you shop in.")}
      </Text>
      {/* #1428 — the section header named both settings at once and neither
          control said which it was, so the flag list and the flag row read as one
          ambiguous group. Both labels are already in the catalogs with Thai
          ("Language" -> ภาษา, "Country" -> ประเทศ), so this needs no new copy. */}
      <View style={styles.settingGroup}>
        <Text style={styles.settingLabel}>{tc("Language")}</Text>
        <View style={styles.languageRow}>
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
      </View>

      <View style={styles.settingGroup}>
        <Text style={styles.settingLabel}>{tc("Country")}</Text>
        {membershipMarket ? (
          <View
            accessibilityLabel={active?.label ?? displayRegion}
            accessibilityRole="text"
            style={styles.countryRow}
          >
            <Text style={styles.countryFlag}>{active?.flag ?? ""}</Text>
            <Text numberOfLines={1} style={styles.countryLabel}>
              {active?.label ?? displayRegion}
            </Text>
          </View>
        ) : (
          <MotionPressable
            accessibilityLabel={tc("Change country")}
            accessibilityRole="button"
            onPress={() => setSheetOpen(true)}
            pressScale={motion.scale.subtlePress}
            style={styles.countryRow}
          >
            <Text style={styles.countryFlag}>{active?.flag ?? ""}</Text>
            <Text numberOfLines={1} style={styles.countryLabel}>
              {active?.label ?? region}
            </Text>
            <ChevronRight color={colors.muted} size={18} strokeWidth={1.75} />
          </MotionPressable>
        )}
      </View>

      {sheetOpen ? <CustomerLocaleRegionSheet onClose={() => setSheetOpen(false)} /> : null}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    /**
     * The section card, matching ProfileInfoPanel's `linkSectionCard` declaration for
     * declaration — the block a founder pointed at on 2026-08-13. Without it this
     * section sat loose on the page while the one beside it was framed, so two
     * instances of the same kind of content read as two different kinds.
     *
     * Deliberately NOT the settings screen's dormant `surface` style: that one carries
     * a boxShadow, which is the desktop treatment and would put a drop shadow on a
     * phone card the reference does not have.
     */
    section: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 24,
      borderWidth: 1,
      gap: spacing.md,
      padding: spacing.lg,
    },
    sectionTitle: sectionHeaderStyle(colors),
    helper: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 20,
    },
    // #1428 — each control gets its own labelled group, so the two settings read
    // as two settings rather than one "Language & Country" blob.
    settingGroup: {
      gap: spacing.xs,
    },
    settingLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
      lineHeight: 18,
    },
    languageRow: {
      gap: 2,
    },
    countryRow: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, colors.card, "rgba(255, 255, 255, 0.06)"),
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
      minHeight: 48,
      paddingHorizontal: spacing.md,
    },
    countryFlag: {
      fontSize: 20,
      lineHeight: 20,
    },
    countryLabel: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.bodyWeight,
      lineHeight: 20,
      minWidth: 0,
    },
  });
}
