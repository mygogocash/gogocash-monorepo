import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { SpringPressable } from "@mobile/components/SpringPressable";
import { announcePolitely } from "@mobile/a11y/announce";
import {
  inviteAnswerPromisesBonus,
  referralCashBonusPercent,
  useReferralProgramme,
  type InviteAnswerBonus,
} from "@mobile/api/referralProgramme";
import { StatusChip } from "@mobile/components/v2/StatusChip";
import { SurfaceCard } from "@mobile/components/v2/SurfaceCard";
import { useCopy } from "@mobile/i18n/useCopy";
import { AuthPrimaryButtonV2 } from "@mobile/screens/v2/auth/AuthPrimaryButtonV2";
import {
  AuthDecorative,
  AuthMessageLine,
  AuthTextButtonV2,
} from "@mobile/screens/v2/auth/authV2Parts";
import { Text, TextInput } from "@mobile/theme/AppText";
import { Check, ChevronDown, ChevronUp } from "@mobile/theme/icons";
import { motion } from "@mobile/theme/motion";
import { useTheme } from "@mobile/theme/ThemeProvider";
import {
  v2Space,
  v2StatusTone,
  v2Surfaces,
  v2Type,
} from "@mobile/theme/v2Tokens";

import type { NameInviterSource } from "./nameInviterClient";
import { NAME_INVITER_COPY as COPY } from "./nameInviterCopy";
import { payablePercent } from "./referralRewardCards";
import {
  useNameInviter,
  type NameInviterFeedback,
  type UseNameInviterOptions,
} from "./useNameInviter";

/**
 * The sentence for each answer; the Invite friends design's code sheet says the same.
 *
 * `bonus` is what the surface knows about the inviter's cash bonus (#3101). The
 * success line promises it by the member's own sign-up stamp when the API
 * reported one, else by the live switch (inviteAnswerPromisesBonus). Not
 * promised, success confirms who was named and promises nothing.
 */
export function feedbackCopy(feedback: NameInviterFeedback, bonus: InviteAnswerBonus): string {
  switch (feedback.kind) {
    case "success":
      if (!inviteAnswerPromisesBonus(feedback.bonusEligible, bonus)) {
        return feedback.inviterName ? COPY.found : COPY.successNoBonus;
      }
      return feedback.inviterName ? COPY.successNamed : COPY.success;
    case "closed":
      return feedback.reason === "already_referred"
        ? COPY.alreadyReferred
        : COPY.windowClosed;
    case "retry":
      switch (feedback.reason) {
        case "not_found":
          return COPY.missed;
        case "self_referral":
          return COPY.selfReferral;
        case "referral_cycle":
          return COPY.referralCycle;
        case "rate_limited":
          return COPY.rateLimited;
        case "error":
          return COPY.error;
        default:
          return COPY.unknown;
      }
  }
}

export type NameInviterCardProps = {
  /**
   * `post_signup`: the open card on You're in, with Skip.
   * `referral_page`: a "Have an invite code?" row that opens the same entry.
   */
  source: NameInviterSource;
  /** Injectable for tests. */
  submit?: UseNameInviterOptions["submit"];
  /** Injectable for tests. */
  lookUp?: UseNameInviterOptions["lookUp"];
};

/*
 * "Did a friend invite you?" (owner 2026-09-29), asked AFTER sign-up instead of
 * as a typed field on the sign-in screen. One component for both places it is
 * asked; the rules live in useNameInviter.
 *
 * The code is checked live, so the friend sees who they are naming before they
 * confirm. Every answer has its own sentence, spoken to screen readers as it
 * appears. Nothing animates (Reduce Motion needs no case), every control is at
 * least 44pt, and colours come from the v2 tokens for both themes.
 */
