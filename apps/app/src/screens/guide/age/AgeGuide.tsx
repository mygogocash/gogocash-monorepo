import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { isOver20 } from "@mobile/account/ageVerification";
import { GuideButton, GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GuideSheet, GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import {
  AlertCircle,
  ArrowLeft,
  CalendarDays,
  CheckCircle,
  Lock,
  ShieldCheck,
} from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { AGE_WHEEL_START, birthDateLabel, partsFromDmy, partsToDmy } from "./ageWheelModel";
import { AgeWheel } from "./AgeWheel";

export type AgeGuideProps = {
  /** The picked birth date as DD-MM-YYYY; "" when none. */
  value: string;
  onChange(dmy: string): void;
  /** DD-MM-YYYY once verified (stored, or just now); null asks for the date. */
  verifiedDate: string | null;
  /** The page's own line, in English (hint, checking, saving, a failed save, done). */
  message: string;
  isError: boolean;
  busy: boolean;
  /** No signed-in account to save for yet. */
  disabled: boolean;
  onVerify(): void;
  onBack(): void;
};

const UNDER_20 = "You must be at least 20 years old to continue.";

/**
 * Age check, design B (owner picked 2026-10-09; canvas "การยืนยันอายุ" B1–B3
 * + the under-20 and done states): one birth-date box that opens a day / month
 * / year wheel with OK. Presentation only: the age rule and the save stay in
 * CustomerAgeVerificationScreen.
 */
export function AgeGuide(props: AgeGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const [wheelOpen, setWheelOpen] = useState(false);
  const done = props.verifiedDate !== null;

  return (
    <View style={styles.root} testID="age-guide-screen">
      <ScrollView
        contentContainerStyle={[
          styles.page,
          { paddingBottom: insets.bottom + 40, paddingTop: insets.top + 16 },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.topBar}>
          <GuideRoundButton accessibilityLabel={tc("Back")} icon={ArrowLeft} onPress={props.onBack} />
          <GText bold size={16}>
            {tc("Account")}
          </GText>
          <View style={styles.spacer} />
        </View>
        <View style={styles.disc}>
          {done ? <CheckCircle color={g.green} size={28} /> : <ShieldCheck color={g.green} size={28} />}
        </View>
        <GText accessibilityRole="header" bold size={22} style={styles.centre}>
          {tc("Age Verification")}
        </GText>
        {done ? (
          <View style={styles.doneLine}>
            <CheckCircle color={g.greenText} size={16} weight="fill" />
            <GText bold color={g.greenText} size={14}>
              {tc(props.message)}
            </GText>
          </View>
        ) : (
          <GText color={g.ink2} size={14} style={[styles.centre, styles.intro]}>
            {tc(
              "To meet PDPA requirements and unlock the full service, enter your birth date below. You must be at least 20 years old to continue.",
            )}
          </GText>
        )}
        <View style={styles.pdpa}>
          <ShieldCheck color={g.green} size={16} />
          <GText bold color={g.green} size={12}>
            {tc("PDPA protected")}
          </GText>
        </View>
        {done ? <LockedDate dmy={props.verifiedDate ?? ""} /> : <AgeForm {...props} onOpen={() => setWheelOpen(true)} />}
      </ScrollView>
      <GuideSheetPresence>{wheelOpen ? (
        <WheelSheet
          onClose={() => setWheelOpen(false)}
          onPick={(dmy) => {
            props.onChange(dmy);
            setWheelOpen(false);
          }}
          value={props.value}
        />
      ) : null}</GuideSheetPresence>
    </View>
  );
}

function AgeForm(props: AgeGuideProps & { onOpen(): void }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const locale = useActiveLocale();
  const picked = birthDateLabel(props.value, locale);
  // As drawn: a date under 20 is called out as soon as it is picked, and Verify stays grey.
  const young = picked !== "" && !isOver20(props.value);
  const alert = young ? UNDER_20 : props.isError ? props.message : null;
  return (
    <View>
      <GText bold size={14} style={styles.label}>
        {tc("Birth date")}
      </GText>
      <MotionPressable
        hoverLift={false}
        pressScale={motion.scale.subtlePress}
        accessibilityLabel={tc("Birth date")}
        accessibilityRole="button"
        disabled={props.disabled}
        onPress={props.onOpen}
        style={[styles.box, { borderColor: young ? g.red : picked ? g.greenText : g.line }]}
        testID="age-date-box"
      >
        <GText color={picked ? g.ink : g.ink3} numberOfLines={1} size={16} style={styles.grow}>
          {picked || tc("Day / Month / Year")}
        </GText>
        <CalendarDays color={g.ink3} size={20} />
      </MotionPressable>
      {alert ? (
        <View accessibilityRole="alert" style={styles.alert}>
          <AlertCircle color={g.red} size={16} />
          <GText color={g.red} size={12} style={styles.grow}>
            {tc(alert)}
          </GText>
        </View>
      ) : (
        <GText color={g.ink3} size={12} style={styles.hint}>
          {tc(props.message)}
        </GText>
      )}
      <GuideButton
        disabled={!picked || young || props.disabled}
        label={tc("Verify")}
        loading={props.busy}
        onPress={props.onVerify}
        style={styles.verify}
        testID="age-verify"
      />
    </View>
  );
}

function LockedDate({ dmy }: { dmy: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const locale = useActiveLocale();
  return (
    <View>
      <GText bold size={14} style={styles.label}>
        {tc("Verified birth date")}
      </GText>
      <View style={[styles.box, styles.locked]} testID="age-done-date">
        <GText size={16} style={styles.grow}>
          {birthDateLabel(dmy, locale)}
        </GText>
        <Lock color={g.ink3} size={20} />
      </View>
    </View>
  );
}

function WheelSheet({
  onClose,
  onPick,
  value,
}: {
  onClose(): void;
  onPick(dmy: string): void;
  value: string;
}) {
  const styles = useGuideStyles(createStyles);
  const tc = useCopy();
  const [parts, setParts] = useState(() => partsFromDmy(value) ?? AGE_WHEEL_START);
  return (
    <GuideSheet onClose={onClose} testID="age-wheel-sheet" title={tc("Birth date")} visible>
      <AgeWheel onChange={setParts} value={parts} />
      <GuideButton label={tc("OK")} onPress={() => onPick(partsToDmy(parts))} style={styles.ok} />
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
      borderWidth: 1,
      flexDirection: "row",
      gap: 12,
      height: 52,
      paddingHorizontal: 16,
    },
    centre: { alignSelf: "center", textAlign: "center" },
    disc: {
      alignItems: "center",
      alignSelf: "center",
      backgroundColor: g.tint,
      borderRadius: 999,
      height: 56,
      justifyContent: "center",
      marginBottom: 16,
      marginTop: 24,
      width: 56,
    },
    doneLine: { alignItems: "center", alignSelf: "center", flexDirection: "row", gap: 4, marginTop: 8 },
    grow: { flex: 1 },
    hint: { marginTop: 8 },
    intro: { marginTop: 8 },
    label: { marginBottom: 8 },
    locked: { backgroundColor: g.surface, borderColor: g.line },
    ok: { marginTop: 8 },
    page: { paddingHorizontal: GUIDE_EDGE },
    pdpa: {
      alignItems: "center",
      alignSelf: "center",
      backgroundColor: g.tint,
      borderRadius: 999,
      flexDirection: "row",
      gap: 4,
      height: 28,
      marginBottom: 24,
      marginTop: 12,
      paddingHorizontal: 12,
    },
    root: { backgroundColor: g.page, flex: 1 },
    spacer: { width: 44 },
    topBar: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
    verify: { marginTop: 24 },
  });
