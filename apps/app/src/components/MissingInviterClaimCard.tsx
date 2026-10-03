import { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { CustomerSectionTabs } from "@mobile/components/CustomerSectionTabs";
import { getMobileEnv } from "@mobile/config/env";
import { webReferralPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  fileReferralClaim,
  type ReferralClaimMethod,
  type ReferralClaimRefusal,
} from "@mobile/pdpa/referralClaim";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { Text, TextInput } from "@mobile/theme/AppText";
import {
  premiumPanelCardStyle,
  premiumPrimaryButtonDisabledStyle,
  premiumPrimaryButtonStyle,
  premiumPrimaryButtonTextDisabledStyle,
  premiumPrimaryButtonTextStyle,
} from "@mobile/theme/premiumPanelCard";
import { spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * "I invited this friend, and it was never counted" (C3).
 *
 * An invitation is lost more often than it looks: a link opened in one browser
 * and finished in another, or an app that strips the code. The invitation
 * happened; we never saw it.
 *
 * THE INVITER FILLS THIS IN (owner call 2026-09-17). The earlier shape put the
 * form in front of the friend, who gains nothing by completing it — in the
 * owner's words, "their earning = their effort". The friend is named by a
 * detail they handed over, and the intro says to ask them for it — a second,
 * separate consent line was removed as noise (owner call 2026-09-17).
 *
 * THE STRIP IS THE SHARED ONE. `CustomerSectionTabs` is the bordered rail the
 * founder locked on 2026-08-13, and the payout screen's private copy of that
 * shape is exactly the drift this avoids (#2758).
 *
 * THE CARD SAYS WHAT A REPORT IS, above the field. It is a request to correct a
 * record, settled by a person, paying nobody. Somebody who believes they are
 * claiming money will read a rejection very differently from somebody who knows
 * they asked us to check something.
 *
 * EVERY REFUSAL HAS ITS OWN SENTENCE, because each is a different next action:
 * details that match nobody are worth retyping, an account that already has an
 * inviter is not.
 */

const REFUSAL_COPY: Record<ReferralClaimRefusal, string> = {
  already_pending: webReferralPage.claim.refusals.already_pending,
  already_referred: webReferralPage.claim.refusals.already_referred,
  not_found: webReferralPage.claim.refusals.not_found,
  referral_cycle: webReferralPage.claim.refusals.referral_cycle,
  self_referral: webReferralPage.claim.refusals.self_referral,
};

/** Catalogue entry per method, in the order the strip shows them. */
const METHODS: ReadonlyArray<{
  copy: (typeof webReferralPage.claim.methods)[keyof typeof webReferralPage.claim.methods];
  id: ReferralClaimMethod;
}> = [
  { copy: webReferralPage.claim.methods.email, id: "email" },
  { copy: webReferralPage.claim.methods.phone, id: "phone" },
  { copy: webReferralPage.claim.methods.userId, id: "user_id" },
];

export type MissingInviterClaimCardProps = {
  /** Injectable for tests; production talks to our own backend. */
  file?: typeof fileReferralClaim;
  /** Told after every send that reached the server, refused or not. */
  onSent?: () => void;
};

export function MissingInviterClaimCard({
  file = fileReferralClaim,
  onSent,
}: MissingInviterClaimCardProps) {
  const styles = useThemedStyles(createClaimCardStyles);
  const tc = useCopy();
  const [method, setMethod] = useState<ReferralClaimMethod>("email");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [filed, setFiled] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const active = METHODS.find((entry) => entry.id === method) ?? METHODS[0];
  /* Nothing to send yet, or something already in flight. */
  const idle = busy || !value.trim();

  const items = useMemo(
    () => METHODS.map((entry) => ({ id: entry.id, label: tc(entry.copy.tab) })),
    [tc],
  );

  /*
   * Switching method clears the box and any standing message. The value typed
   * for one kind is never a valid value for the next, and a refusal about an
   * email left sitting under a phone field reads as a refusal of the phone.
   */
  const onMethodChange = useCallback((next: ReferralClaimMethod) => {
    setMethod(next);
    setValue("");
    setMessage(null);
  }, []);

  const onSubmit = useCallback(() => {
    setBusy(true);
    setMessage(null);
    void Promise.resolve()
      .then(() => file({ apiUrl: getMobileEnv().apiUrl, method, value }))
      .then((result) => {
        setBusy(false);
        // Either way the list below may have changed: a miss is recorded there,
        // and a success removes the friend from the reasons to report them.
        onSent?.();
        if (result.filed) {
          setFiled(true);
          setMessage(webReferralPage.claim.filedLabel);
          return;
        }
        // A missing reason means the request never landed. Saying "rejected"
        // there would tell somebody we refused a report we never received.
        setMessage(
          result.reason
            ? REFUSAL_COPY[result.reason]
            : webReferralPage.claim.errorLabel,
        );
      })
      .catch(() => {
        setBusy(false);
        setMessage(webReferralPage.claim.errorLabel);
      });
  }, [file, method, onSent, value]);

  return (
    <View style={styles.card}>
      <Text style={styles.title}>{tc(webReferralPage.claim.title)}</Text>
      <Text style={styles.body}>{tc(webReferralPage.claim.description)}</Text>
      <Text style={styles.body}>{tc(webReferralPage.claim.instruction)}</Text>

      {filed ? null : (
        <>
          <CustomerSectionTabs
            items={items}
            onValueChange={onMethodChange}
            value={method}
          />
          <Text style={styles.label}>{tc(active.copy.label)}</Text>
          {/* Where the friend finds it, ABOVE the box: it is an instruction for
              filling the box in, and below it read as a note on what was typed. */}
          <Text style={styles.help}>{tc(active.copy.help)}</Text>
          <TextInput
            accessibilityLabel={tc(active.copy.label)}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType={
              method === "phone"
                ? "phone-pad"
                : method === "email"
                  ? "email-address"
                  : "default"
            }
            onChangeText={setValue}
            style={styles.input}
            value={value}
          />
          <Pressable
            accessibilityRole="button"
            disabled={idle}
            onPress={onSubmit}
            style={[styles.action, idle ? styles.actionDisabled : null]}
          >
            <Text
              style={[
                styles.actionText,
                idle ? styles.actionTextDisabled : null,
              ]}
            >
              {busy
                ? tc(webReferralPage.claim.busyLabel)
                : tc(webReferralPage.claim.actionLabel)}
            </Text>
          </Pressable>
        </>
      )}

      {message ? <Text style={styles.note}>{tc(message)}</Text> : null}
    </View>
  );
}

function createClaimCardStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: premiumPanelCardStyle(colors, {
      gap: spacing.xs,
      padding: spacing.md,
    }),
    title: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: "600",
      lineHeight: 23,
    },
    body: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 17,
      lineHeight: 25,
    },
    label: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 21,
    },
    /*
     * The locked default text box (founder, 2026-08-14): 44 tall, 16 corner,
     * 1.5 edge, 16 inside. Born adopted — this card is new, so there was never
     * an older shape to migrate from.
     */
    input: {
      backgroundColor: colors.field,
      borderColor: colors.border,
      borderRadius: 16,
      borderWidth: 1.5,
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 17,
      minHeight: 44,
      paddingHorizontal: 16,
    },
    /** Where the friend finds it — the line that makes User ID askable at all. */
    help: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 19,
    },
    /*
     * The locked PRIMARY pill, not the outline shape it started with: this card
     * has one action the member came to take, and an outlined control alone on
     * a panel does not read as a button at all (owner, 2026-09-17).
     */
    action: premiumPrimaryButtonStyle(colors, { marginTop: spacing.xs }),
    actionDisabled: premiumPrimaryButtonDisabledStyle(colors),
    actionText: premiumPrimaryButtonTextStyle(colors),
    actionTextDisabled: premiumPrimaryButtonTextDisabledStyle(colors),
    note: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 21,
    },
  });
}