export function NameInviterCard({
  source,
  submit,
  lookUp,
}: NameInviterCardProps) {
  const { colors } = useTheme();
  const surfaces = v2Surfaces(colors);
  const danger = v2StatusTone(colors, "danger");
  const success = v2StatusTone(colors, "success");
  const tc = useCopy();
  const invite = useNameInviter({ source, lookUp, submit });
  // #3101 — the success line promises the inviter a bonus by the member's own
  // sign-up stamp when the API reports it, else only while the admin switch is
  // on; either way only with a payable percentage known.
  const programme = useReferralProgramme();
  const bonus: InviteAnswerBonus = {
    live: referralCashBonusPercent(programme) !== null,
    payable: payablePercent(programme?.percent) !== null,
  };
  const [rowOpen, setRowOpen] = useState(false);
  const isRow = source === "referral_page";

  const lookupText =
    invite.lookup === "checking"
      ? tc(COPY.checking)
      : invite.lookup === "found" && invite.inviterName
        ? tc(COPY.found, { name: invite.inviterName })
        : invite.lookup === "missed"
          ? tc(COPY.missed)
          : null;
  const feedbackText = invite.feedback
    ? tc(feedbackCopy(invite.feedback, bonus), {
        name:
          invite.feedback.kind === "success"
            ? (invite.feedback.inviterName ?? "")
            : "",
      })
    : null;

  // Spoken once per change: the lookup result, then Confirm's answer. This is
  // the only announcement (no live region on the same text, which would make
  // TalkBack read it twice), and unlike a live region it reaches VoiceOver.
  const spokenRef = useRef<string | null>(null);
  const announcement =
    feedbackText ?? (invite.lookup === "checking" ? null : lookupText);
  useEffect(() => {
    if (!announcement || announcement === spokenRef.current) return;
    spokenRef.current = announcement;
    try {
      announcePolitely(announcement);
    } catch {
      // A missing announcer must never break the card.
    }
  }, [announcement]);

  if (!invite.hydrated || invite.hidden) return null;

  const lineColor =
    invite.lookup === "missed" || invite.feedback?.kind === "retry"
      ? danger.fg
      : invite.lookup === "found"
        ? success.fg
        : colors.border;

  const entry = invite.done ? null : (
    <View style={styles.entry}>
      <Text style={[styles.label, { color: colors.muted }]}>
        {tc(COPY.label)}
      </Text>
      <TextInput
        accessibilityLabel={tc(COPY.label)}
        autoCapitalize="characters"
        autoCorrect={false}
        editable={!invite.submitting}
        maxLength={256}
        onChangeText={invite.onChangeText}
        onSubmitEditing={invite.confirm}
        placeholder={tc(COPY.label)}
        placeholderTextColor={colors.placeholder}
        returnKeyType="done"
        style={[
          styles.input,
          {
            backgroundColor: colors.field,
            borderColor: lineColor,
            color: surfaces.inkStrong,
          },
        ]}
        testID="name-inviter-input"
        value={invite.typed}
      />
      <View style={styles.status} testID="name-inviter-lookup">
        {invite.lookup === "checking" ? (
          <View style={styles.checkingRow}>
            <ActivityIndicator color={colors.muted} size="small" />
            <Text style={[styles.caption, { color: colors.muted }]}>
              {lookupText}
            </Text>
          </View>
        ) : invite.lookup === "found" && lookupText ? (
          <StatusChip
            label={lookupText}
            testID="name-inviter-found"
            tone="success"
          />
        ) : invite.lookup === "missed" && lookupText && !invite.feedback ? (
          <AuthMessageLine
            kind="alert"
            testID="name-inviter-missed"
            text={lookupText}
          />
        ) : null}
      </View>
      {invite.feedback?.kind === "retry" && feedbackText ? (
        <AuthMessageLine
          kind="alert"
          testID="name-inviter-feedback"
          text={feedbackText}
        />
      ) : null}
      <View style={styles.actions}>
        <AuthPrimaryButtonV2
          busy={invite.submitting}
          disabled={!invite.canConfirm}
          label={tc(COPY.confirm)}
          onPress={invite.confirm}
          testID="name-inviter-confirm"
        />
        {isRow ? null : (
          <AuthTextButtonV2
            disabled={invite.submitting}
            label={tc(COPY.skip)}
            onPress={invite.skip}
            testID="name-inviter-skip"
          />
        )}
      </View>
    </View>
  );

  const doneLine =
    invite.done && feedbackText ? (
      <View style={styles.doneRow} testID="name-inviter-feedback">
        {invite.feedback?.kind === "success" ? (
          <AuthDecorative>
            <Check color={success.fg} size={18} weight="bold" />
          </AuthDecorative>
        ) : null}
        <Text style={[styles.doneText, { color: surfaces.inkStrong }]}>
          {feedbackText}
        </Text>
      </View>
    ) : null;

  if (isRow) {
    const Chevron = rowOpen ? ChevronUp : ChevronDown;
    return (
      <SurfaceCard style={styles.card} testID="name-inviter-row">
        {invite.done ? (
          doneLine
        ) : (
          <>
            <SpringPressable
              accessibilityLabel={tc(COPY.rowToggle)}
              accessibilityRole="button"
              accessibilityState={{ expanded: rowOpen }}
              // react-native-web reads the expanded state from aria-expanded.
              aria-expanded={rowOpen}
              contentStyle={styles.rowToggle}
              onPress={() => setRowOpen((open) => !open)}
              pressScale={motion.scale.subtlePress}
              testID="name-inviter-row-toggle"
            >
              <Text
                style={[styles.rowToggleText, { color: surfaces.inkStrong }]}
              >
                {tc(COPY.rowToggle)}
              </Text>
              <AuthDecorative>
                <Chevron color={colors.muted} size={18} />
              </AuthDecorative>
            </SpringPressable>
            {rowOpen ? (
              <>
                <Text style={[styles.body, { color: colors.muted }]}>
                  {tc(COPY.body)}
                </Text>
                {entry}
              </>
            ) : null}
          </>
        )}
      </SurfaceCard>
    );
  }

  return (
    <SurfaceCard style={styles.card} testID="name-inviter-card">
      <Text
        accessibilityRole="header"
        style={[styles.title, { color: surfaces.inkStrong }]}
      >
        {tc(COPY.title)}
      </Text>
      {invite.done ? (
        doneLine
      ) : (
        <>
          <Text style={[styles.body, { color: colors.muted }]}>
            {tc(COPY.body)}
          </Text>
          {entry}
        </>
      )}
    </SurfaceCard>
  );
}

