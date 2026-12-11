import { useEffect, useRef, useState } from "react";
import { Modal, Pressable, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { ToastSheetSlot } from "@mobile/components/Toast";
import { GuideButton, GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { useGuideSheetMotion } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { TextInput } from "@mobile/theme/AppText";
import { AlertCircle, Eye, EyeSlash, X } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { PROFILE_INFO_GUIDE_COPY as COPY } from "./profileInfoGuideCopy";
import { passwordStepError } from "./profileInfoGuideModel";

export type CurrentPasswordResult = "ok" | "wrong" | "error";

export type ProfileInfoPasswordActions = {
  /** Step 1: sign in again with the current password. */
  confirmCurrent(password: string): Promise<CurrentPasswordResult>;
  /** Step 2: true once the new password is saved. */
  change(password: string): Promise<boolean>;
  onForgot(): void;
};

/** A 52 password box with its 14 Bold label and an eye; 2 Red on an error. */
function PasswordBox({ error = false, label, onChange, testID, value }: { error?: boolean; label: string; onChange(value: string): void; testID: string; value: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const [focused, setFocused] = useState(false);
  const [shown, setShown] = useState(false);
  const edge = error ? { borderColor: g.red, borderWidth: 2 } : { borderColor: focused || value ? g.greenText : g.line, borderWidth: 1 };
  return (
    <View style={styles.field}>
      <GText bold size={14}>
        {label}
      </GText>
      <View style={[styles.box, edge]}>
        <TextInput
          accessibilityLabel={label}
          autoCapitalize="none"
          onBlur={() => setFocused(false)}
          onChangeText={onChange}
          onFocus={() => setFocused(true)}
          placeholder={label}
          placeholderTextColor={g.ink3}
          secureTextEntry={!shown}
          // The box's own edge turns green; the browser's focus ring stays off (as GuideSearch).
          style={[styles.input, { outlineStyle: "none" } as never]}
          testID={testID}
          value={value}
        />
        <MotionPressable hoverLift={false} accessibilityLabel={tc(shown ? COPY.hidePassword : COPY.showPassword)} accessibilityRole="button" onPress={() => setShown((visible) => !visible)} style={styles.eye}>
          {shown ? <EyeSlash color={g.ink3} size={20} /> : <Eye color={g.ink3} size={20} />}
        </MotionPressable>
      </View>
    </View>
  );
}

/** 8 under a box: a 16 warning and 14 Red words. */
function Alert({ text }: { text: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <View accessibilityRole="alert" style={styles.alert}>
      <AlertCircle color={g.red} size={16} />
      <GText color={g.red} size={14} style={styles.grow}>
        {text}
      </GText>
    </View>
  );
}

/**
 * Change password, option 1 (owner, 2026-10-16; boards PwStep1, PwWrong,
 * PwStep2): a pop-up with a 22 Bold title and the step under it. Step 1 asks
 * for the current password (a wrong one turns the box red); step 2 takes the
 * new one twice. Done, it closes back to the page.
 */
export function ProfileInfoPasswordSheet({ actions, onClose }: { actions: ProfileInfoPasswordActions; onClose(): void }) {
  const styles = useGuideStyles(createStyles);
  // The guide sheet's slide in and out, with this sheet's own layout (founder option B, 2026-10-23).
  const sheetMotion = useGuideSheetMotion({ visible: true });
  const insets = useSafeAreaInsets();
  // Each opening gets its own steps. Opened again while it still slides out,
  // this is the same pop-up, so the old steps, and a save sent before the
  // close, would carry into the new opening, and that save's answer could close
  // it. A new key starts the steps afresh and drops that answer.
  const [opening, setOpening] = useState(0);
  const [shown, setShown] = useState(sheetMotion.visible);
  if (shown !== sheetMotion.visible) {
    setShown(sheetMotion.visible);
    if (sheetMotion.visible) setOpening((count) => count + 1);
  }

  return (
    <Modal animationType="none" onDismiss={sheetMotion.onModalDismiss} onRequestClose={onClose} transparent visible={sheetMotion.mounted}>
      {/* Sliding out, it takes no taps (as GuideSheet). */}
      <View style={[styles.dim, { pointerEvents: sheetMotion.visible ? "auto" : "none" }]}>
        <Animated.View style={[StyleSheet.absoluteFill, styles.dimLayer, sheetMotion.dimStyle]} />
        <Pressable accessible={false} onPress={onClose} style={styles.grow} />
        <Animated.View
          onLayout={sheetMotion.onPanelLayout}
          style={[styles.sheet, { paddingBottom: 40 + insets.bottom }, sheetMotion.panelStyle]}
          testID="profile-info-password-sheet"
        >
          <View style={styles.handle} />
          <PasswordSteps actions={actions} key={opening} onClose={onClose} />
          {/* Notices while the pop-up is open sit just above it, not behind its modal (as GuideSheet). */}
          {sheetMotion.visible ? <ToastSheetSlot /> : null}
        </Animated.View>
      </View>
    </Modal>
  );
}

/** The pop-up's title and its two steps, for one opening. */
function PasswordSteps({ actions, onClose }: { actions: ProfileInfoPasswordActions; onClose(): void }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const [step, setStep] = useState<1 | 2>(1);
  const [current, setCurrent] = useState("");
  const [wrong, setWrong] = useState(false);
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [stepError, setStepError] = useState<"short" | "mismatch" | null>(null);
  const [busy, setBusy] = useState(false);
  // A save's answer belongs to the opening that sent it. Once these steps have
  // gone (the pop-up closed while the save was out, then went or was opened
  // again), a late answer must not close the pop-up the member has open now.
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const confirm = async () => {
    setBusy(true);
    const result = await actions.confirmCurrent(current);
    setBusy(false);
    if (result === "ok") {
      setStep(2);
      return;
    }
    setWrong(result === "wrong");
  };

  const change = async () => {
    const error = passwordStepError(next, again);
    setStepError(error);
    if (error) return;
    setBusy(true);
    const saved = await actions.change(next);
    if (!live.current) return;
    setBusy(false);
    if (saved) onClose();
  };

  return (
    <>
      <View style={styles.head}>
        <View style={styles.headWords}>
          <GText accessibilityRole="header" bold size={22}>
            {tc(COPY.passwordTitle)}
          </GText>
          <GText color={g.ink2} size={12}>
            {tc(step === 1 ? COPY.passwordStep1 : COPY.passwordStep2)}
          </GText>
        </View>
        <GuideRoundButton accessibilityLabel={tc("Close")} icon={X} onPress={onClose} />
      </View>
      {/* Each step keyed: the eye on the current password never carries into the new one. */}
      {step === 1 ? (
        <View key="current" style={styles.body}>
          <PasswordBox
            error={wrong}
            label={tc(COPY.currentPassword)}
            onChange={(value) => {
              setCurrent(value);
              setWrong(false);
            }}
            testID="profile-info-password-current"
            value={current}
          />
          {wrong ? <Alert text={tc(COPY.wrongPassword)} /> : null}
          <View style={styles.forgotRow}>
            <MotionPressable hoverLift={false} accessibilityRole="button" onPress={actions.onForgot} style={styles.forgot} testID="profile-info-password-forgot">
              <GText color={g.greenText} size={14}>
                {tc(COPY.forgotPassword)}
              </GText>
            </MotionPressable>
          </View>
          <GuideButton disabled={!current} label={tc(COPY.confirm)} loading={busy} onPress={() => void confirm()} style={styles.mainAfterLink} testID="profile-info-password-confirm" />
        </View>
      ) : (
        <View key="new" style={styles.body}>
          <PasswordBox error={stepError === "short"} label={tc(COPY.newPassword)} onChange={setNext} testID="profile-info-password-new" value={next} />
          <GText color={stepError === "short" ? g.red : g.ink2} size={12} style={styles.hint}>
            {tc(COPY.passwordHint)}
          </GText>
          <View style={styles.second}>
            <PasswordBox error={stepError === "mismatch"} label={tc(COPY.confirmNewPassword)} onChange={setAgain} testID="profile-info-password-again" value={again} />
            {stepError === "mismatch" ? <Alert text={tc(COPY.passwordMismatch)} /> : null}
          </View>
          <GuideButton disabled={!next || !again} label={tc(COPY.passwordTitle)} loading={busy} onPress={() => void change()} style={styles.mainAfterFields} testID="profile-info-password-save" />
        </View>
      )}
    </>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    alert: { alignItems: "flex-start", flexDirection: "row", gap: 6, marginTop: 8 },
    body: { marginTop: 16 },
    box: { alignItems: "center", backgroundColor: g.card, borderRadius: 12, flexDirection: "row", height: 52 },
    dim: { flex: 1, justifyContent: "flex-end" },
    dimLayer: { backgroundColor: g.dim, pointerEvents: "none" },
    eye: { alignItems: "center", height: 44, justifyContent: "center", marginRight: 4, width: 44 },
    field: { gap: 8 },
    forgot: { alignItems: "center", justifyContent: "center", minHeight: 44, minWidth: 44 },
    forgotRow: { alignItems: "flex-start" },
    grow: { flex: 1 },
    handle: { alignSelf: "center", backgroundColor: g.lineStrong, borderRadius: GUIDE_ROUND, height: 5, marginBottom: 8, width: 36 },
    head: { alignItems: "flex-start", flexDirection: "row", gap: 8 },
    headWords: { flex: 1, gap: 2 },
    hint: { marginTop: 8 },
    input: { color: g.ink, flex: 1, fontSize: 16, height: 48, minWidth: 0, paddingHorizontal: 16 },
    mainAfterFields: { marginTop: 24 },
    mainAfterLink: { marginTop: 16 },
    second: { marginTop: 16 },
    sheet: { backgroundColor: g.card, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 16, paddingTop: 8 },
  });
