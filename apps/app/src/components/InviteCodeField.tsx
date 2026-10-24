import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type TextStyle,
} from "react-native";

import {
  type InviterCard,
  isCompleteInviteCode,
  lookUpInviter,
  normalizeInviteCode,
} from "@mobile/auth/inviterLookup";
import { referralCashBonusPercent, useReferralProgramme } from "@mobile/api/referralProgramme";
import { captureReferralId, peekPendingReferralId } from "@mobile/auth/pendingReferral";
import { getMobileEnv } from "@mobile/config/env";
import { useCopy } from "@mobile/i18n/useCopy";
import { Text, TextInput } from "@mobile/theme/AppText";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * "Did a friend invite you?" — on the sign-up form (owner call, 2026-09-17/18).
 *
 * An invite is remembered on the friend's own phone, and that memory has to
 * survive LINE, a browser, an app install and a sign-up. When it does not, the
 * inviter earns nothing and nobody finds out for weeks. A typed code survives
 * all of it — and it is the FRIEND vouching rather than the inviter asserting,
 * which is the strongest evidence this programme can collect.
 *
 * WHERE IT SITS. Under the phone number, with the FIELDS. The first attempt put
 * it below the primary button among the links, where three dividing rules
 * already stack; it read as clutter because it was. It carries no rule of its
 * own for the same reason.
 *
 * THE BOX HAS NO SHAPE OF ITS OWN. Every size here is copied from the control
 * the owner pointed at on the live screen — 44 tall, 16 corner, 2 edge, 16
 * inside, text at 17. The neighbouring controls are the reference and are never
 * altered to suit this one; this one matches them.
 *
 * A LINK NOW OPENS IT RATHER THAN HIDING IT (owner call 2026-09-18). It used to
 * disappear for anyone who arrived from a link, on the grounds that they were
 * already attributed — but invisible is exactly how an invite goes missing
 * without anybody noticing. Arriving from a link now shows the code and who it
 * belongs to, so the friend can see it worked before they sign up.
 *
 * IT NEVER BLOCKS SIGNING UP. Wrong code, slow network, no answer at all and
 * they carry on. An invite is not worth a lost customer, and the same question
 * can be answered from their own referral page for thirty days afterwards.
 */

/** Long enough that a six-character code is typed, short enough to feel live. */
const LOOKUP_DEBOUNCE_MS = 400;

export type InviteCodeFieldProps = {
  /** Injectable for tests; production reads the app env. */
  apiUrl?: string | null;
  /** Injectable for tests; production reads the stored pending invite. */
  readPendingReferral?: () => Promise<string | null>;
  onAttached?: (code: string) => void;
  /**
   * For a host whose own controls have another shape, so the field can still
   * match ITS neighbours, as the rule above asks, without being forked: the
   * design-mix sign-in passes its 52 box (radius 12 at 1px) and its words
   * here. The found and missed edge colours still win over `input`.
   */
  appearance?: {
    input?: StyleProp<TextStyle>;
    toggleText?: StyleProp<TextStyle>;
    toggleMark?: StyleProp<TextStyle>;
    placeholderTextColor?: string;
  };
};

