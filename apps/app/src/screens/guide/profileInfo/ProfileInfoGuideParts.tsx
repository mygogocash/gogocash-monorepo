import { useState, type ReactNode } from "react";
import { StyleSheet, View, type TextInputProps } from "react-native";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { GuideButton, GuideIconDisc } from "@mobile/design/guide/GuideControls";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { TextInput } from "@mobile/theme/AppText";
import { AlertCircle, Check, ChevronRight, type IconComponent } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { PROFILE_INFO_GUIDE_COPY as COPY } from "./profileInfoGuideCopy";

/**
 * A Line-edged card (radius 16, padding 12 16 16): a 44 head row with the
 * 16 Bold title and an optional แก้ไข outline pill, 8, then the rows 16 apart.
 * Editing, the edge turns Green text and the foot padding drops to 8.
 */
export function InfoCard({
  children,
  editing = false,
  onEdit,
  testID,
  title,
}: {
  children: ReactNode;
  editing?: boolean;
  onEdit?: () => void;
  testID?: string;
  title: string;
}) {
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  return (
    <View style={[styles.card, editing ? styles.cardEditing : null]} testID={testID}>
      <View style={styles.cardHead}>
        <GText accessibilityRole="header" bold size={16} style={styles.grow}>
          {title}
        </GText>
        {onEdit && !editing ? (
          <MotionPressable hoverLift={false} accessibilityLabel={`${tc(COPY.edit)} ${title}`} accessibilityRole="button" onPress={onEdit} style={styles.editHit}>
            {({ pressed }) => (
              <View style={[styles.editPill, pressed ? styles.pressed : null]}>
                <GText size={14}>{tc(COPY.edit)}</GText>
              </View>
            )}
          </MotionPressable>
        ) : null}
      </View>
      <View style={editing ? styles.fields : styles.rows}>{children}</View>
    </View>
  );
}

/** A read row: 40 Surface disc with a 20 Ink 2 icon, 12 Ink 3 label over 16 words, an optional text button. */
export function ReadRow({
  action,
  icon,
  label,
  quiet = false,
  testID,
  value,
}: {
  action?: ReactNode;
  icon: IconComponent;
  label: string;
  /** Ink 3 words for "not set yet" values. */
  quiet?: boolean;
  testID?: string;
  value: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View style={styles.readRow} testID={testID}>
      <GuideIconDisc icon={icon} />
      <View style={styles.readWords}>
        <GText color={g.ink3} size={12}>
          {label}
        </GText>
        <GText color={quiet ? g.ink3 : g.ink} size={16}>
          {value}
        </GText>
      </View>
      {action}
    </View>
  );
}

/** 14 Green text words, 44 tall without moving the row (เปลี่ยน / เพิ่ม). */
export function TextAction({ accessibilityLabel, label, onPress }: { accessibilityLabel?: string; label: string; onPress: () => void }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <MotionPressable hoverLift={false} accessibilityLabel={accessibilityLabel ?? label} accessibilityRole="button" onPress={onPress} style={styles.textAction}>
      <GText color={g.greenText} size={14}>
        {label}
      </GText>
    </MotionPressable>
  );
}

/** Field label (14 Bold), 8, then its 52 box. */
export function Field({ children, label }: { children: ReactNode; label: string }) {
  const styles = useGuideStyles(createStyles);
  return (
    <View style={styles.field}>
      <GText bold size={14}>
        {label}
      </GText>
      {children}
    </View>
  );
}

const boxEdge = (g: GuidePalette, lit: boolean, error: boolean) =>
  error ? { borderColor: g.red, borderWidth: 2 } : { borderColor: lit ? g.greenText : g.line, borderWidth: 1 };

