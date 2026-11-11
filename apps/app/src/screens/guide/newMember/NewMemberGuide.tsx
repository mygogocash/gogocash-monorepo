import { useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { ProfileAvatarImage } from "@mobile/components/ProfileAvatarImage";
import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE_EDGE, GUIDE_ROUND, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { TextInput } from "@mobile/theme/AppText";
import { ChevronRight, Edit2, Plus, User, Wallet } from "@mobile/theme/icons";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";

import { usernameProblem, usernameToSave } from "./newMemberModel";

const PHOTO = 96;

export type NewMemberGuideProps = {
  /** The saved photo, or null before one is added. */
  avatarUrl: string | null;
  photoBusy: boolean;
  /** Picks a photo and saves it straight away. */
  onPickPhoto(): void;
  /** The name already on the account ("" when none). */
  savedUsername: string;
  onSaveUsername(name: string): Promise<void>;
  /** Opens the real add-payout page. */
  onAddPayout(): void;
  /** Start shopping, and Skip: both go Home. */
  onStart(): void;
};

type NameError = "tooShort" | "saveFailed" | null;

/**
 * The new-member page, design A (owner picked 2026-10-09; canvas "สมาชิกใหม่ ·
 * หน้าแรกหลังสมัคร" NewMember1–2). Everything saves itself and everything is
 * optional: the photo uploads when picked, the name when the field is left,
 * and before any way off the page — the payout row opens the real add-payout
 * page and the member goes Home from there, never back here.
 */
export function NewMemberGuide({
  avatarUrl,
  onAddPayout,
  onPickPhoto,
  onSaveUsername,
  onStart,
  photoBusy,
  savedUsername,
}: NewMemberGuideProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const [name, setName] = useState(savedUsername);
  const [focused, setFocused] = useState(false);
  const [nameError, setNameError] = useState<NameError>(null);
  const [leaving, setLeaving] = useState(false);
  const savedRef = useRef(savedUsername);

  /** Saves a new valid name; false when the member must stay to fix it. */
  const commitName = async (): Promise<boolean> => {
    if (usernameProblem(name)) {
      setNameError("tooShort");
      return false;
    }
    const next = usernameToSave(name, savedRef.current);
    if (next === null) {
      setNameError(null);
      return true;
    }
    try {
      await onSaveUsername(next);
      savedRef.current = next;
      setNameError(null);
      return true;
    } catch {
      setNameError("saveFailed");
      return false;
    }
  };

  const leaveTo = async (go: () => void) => {
    if (leaving) return;
    setLeaving(true);
    try {
      if (await commitName()) go();
    } finally {
      setLeaving(false);
    }
  };

  const hint =
    nameError === "tooShort"
      ? tc("Username must be at least 3 characters.")
      : nameError === "saveFailed"
        ? tc("Something went wrong. Please try again.")
        : tc("Friends you invite will see this name and photo");

  return (
    <View style={styles.root} testID="guide-new-member-screen">
      <KeyboardAwareScreen
        contentContainerStyle={[
          styles.page,
          { paddingBottom: insets.bottom + 40, paddingTop: insets.top },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.topBar}>
          <MotionPressable
            hoverLift={false}
            accessibilityRole="link"
            disabled={leaving}
            onPress={() => void leaveTo(onStart)}
            style={styles.link}
          >
            <GText
              bold
              color={g.greenText}
              size={14}
              style={styles.underline}
            >
              {tc("Skip")}
            </GText>
          </MotionPressable>
        </View>
        <GText accessibilityRole="header" bold size={22} style={styles.centre}>
          {tc("Set up your profile")}
        </GText>
        <GText
          color={g.ink2}
          size={14}
          style={[styles.centre, styles.subtitle]}
        >
          {tc("Takes under a minute. You can skip for now.")}
        </GText>
        <MotionPressable
          hoverLift={false}
          accessibilityLabel={tc(
            avatarUrl ? "Change photo" : "Add profile photo",
          )}
          accessibilityRole="button"
          accessibilityState={{ busy: photoBusy }}
          disabled={photoBusy}
          onPress={onPickPhoto}
          style={styles.photo}
        >
          {avatarUrl ? (
            <ProfileAvatarImage
              accessibilityLabel=""
              avatarUrl={avatarUrl}
              size={PHOTO}
            />
          ) : (
            <View style={styles.photoEmpty}>
              <User color={g.green} size={PHOTO / 2} />
            </View>
          )}
          {photoBusy ? (
            <View style={styles.photoBusy}>
              <ActivityIndicator color={g.white} />
            </View>
          ) : null}
          <View
            style={styles.badge}
            testID={
              avatarUrl ? "new-member-photo-edit" : "new-member-photo-add"
            }
          >
            {avatarUrl ? (
              <Edit2 color={g.white} size={16} weight="bold" />
            ) : (
              <Plus color={g.white} size={16} weight="bold" />
            )}
          </View>
        </MotionPressable>
        <View style={styles.field}>
          <GText bold size={14}>
            {tc("Username")}
          </GText>
          <TextInput
            accessibilityLabel={tc("Username")}
            autoCapitalize="none"
            editable={!leaving}
            onBlur={() => {
              setFocused(false);
              void commitName();
            }}
            onChangeText={(value) => {
              setName(value);
              if (nameError) setNameError(null);
            }}
            onFocus={() => setFocused(true)}
            placeholder={tc("The name people see in the app")}
            placeholderTextColor={g.ink3}
            returnKeyType="done"
            // The box's own edge shows focus; the browser's ring stays off (as GuideSearch).
            style={[
              styles.input,
              {
                borderColor: nameError
                  ? g.red
                  : focused || name.length > 0
                    ? g.greenText
                    : g.line,
              },
              { outlineStyle: "none" } as never,
            ]}
            value={name}
          />
          <GText
            accessibilityRole={nameError ? "alert" : undefined}
            color={nameError ? g.red : g.ink3}
            size={12}
          >
            {hint}
          </GText>
        </View>
        <View style={styles.sectionHead}>
          <GText bold size={16}>
            {tc("Payout method")}
          </GText>
          <GText color={g.ink3} size={12}>
            {tc("Optional")}
          </GText>
        </View>
        <MotionPressable
          hoverLift={false}
          pressScale={motion.scale.subtlePress}
          accessibilityLabel={`${tc("Add a payout method")}, ${tc("PromptPay or bank account")}`}
          accessibilityRole="button"
          disabled={leaving}
          onPress={() => void leaveTo(onAddPayout)}
          pressedTint={g.surface}
          style={[
            styles.payout,
          ]}
          testID="new-member-payout"
        >
          <View style={styles.payoutIcon}>
            <Wallet color={g.green} size={24} />
          </View>
          <View style={styles.payoutWords}>
            <GText bold size={16}>
              {tc("Add a payout method")}
            </GText>
            <GText color={g.ink2} size={12}>
              {tc("PromptPay or bank account")}
            </GText>
          </View>
          <ChevronRight color={g.ink3} size={20} />
        </MotionPressable>
        <GText color={g.ink3} size={12} style={styles.later}>
          {tc("You can add a payout method now or when you first withdraw.")}
        </GText>
        <GuideButton
          disabled={leaving}
          haptic="navigate"
          label={tc("Start shopping")}
          onPress={() => void leaveTo(onStart)}
          style={styles.start}
          testID="new-member-start"
        />
      </KeyboardAwareScreen>
    </View>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    badge: {
      alignItems: "center",
      backgroundColor: g.button,
      borderColor: g.card,
      borderRadius: GUIDE_ROUND,
      borderWidth: 2,
      bottom: -2,
      height: 32,
      justifyContent: "center",
      position: "absolute",
      right: -2,
      width: 32,
    },
    centre: {
      alignSelf: "center",
      textAlign: "center",
    },
    field: {
      gap: 8,
      marginTop: 24,
    },
    input: {
      backgroundColor: g.card,
      borderRadius: 12,
      borderWidth: 1,
      color: g.ink,
      fontSize: 16,
      height: 52,
      paddingHorizontal: 16,
    },
    later: { marginTop: 8 },
    link: { alignItems: "center", justifyContent: "center", minHeight: 44 },
    page: { paddingHorizontal: GUIDE_EDGE },
    payout: {
      alignItems: "center",
      backgroundColor: g.card,
      borderColor: g.line,
      borderRadius: 16,
      borderWidth: 1,
      flexDirection: "row",
      gap: 12,
      marginTop: 8,
      minHeight: 64,
      paddingHorizontal: 16,
      paddingVertical: 12,
    },
    payoutIcon: {
      alignItems: "center",
      backgroundColor: g.tint,
      borderRadius: 12,
      height: 44,
      justifyContent: "center",
      width: 44,
    },
    payoutWords: { flex: 1 },
    photo: { alignSelf: "center", height: PHOTO, marginTop: 24, width: PHOTO },
    photoBusy: {
      alignItems: "center",
      backgroundColor: g.dim,
      borderRadius: GUIDE_ROUND,
      bottom: 0,
      justifyContent: "center",
      left: 0,
      position: "absolute",
      right: 0,
      top: 0,
    },
    photoEmpty: {
      alignItems: "center",
      backgroundColor: g.tint,
      borderRadius: GUIDE_ROUND,
      height: PHOTO,
      justifyContent: "center",
      width: PHOTO,
    },
    root: { backgroundColor: g.page, flex: 1 },
    sectionHead: {
      alignItems: "baseline",
      flexDirection: "row",
      gap: 8,
      marginTop: 24,
    },
    start: { marginTop: 24 },
    subtitle: { marginTop: 4 },
    topBar: {
      alignItems: "flex-end",
      height: 44,
      justifyContent: "center",
      marginBottom: 8,
    },
    underline: { textDecorationLine: "underline" },
  });
