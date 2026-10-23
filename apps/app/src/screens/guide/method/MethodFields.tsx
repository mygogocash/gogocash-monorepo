import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { GText } from "@mobile/design/guide/GuideText";
import { type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import { TextInput } from "@mobile/theme/AppText";
import { ChevronRight, Landmark } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { findBankBySavedName, type ThaiBank } from "./thaiBanks";

/** A 52 box with its label; the edge turns green while focused or filled. */
export function MethodField({
  label,
  note,
  numeric = false,
  onChangeText,
  placeholder,
  value,
}: {
  /** Already translated. */
  label: string;
  /** Already translated: the guide's quiet note right under the box. */
  note?: string;
  numeric?: boolean;
  onChangeText(value: string): void;
  /** Already translated. */
  placeholder: string;
  value: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <GText bold size={14}>
        {label}
      </GText>
      <View style={[styles.box, edge(g, focused || value.length > 0)]}>
        <TextInput
          accessibilityLabel={label}
          autoCapitalize="none"
          inputMode={numeric ? "numeric" : "text"}
          keyboardType={numeric ? "number-pad" : "default"}
          onBlur={() => setFocused(false)}
          onChangeText={onChangeText}
          onFocus={() => setFocused(true)}
          placeholder={placeholder}
          placeholderTextColor={g.ink3}
          // The box's own edge turns green; the browser's focus ring stays off (as GuideSearch).
          style={[styles.input, { outlineStyle: "none" } as never]}
          value={value}
        />
      </View>
      {note ? (
        <GText color={g.ink2} size={12} style={styles.note}>
          {note}
        </GText>
      ) : null}
    </View>
  );
}

/** The bank's round mark: its short name on its colour (the banks' logos need their OK first). */
export function BankMark({ bank }: { bank: ThaiBank }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const dark = bank.colour === "#FEC43B";
  return (
    <View
      style={[styles.mark, { backgroundColor: bank.colour }]}
      testID={`method-bank-mark-${bank.id}`}
    >
      <GText bold color={dark ? g.ink : g.white} size={10}>
        {bank.short}
      </GText>
    </View>
  );
}

export function useBankName(): (bank: ThaiBank) => string {
  const locale = useActiveLocale();
  return (bank) => (locale === "th" ? bank.th : bank.en);
}

/** "Bank Name": a box that opens the bank list; never typed into. */
export function BankPicker({
  onPress,
  savedName,
}: {
  onPress(): void;
  savedName: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const bankName = useBankName();
  const bank = findBankBySavedName(savedName);
  const shown = bank ? bankName(bank) : savedName.trim();
  return (
    <View style={styles.field}>
      <GText bold size={14}>
        {tc("Bank Name")}
      </GText>
      <MotionPressable
        hoverLift={false}
        accessibilityLabel={tc("Bank Name")}
        accessibilityRole="button"
        onPress={onPress}
        style={[styles.box, styles.picker, edge(g, shown.length > 0)]}
        testID="method-bank-picker"
      >
        {bank ? (
          <BankMark bank={bank} />
        ) : (
          <Landmark color={g.ink3} size={20} />
        )}
        <GText
          color={shown ? g.ink : g.ink3}
          numberOfLines={1}
          size={16}
          style={styles.grow}
        >
          {shown || tc("Choose a bank")}
        </GText>
        <ChevronRight color={g.ink3} size={20} />
      </MotionPressable>
    </View>
  );
}

const edge = (g: GuidePalette, lit: boolean) => ({
  borderColor: lit ? g.greenText : g.line,
});

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    box: {
      alignItems: "center",
      backgroundColor: g.card,
      borderRadius: 12,
      borderWidth: 1,
      flexDirection: "row",
      height: 52,
    },
    field: {
      gap: 8,
    },
    grow: {
      flex: 1,
    },
    input: {
      color: g.ink,
      flex: 1,
      fontSize: 16,
      height: 50,
      minWidth: 0,
      paddingHorizontal: 16,
    },
    mark: {
      alignItems: "center",
      borderRadius: 999,
      height: 32,
      justifyContent: "center",
      width: 32,
    },
    /** As the guide's other notes under a box (Missing orders): 6 under it. */
    note: {
      marginTop: -2,
    },
    picker: {
      gap: 12,
      paddingHorizontal: 12,
    },
  });