/** A 52 box that opens a pop-up (birthday wheel, choices): the value or an Ink 3 placeholder, a 20 Ink 3 icon. */
export function PickBox({
  accessibilityLabel,
  disabled = false,
  icon: Icon,
  onPress,
  placeholder,
  testID,
  value,
}: {
  accessibilityLabel: string;
  disabled?: boolean;
  icon: IconComponent;
  onPress: () => void;
  placeholder: string;
  testID?: string;
  value: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <MotionPressable
      hoverLift={false}
      pressScale={motion.scale.subtlePress}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.box, boxEdge(g, value.length > 0, false)]}
      testID={testID}
    >
      <GText color={value ? g.ink : g.ink3} numberOfLines={1} size={16} style={styles.grow}>
        {value || placeholder}
      </GText>
      <Icon color={g.ink3} size={20} />
    </MotionPressable>
  );
}

/** A 52 typing box; its edge is Green text once filled or focused, 2 Red on an error. */
export function TypeBox({ error = false, value, ...input }: TextInputProps & { error?: boolean; value: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const [focused, setFocused] = useState(false);
  return (
    <View style={[styles.box, boxEdge(g, focused || value.length > 0, error)]}>
      <TextInput
        {...input}
        onBlur={(event) => {
          setFocused(false);
          input.onBlur?.(event);
        }}
        onFocus={(event) => {
          setFocused(true);
          input.onFocus?.(event);
        }}
        placeholderTextColor={g.ink3}
        // The box's own edge turns green; the browser's focus ring stays off (as GuideSearch).
        style={[styles.input, { outlineStyle: "none" } as never]}
        value={value}
      />
    </View>
  );
}

/** Under a box: a 16 warning and 12 Red words, 8 below it. */
export function FieldAlert({ text }: { text: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View accessibilityRole="alert" style={styles.alert}>
      <AlertCircle color={g.red} size={16} />
      <GText color={g.red} size={12} style={styles.grow}>
        {text}
      </GText>
    </View>
  );
}

/** บันทึก (main) over an underlined 14 Ink 2 ยกเลิก, 24 under the last field. */
export function SaveCancel({ busy, disabled, onCancel, onSave, testID }: { busy: boolean; disabled: boolean; onCancel: () => void; onSave: () => void; testID?: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={styles.saveCancel}>
      <GuideButton disabled={disabled} label={tc(COPY.save)} loading={busy} onPress={onSave} testID={testID ? `${testID}-save` : undefined} />
      <MotionPressable hoverLift={false} accessibilityRole="button" disabled={busy} onPress={onCancel} style={styles.cancel} testID={testID ? `${testID}-cancel` : undefined}>
        <GText color={g.ink2} size={14} style={styles.underline}>
          {tc(COPY.cancel)}
        </GText>
      </MotionPressable>
    </View>
  );
}

/** The kit's animated switch, kept under its old name here for this page's callers. */
export { GuideSwitch } from "@mobile/design/guide/GuideControls";

/** A Line-edged list row to another page: 40 disc, 16 words, a 16 Ink 3 arrow. */
export function LinkRow({ icon, label, onPress }: { icon: IconComponent; label: string; onPress: () => void }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <MotionPressable hoverLift={false} pressScale={motion.scale.subtlePress} accessibilityLabel={label} accessibilityRole="link" onPress={onPress} pressedTint={g.surface} style={[styles.linkRow]}>
      <GuideIconDisc icon={icon} />
      <GText size={16} style={styles.grow}>
        {label}
      </GText>
      <ChevronRight color={g.ink3} size={16} />
    </MotionPressable>
  );
}

/** The divider inside a Line-edged list, 16 in from the left. */
export function ListDivider() {
  const styles = useGuideStyles(createStyles);
  return <View style={styles.divider} />;
}

export type ChoiceOption = { label: string; value: string };

/**
 * One pop-up for every choice (gender, country, province, district), as the
 * gender board draws it: a centred title, Line-edged rows 56 tall, the picked
 * one a Green circle with a white tick, then บันทึก.
 */