const styles = StyleSheet.create({
  card: {
    alignSelf: "stretch",
    gap: v2Space.xs,
    padding: v2Space.md,
  },
  title: {
    ...v2Type.title,
  },
  body: {
    ...v2Type.body,
  },
  entry: {
    gap: v2Space.xs,
    marginTop: v2Space.xxs,
  },
  label: {
    ...v2Type.label,
  },
  /*
   * The locked default text box (founder, 2026-08-14): 44 tall, 16 corner,
   * 1.5 edge, 16 inside. Born adopted: this card is new.
   */
  input: {
    borderRadius: 16,
    borderWidth: 1.5,
    fontSize: 17,
    fontWeight: "600",
    letterSpacing: 2,
    minHeight: 44,
    paddingHorizontal: 16,
  },
  status: {
    minHeight: v2Space.lg,
  },
  checkingRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.xs,
  },
  caption: {
    ...v2Type.caption,
  },
  actions: {
    gap: v2Space.xxs,
    marginTop: v2Space.xxs,
  },
  doneRow: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: v2Space.xs,
  },
  doneText: {
    ...v2Type.body,
    flexShrink: 1,
    fontWeight: "600",
  },
  rowToggle: {
    alignItems: "center",
    flexDirection: "row",
    gap: v2Space.xs,
    justifyContent: "space-between",
    minHeight: 44,
  },
  rowToggleText: {
    ...v2Type.body,
    flexShrink: 1,
    fontWeight: "600",
  },
});
