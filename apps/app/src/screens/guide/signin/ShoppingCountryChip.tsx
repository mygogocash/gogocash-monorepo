import { useState } from "react";
import { StyleSheet, type StyleProp, type ViewStyle } from "react-native";

import { useUiFlag } from "@mobile/analytics/uiFlags";
import { MotionPressable } from "@mobile/components/MotionPressable";
import { GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import {
  GUIDE_ROUND,
  type GuidePalette,
} from "@mobile/design/guide/guideTokens";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";
import { useRegion } from "@mobile/i18n/LocaleProvider";
import { useCopy } from "@mobile/i18n/useCopy";
import { useRegionPickerOptions } from "@mobile/i18n/useRegionPickerOptions";
import { Text } from "@mobile/theme/AppText";
import { ChevronDown } from "@mobile/theme/icons";

import {
  SHOPPING_COUNTRY_CHIP_FLAG_DEFAULT,
  SHOPPING_COUNTRY_CHIP_FLAG_KEY,
  SHOPPING_COUNTRY_COPY as COPY,
  shoppingCountryChoice,
} from "./shoppingCountryModel";
import { ShoppingCountrySheet } from "./ShoppingCountrySheet";

const FLAG_VALUES: readonly boolean[] = [false, true];

type ShoppingCountryChipProps = {
  /** Where the chip sits in its row (its own size stays 36 high). */
  style?: StyleProp<ViewStyle>;
  /** "page" on the white (or night) page; "band" on the green ground: white words and edge. */
  tone?: "page" | "band";
};

/**
 * "Shopping in 🇹🇭 Thailand" (owner pick A1, 2026-10-24): the country whose
 * stores the member sees, and the market a new account joins (registration
 * sends this region). A real button; it opens "Where do you shop?", and a pick
 * sets the region (its source becomes "user", which also retires Home's
 * detected-country strip). Nothing renders until the runtime UI flag
 * `signin-shopping-country-chip-v1` is on (default off).
 */
export function ShoppingCountryChip({
  style,
  tone = "page",
}: ShoppingCountryChipProps) {
  const enabled = useUiFlag<boolean>(
    SHOPPING_COUNTRY_CHIP_FLAG_KEY,
    SHOPPING_COUNTRY_CHIP_FLAG_DEFAULT,
    FLAG_VALUES,
  );
  // The region list (and its registry read) loads only once the chip is on.
  return enabled ? <ChipAndSheet style={style} tone={tone} /> : null;
}

function ChipAndSheet({ style, tone = "page" }: ShoppingCountryChipProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const { region, regionSource, setRegion } = useRegion();
  const { options } = useRegionPickerOptions();
  const [open, setOpen] = useState(false);
  const choice = shoppingCountryChoice(options, region, tc);
  const onBand = tone === "band";
  // White on the band: it clears AA on the gradient's #006B52 top (7.4:1).
  const strong = onBand ? g.white : g.ink;
  const soft = onBand ? g.white : g.ink2;

  return (
    <>
      <MotionPressable
        accessibilityLabel={tc(COPY.chipLabel, { country: choice.label })}
        accessibilityRole="button"
        // 36 drawn, 44 to the finger (as the guide's pills).
        hitSlop={{ bottom: 4, top: 4 }}
        hoverLift={false}
        onPress={() => setOpen(true)}
        pressedTint={onBand ? g.onBandSoft : g.surface}
        style={[styles.chip, onBand ? styles.onBand : styles.onPage, style]}
        testID="shopping-country-chip"
      >
        <GText color={soft} numberOfLines={1} size={14} style={styles.prefix}>
          {tc(COPY.chipPrefix)}
        </GText>
        <Text style={styles.flag}>{choice.flag}</Text>
        <GText
          bold
          color={strong}
          numberOfLines={1}
          size={14}
          style={styles.country}
        >
          {choice.label}
        </GText>
        <ChevronDown color={soft} size={16} />
      </MotionPressable>
      {/* Mounted only while open, so each opening starts with an empty search; the presence lets it slide out. */}
      <GuideSheetPresence>
        {open ? (
          <ShoppingCountrySheet
            onClose={() => setOpen(false)}
            onSelect={(code) => {
              setRegion(code);
              setOpen(false);
            }}
            options={options}
            region={region}
            regionSource={regionSource}
            visible
          />
        ) : null}
      </GuideSheetPresence>
    </>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    chip: {
      alignItems: "center",
      borderRadius: GUIDE_ROUND,
      borderWidth: 1,
      flexDirection: "row",
      flexShrink: 1,
      gap: 6,
      height: 36,
      maxWidth: "100%",
      paddingHorizontal: 12,
    },
    country: { flexShrink: 1 },
    flag: { fontSize: 14, lineHeight: 20 },
    onBand: { backgroundColor: "transparent", borderColor: g.white },
    onPage: { backgroundColor: g.tint, borderColor: g.tintEdge },
    prefix: { flexShrink: 0 },
  });