export function ChoiceSheet({
  onClose,
  onPick,
  options,
  testID,
  title,
  value,
}: {
  onClose: () => void;
  onPick: (value: string) => void;
  options: readonly ChoiceOption[];
  testID?: string;
  title: string;
  value: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const [picked, setPicked] = useState(value);
  return (
    <GuideSheet centerTitle onClose={onClose} testID={testID} title={title} visible>
      <View style={styles.choiceList}>
        {options.map((option, index) => {
          const on = option.value === picked;
          return (
            <MotionPressable
              hoverLift={false}
              pressScale={motion.scale.subtlePress}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              aria-checked={on}
              key={option.value}
              onPress={() => {
                // Only a real change ticks: the row already picked changes nothing.
                if (!on) playHaptic("segmentChange");
                setPicked(option.value);
              }}
              style={[styles.choiceRow, index > 0 ? styles.choiceRowLine : null]}
            >
              <GText size={16} style={styles.grow}>
                {option.label}
              </GText>
              {on ? (
                <View style={styles.choiceOn}>
                  <Check color={g.white} size={14} weight="bold" />
                </View>
              ) : (
                <View style={styles.choiceOff} />
              )}
            </MotionPressable>
          );
        })}
      </View>
      <GuideButton disabled={!picked} label={tc(COPY.save)} onPress={() => onPick(picked)} style={styles.choiceSave} />
    </GuideSheet>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    alert: { alignItems: "flex-start", flexDirection: "row", gap: 4, marginTop: 8 },
    box: {
      alignItems: "center",
      backgroundColor: g.card,
      borderRadius: 12,
      flexDirection: "row",
      gap: 12,
      height: 52,
      paddingHorizontal: 16,
    },
    cancel: { alignItems: "center", alignSelf: "center", height: 44, justifyContent: "center" },
    card: { borderColor: g.line, borderRadius: 16, borderWidth: 1, paddingBottom: 16, paddingHorizontal: 16, paddingTop: 12 },
    cardEditing: { borderColor: g.greenText, paddingBottom: 8 },
    cardHead: { alignItems: "center", flexDirection: "row", gap: 8, marginBottom: 8, minHeight: 44 },
    choiceList: { borderColor: g.line, borderRadius: 16, borderWidth: 1, overflow: "hidden" },
    choiceOff: { borderColor: g.lineStrong, borderRadius: GUIDE_ROUND, borderWidth: 2, height: 24, width: 24 },
    choiceOn: { alignItems: "center", backgroundColor: g.green, borderRadius: GUIDE_ROUND, height: 24, justifyContent: "center", width: 24 },
    choiceRow: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 56, paddingHorizontal: 16 },
    choiceRowLine: { borderTopColor: g.line, borderTopWidth: 1 },
    choiceSave: { marginTop: 8 },
    divider: { backgroundColor: g.line, height: 1, marginLeft: 16 },
    editHit: { height: 44, justifyContent: "center" },
    editPill: {
      alignItems: "center",
      backgroundColor: g.card,
      borderColor: g.line,
      borderRadius: GUIDE_ROUND,
      borderWidth: 1,
      height: 36,
      justifyContent: "center",
      paddingHorizontal: 14,
    },
    field: { gap: 8 },
    fields: { gap: 16 },
    grow: { flex: 1, minWidth: 0 },
    input: { color: g.ink, flex: 1, fontSize: 16, height: 48, minWidth: 0 },
    // A switch's knob is white by day and night, as on every phone.
    linkRow: { alignItems: "center", flexDirection: "row", gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 8 },
    pressed: { backgroundColor: g.surface },
    readRow: { alignItems: "center", flexDirection: "row", gap: 12 },
    readWords: { flex: 1, gap: 2, minWidth: 0 },
    rows: { gap: 16 },
    saveCancel: { marginTop: 8 },
    textAction: { alignItems: "center", height: 44, justifyContent: "center", marginVertical: -10 },
    underline: { textDecorationLine: "underline" },
  });
