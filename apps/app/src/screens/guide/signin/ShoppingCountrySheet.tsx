import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useIntl } from "react-intl";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { GuideSearch } from "@mobile/design/guide/GuideBlocks";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";
import type { RegionPickerOption } from "@mobile/i18n/regionPickerOptions";
import type { RegionSource } from "@mobile/i18n/regionTypes";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { Text } from "@mobile/theme/AppText";
import { Check, Globe } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";

import {
  buildShoppingCountryRows,
  SHOPPING_COUNTRY_COPY as COPY,
  type ShoppingCountryRow,
} from "./shoppingCountryModel";

/** The sheet's top edge sits this far from the top of the screen, as drawn (80 of 940). */
const SHEET_FROM_TOP = 80;

/**
 * "Where do you shop?" (owner pick A1, 2026-10-24), built from the guide's
 * sheet, search and the sign-in country rows: one line on what the choice
 * does, a search over English and native names, the current country on top
 * (with "Based on your device settings" only while it is the detected one),
 * every other country A to Z with its own name where that differs, and
 * Southeast Asia last. Picking a row hands its code back; the caller sets the
 * region and closes. Mount it only while open, so each opening starts with an
 * empty search.
 */
export function ShoppingCountrySheet({
  onClose,
  onSelect,
  options,
  region,
  regionSource,
  visible,
}: {
  onClose(): void;
  onSelect(code: string): void;
  options: readonly RegionPickerOption[];
  region: string;
  regionSource: RegionSource;
  visible: boolean;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const { locale } = useIntl();
  const [query, setQuery] = useState("");
  const rows = useMemo(
    () =>
      buildShoppingCountryRows({
        locale,
        localize: (english) => tc(english),
        options,
        query,
        region,
      }),
    [locale, options, query, region, tc],
  );
  const { current } = rows;
  const empty = !current && rows.others.length === 0 && !rows.sea;
  const listed = rows.sea ? [...rows.others, rows.sea] : rows.others;

  return (
    <GuideSheet
      fromTop={SHEET_FROM_TOP}
      gap={8}
      // A row tapped while typing picks it at once, not just closes the keyboard.
      keyboardShouldPersistTaps="handled"
      onClose={onClose}
      testID="shopping-country-sheet"
      title={tc(COPY.title)}
      visible={visible}
    >
      <GText color={g.ink2} size={14}>
        {tc(COPY.body)}
      </GText>
      <View style={styles.search}>
        <GuideSearch
          onChange={setQuery}
          placeholder={tc(COPY.search)}
          value={query}
        />
      </View>
      {current ? (
        <CountryRow
          caption={
            current.sea
              ? tc(COPY.seaLine)
              : regionSource === "detected"
                ? tc(COPY.detected)
                : null
          }
          onPress={() => onSelect(current.code)}
          row={current}
          selected
        />
      ) : null}
      {listed.length > 0 ? (
        <View>
          <GText bold color={g.ink2} size={12} style={styles.heading}>
            {tc(COPY.allCountries)}
          </GText>
          {listed.map((row, index) => (
            <CountryRow
              caption={row.sea ? tc(COPY.seaLine) : null}
              key={row.code}
              onPress={() => onSelect(row.code)}
              row={row}
              rule={index > 0}
              selected={false}
            />
          ))}
        </View>
      ) : null}
      {empty ? (
        <GText color={g.ink2} size={14} style={styles.empty}>
          {tc(COPY.noMatch)}
        </GText>
      ) : null}
    </GuideSheet>
  );
}

/** One country: flag (or the globe for Southeast Asia), name, own name, and a tick on the current one. */
function CountryRow({
  caption,
  onPress,
  row,
  rule = false,
  selected,
}: {
  caption: string | null;
  onPress(): void;
  row: ShoppingCountryRow;
  rule?: boolean;
  selected: boolean;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const name = row.native ? `${row.label} ${row.native}` : row.label;
  return (
    <MotionPressable
      accessibilityLabel={caption ? `${name}, ${caption}` : name}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      // RN Web does not turn accessibilityState into aria-checked (as PassGuide).
      aria-checked={selected}
      hoverLift={false}
      onPress={() => {
        // Only a real change ticks: the current country on top changes nothing.
        if (!selected) playHaptic("segmentChange");
        onPress();
      }}
      pressScale={motion.scale.subtlePress}
      pressedTint={g.surface}
      style={[
        styles.row,
        selected ? styles.rowSelected : null,
        rule ? styles.rowRule : null,
      ]}
      testID={`shopping-country-row-${row.code}`}
    >
      <View style={styles.flagBox}>
        {row.sea ? (
          <Globe color={g.greenText} size={22} />
        ) : (
          <Text style={styles.flag}>{row.flag}</Text>
        )}
      </View>
      <View style={styles.words}>
        <GText bold={selected} numberOfLines={1} size={16}>
          {row.label}
          {row.native ? (
            <GText color={g.ink2} size={16}>{` ${row.native}`}</GText>
          ) : null}
        </GText>
        {caption ? (
          <GText color={g.ink2} size={12}>
            {caption}
          </GText>
        ) : null}
      </View>
      <View style={styles.tick}>
        {selected ? (
          <Check color={g.greenText} size={20} weight="bold" />
        ) : null}
      </View>
    </MotionPressable>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    empty: { paddingVertical: 16, textAlign: "center" },
    flag: { fontSize: 22, lineHeight: 26 },
    flagBox: { alignItems: "center", width: 28 },
    heading: { marginBottom: 4, marginTop: 12 },
    row: {
      alignItems: "center",
      flexDirection: "row",
      gap: 12,
      minHeight: 52,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    rowRule: { borderTopColor: g.line, borderTopWidth: 1 },
    rowSelected: { backgroundColor: g.tint, borderRadius: 12, minHeight: 64 },
    search: { marginTop: 8 },
    tick: { alignItems: "center", height: 24, width: 24 },
    words: { flex: 1, gap: 2, minWidth: 0 },
  });