export function InviteCodeField({
  apiUrl,
  readPendingReferral = peekPendingReferralId,
  onAttached,
  appearance,
}: InviteCodeFieldProps) {
  const tc = useCopy();
  const styles = useThemedStyles(createStyles);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [checking, setChecking] = useState(false);
  const [inviter, setInviter] = useState<InviterCard | null>(null);
  const [missed, setMissed] = useState(false);
  // #3101 — the switch at the moment of sign-up decides whether the inviter
  // earns anything from this account, so the line below shows only while it
  // is on; off or not known yet, the field promises nothing.
  const bonus = referralCashBonusPercent(useReferralProgramme()) !== null;

  const resolvedApiUrl = useMemo(
    () => (apiUrl === undefined ? getMobileEnv().apiUrl : apiUrl),
    [apiUrl],
  );

  /*
   * Arriving from a link opens the section with the code already in it. The
   * lookup below then runs exactly as it would for a typed code, so the friend
   * sees the same confirmation either way — one path through this component,
   * not two.
   */
  useEffect(() => {
    let alive = true;
    void readPendingReferral().then((pending) => {
      const code = normalizeInviteCode(pending ?? "");
      if (!alive || !isCompleteInviteCode(code)) return;
      setTyped(code);
      setOpen(true);
    });
    return () => {
      alive = false;
    };
  }, [readPendingReferral]);

  /*
   * Guards a late answer from overwriting a newer one. Someone fixing a typo
   * fires a second lookup while the first is still in flight, and without this
   * the slower, older reply wins and the field contradicts what they typed.
   */
  const requestRef = useRef(0);

  const code = normalizeInviteCode(typed);
  const ready = isCompleteInviteCode(code);

  useEffect(() => {
    if (!open) return;
    if (!ready) {
      setChecking(false);
      setInviter(null);
      setMissed(false);
      return;
    }

    const ticket = ++requestRef.current;
    setChecking(true);
    setMissed(false);

    const timer = setTimeout(() => {
      void lookUpInviter({ apiUrl: resolvedApiUrl, code }).then((found) => {
        if (ticket !== requestRef.current) return;
        setChecking(false);
        setInviter(found);
        setMissed(!found);
        if (found) {
          /*
           * Written into the SAME store the link writes to, which is why every
           * sign-in method picks it up without one of them being touched.
           */
          captureReferralId(code);
          onAttached?.(code);
        }
      });
    }, LOOKUP_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [code, onAttached, open, ready, resolvedApiUrl]);

  const toggle = useCallback(() => setOpen((was) => !was), []);

  return (
    <View style={styles.wrap}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={toggle}
        style={styles.toggle}
      >
        <Text style={[styles.toggleText, appearance?.toggleText]}>
          {tc("Have an invite code from a friend?")}
        </Text>
        <Text style={[styles.toggleMark, appearance?.toggleMark]}>
          {open ? "−" : "+"}
        </Text>
      </Pressable>

      {open ? (
        <View style={styles.panel}>
          <TextInput
            accessibilityLabel={tc("Your friend's invite code")}
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={12}
            onChangeText={setTyped}
            placeholder={tc("Your friend's invite code")}
            placeholderTextColor={appearance?.placeholderTextColor}
            style={[
              styles.input,
              appearance?.input,
              inviter ? styles.inputFound : null,
              missed ? styles.inputMissed : null,
            ]}
            value={typed}
          />

          {checking ? (
            <View style={styles.statusRow}>
              <ActivityIndicator size="small" />
              <Text style={styles.status}>{tc("Checking…")}</Text>
            </View>
          ) : null}

          {inviter ? (
            <View style={styles.found}>
              {inviter.picture ? (
                <Image
                  accessibilityLabel={tc("{name}'s profile picture", {
                    name: inviter.username,
                  })}
                  source={{ uri: inviter.picture }}
                  style={styles.avatar}
                />
              ) : (
                <View style={styles.avatarFallback}>
                  <Text style={styles.avatarInitial}>
                    {inviter.username.slice(0, 1).toUpperCase()}
                  </Text>
                </View>
              )}
              <Text style={styles.foundName}>
                {tc("{name} invited you", { name: inviter.username })}
              </Text>
            </View>
          ) : null}

          {missed ? (
            <Text accessibilityRole="alert" style={styles.missed}>
              {tc("We don't know that code. Check it with your friend.")}
            </Text>
          ) : null}

          {bonus ? (
            <Text style={styles.help}>
              {tc("Whoever invited you earns a bonus from your shopping.")}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    /*
     * Stretched rather than shrink-wrapped: the sign-up form centres its
     * children, so without this the row is only as wide as its text and the
     * mark sits jammed against the question instead of at the edge the member
     * reaches for.
     */
    wrap: { alignSelf: "stretch", gap: spacing.xs, width: "100%" },
    /*
     * No rule of its own. The links area below the button already stacks three
     * dividing lines, and the first attempt added a fourth.
     */
    toggle: {
      alignItems: "center",
      alignSelf: "stretch",
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: 44,
    },
    toggleText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 21,
    },
    toggleMark: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
      fontWeight: "700",
    },
    panel: { gap: spacing.xs },
    /*
     * Copied from the control beside it, measured off the live screen: 44 tall,
     * 16 corner, 2 edge, 16 inside, text at 17 on a 23 line. Not the app's
     * default text box — this screen is a registered exception to that, and its
     * own neighbours are the reference here.
     */
    input: {
      backgroundColor: colors.card,
      borderColor: colors.controlLine,
      borderRadius: 16,
      borderWidth: 2,
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      height: 44,
      lineHeight: 23,
      // Web: the UA focus ring is drawn ON TOP of the border, so a rejected
      // code showed a blue "looks fine" outline around a red error message.
      // State is carried by the border, as everywhere else in this app.
      outlineColor: "transparent",
      outlineWidth: 0,
      paddingHorizontal: 16,
    },
    inputFound: { borderColor: colors.primary },
    inputMissed: { borderColor: colors.danger },
    statusRow: { alignItems: "center", flexDirection: "row", gap: spacing.xs },
    status: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 19,
    },
    found: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: 16,
      flexDirection: "row",
      gap: spacing.xs,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    avatar: { borderRadius: 999, height: 32, width: 32 },
    avatarFallback: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: 999,
      height: 32,
      justifyContent: "center",
      width: 32,
    },
    avatarInitial: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "700",
    },
    foundName: {
      color: colors.ink,
      flexShrink: 1,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: "600",
      lineHeight: 21,
    },
    missed: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 19,
    },
    help: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 19,
    },
  });
}
