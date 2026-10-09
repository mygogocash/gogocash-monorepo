import { useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { KeyboardAwareScreen } from "@mobile/components/KeyboardAwareScreen";
import { ProfileAvatarImage } from "@mobile/components/ProfileAvatarImage";
import { GuideButton } from "@mobile/design/guide/GuideControls";
import { GText } from "@mobile/design/guide/GuideText";
import {
  GUIDE,
  GUIDE_EDGE,
  GUIDE_ROUND,
} from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { TextInput } from "@mobile/theme/AppText";
import { ChevronRight, Edit2, Plus, User, Wallet } from "@mobile/theme/icons";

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
          <Pressable
            accessibilityRole="link"
            disabled={leaving}
            onPress={() => void leaveTo(onStart)}
            style={styles.link}
          >
            <GText
              bold
              color={GUIDE.greenText}
              size={14}
              style={styles.underline}
            >
              {tc("Skip")}
            </GText>
          </Pressable>
        </View>
        <GText accessibilityRole="header" bold size={22} style={styles.centre}>
          {tc("Set up your profile")}
        </GText>
        <GText
          color={GUIDE.ink2}
          size={14}
          style={[styles.centre, styles.subtitle]}
        >
          {tc("Takes under a minute. You can skip for now.")}
        </GText>
        <Pressable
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
              <User color={GUIDE.greenText} size={PHOTO / 2} />
            </View>
          )}
          {photoBusy ? (
            <View style={styles.photoBusy}>
              <ActivityIndicator color={GUIDE.white} />
            </View>
          ) : null}
          <View
            style={styles.badge}
            testID={
              avatarUrl ? "new-member-photo-edit" : "new-member-photo-add"
            }
          >
            {avatarUrl ? (
              <Edit2 color={GUIDE.white} size={16} weight="bold" />
            ) : (
              <Plus color={GUIDE.white} size={16} weight="bold" />
            )}
          </View>
        </Pressable>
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
            placeholderTextColor={GUIDE.ink3}
            returnKeyType="done"
            // The box's own edge shows focus; the browser's ring stays off (as GuideSearch).
            style={[
              styles.input,
              {
                borderColor: nameError
                  ? GUIDE.red
                  : focused || name.length > 0
                    ? GUIDE.greenText
                    : GUIDE.line,
              },
              { outlineStyle: "none" } as never,
            ]}
            value={name}
          />
          <GText
            accessibilityRole={nameError ? "alert" : undefined}
            color={nameError ? GUIDE.red : GUIDE.ink3}
            size={12}
          >
            {hint}
          </GText>
        </View>
        <View style={styles.sectionHead}>
          <GText bold size={16}>
            {tc("Payout method")}
          </GText>
          <GText color={GUIDE.ink3} size={12}>
            {tc("Optional")}
          </GText>
        </View>
        <Pressable
          accessibilityLabel={`${tc("Add a payout method")}, ${tc("PromptPay or bank account")}`}
          accessibilityRole="button"
          disabled={leaving}
          onPress={() => void leaveTo(onAddPayout)}
          style={({ pressed }) => [
            styles.payout,
            pressed ? styles.pressed : null,
          ]}
          testID="new-member-payout"
        >
          <View style={styles.payoutIcon}>
            <Wallet color={GUIDE.greenText} size={24} />
          </View>
          <View style={styles.payoutWords}>
            <GText bold size={16}>
              {tc("Add a payout method")}
            </GText>
            <GText color={GUIDE.ink2} size={12}>
              {tc("PromptPay or bank account")}
            </GText>
          </View>
          <ChevronRight color={GUIDE.ink3} size={20} />
        </Pressable>
        <GText color={GUIDE.ink3} size={12} style={styles.later}>
          {tc("You can add a payout method now or when you first withdraw.")}
        </GText>
        <GuideButton
          disabled={leaving}
          label={tc("Start shopping")}
          onPress={() => void leaveTo(onStart)}
          style={styles.start}
          testID="new-member-start"
        />
      </KeyboardAwareScreen>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignItems: "center",
    backgroundColor: GUIDE.greenText,
    borderColor: GUIDE.white,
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
    backgroundColor: GUIDE.white,
    borderRadius: 12,
    borderWidth: 1,
    color: GUIDE.ink,
    fontSize: 16,
    height: 52,
    paddingHorizontal: 16,
  },
  later: { marginTop: 8 },
  link: { alignItems: "center", justifyContent: "center", minHeight: 44 },
  page: { paddingHorizontal: GUIDE_EDGE },
  payout: {
    alignItems: "center",
    backgroundColor: GUIDE.white,
    borderColor: GUIDE.line,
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
    backgroundColor: GUIDE.tint,
    borderRadius: 12,
    height: 44,
    justifyContent: "center",
    width: 44,
  },
  payoutWords: { flex: 1 },
  photo: { alignSelf: "center", height: PHOTO, marginTop: 24, width: PHOTO },
  photoBusy: {
    alignItems: "center",
    backgroundColor: GUIDE.dim,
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
    backgroundColor: GUIDE.tint,
    borderRadius: GUIDE_ROUND,
    height: PHOTO,
    justifyContent: "center",
    width: PHOTO,
  },
  pressed: { backgroundColor: GUIDE.surface },
  root: { backgroundColor: GUIDE.white, flex: 1 },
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
