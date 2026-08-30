import { Modal, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  LocaleOption,
  LocaleSectionTitle,
} from "@mobile/components/LocaleRegionPrimitives";
import { RegionPickerList } from "@mobile/components/RegionPickerList";
import { webLocaleRegionPanel } from "@mobile/design/webDesignParity";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { sessionMembershipMarket } from "@mobile/i18n/regionCatalogFilter";
import { useRegionPickerOptions } from "@mobile/i18n/useRegionPickerOptions";
import { useCopy } from "@mobile/i18n/useCopy";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { radii, spacing } from "@mobile/theme/tokens";

/**
 * Bottom-sheet edition of the desktop header globe panel — same language rows
 * and searchable live region list, presented as a scrim + bottom card for
 * mobile/tablet chrome.
 */
export function CustomerLocaleRegionSheet({ onClose }: { onClose: () => void }) {
  const styles = useThemedStyles(createLocaleRegionSheetStyles);
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const { locale, region, setLocale, setRegion } = useLocale();
  const { options: regionOptions } = useRegionPickerOptions();
  const lockShoppingCountry = Boolean(
    sessionMembershipMarket(useMobileSessionSnapshot()),
  );

  return (
    // onRequestClose: Android routes hardware/gesture back exclusively here
    // while a Modal is visible — without it, back dead-ends (repo convention:
    // every other Modal passes it).
    <Modal
      animationType="none"
      onRequestClose={onClose}
      statusBarTranslucent
      transparent
      visible
    >
      <View style={styles.sheetRoot}>
        <Pressable
          accessibilityLabel={tc("Close language and region")}
          accessibilityRole="button"
          onPress={onClose}
          style={styles.sheetScrim}
        />
        <View
          {...({ role: "dialog" } as const)}
          accessibilityLabel={tc(webLocaleRegionPanel.ariaLabel)}
          style={[styles.sheetCard, { paddingBottom: spacing.xl + insets.bottom }]}
        >
          <View style={styles.sheetGrabber} />
          <LocaleSectionTitle>{webLocaleRegionPanel.sections.language}</LocaleSectionTitle>
          <View style={styles.sheetOptionStack}>
            {webLocaleRegionPanel.languages.map((language) => (
              <LocaleOption
                flag={language.flag}
                key={language.code}
                label={language.label}
                selected={locale === language.code}
                onPress={() => {
                  setLocale(language.code);
                  if (lockShoppingCountry) {
                    onClose();
                  }
                }}
              />
            ))}
          </View>
          {lockShoppingCountry ? null : (
            <>
              <View style={styles.sheetDivider} />
              <LocaleSectionTitle>{webLocaleRegionPanel.sections.region}</LocaleSectionTitle>
              <RegionPickerList
                onSelect={(code) => {
                  setRegion(code);
                  onClose();
                }}
                options={regionOptions}
                scrollerStyle={styles.sheetRegionScroller}
                selectedCode={region}
              />
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

function createLocaleRegionSheetStyles(colors: ThemeColors) {
  return StyleSheet.create({
    sheetRoot: {
      flex: 1,
      justifyContent: "flex-end",
    },
    sheetScrim: {
      backgroundColor: "rgba(15, 23, 42, 0.45)",
      bottom: 0,
      left: 0,
      position: "absolute",
      right: 0,
      top: 0,
    },
    sheetCard: {
      // Desktop fix: this sheet is reused by the Account Setting language/country
      // row, and with no width cap it stretched edge to edge on a wide viewport —
      // a ~1900px "bottom sheet" covering the page. maxWidth + centering keeps the
      // phone layout identical (width 100% is already below the cap there) while
      // making the desktop presentation a centered sheet. 640 matches the existing
      // modal precedent for full-screen home overlays.
      alignSelf: "center",
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderTopLeftRadius: radii.lg,
      borderTopRightRadius: radii.lg,
      borderWidth: 1,
      maxHeight: "78%",
      maxWidth: 640,
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.sm,
      width: "100%",
    },
    sheetGrabber: {
      alignSelf: "center",
      backgroundColor: pickThemed(colors, colors.fieldMuted, colors.borderStrong),
      borderRadius: 999,
      height: 4,
      marginBottom: spacing.md,
      width: 36,
    },
    sheetOptionStack: {
      gap: 2,
      marginTop: spacing.xs,
    },
    sheetDivider: {
      backgroundColor: colors.fieldMuted,
      height: 1,
      marginVertical: spacing.md,
    },
    sheetRegionScroller: {
      marginTop: spacing.xs,
      maxHeight: 280,
    },
  });
}
