import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { getMobileEnv } from "@mobile/config/env";
import { webReferralPage } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import {
  fileReferralClaim,
  type ReferralClaimRefusal,
} from "@mobile/pdpa/referralClaim";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { Text, TextInput } from "@mobile/theme/AppText";
import {
  premiumOutlineButtonStyle,
  premiumOutlineButtonTextStyle,
  premiumPanelCardStyle,
} from "@mobile/theme/premiumPanelCard";
import { spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * "Somebody invited me, and it was not counted" (C3).
 *
 * An invitation is lost more often than it looks: a link opened in one browser
 * and finished in another, or an app that strips the code on the way through.
 * The invitation happened; we never saw it, and until now there was nothing the
 * friend could do about it.
 *
 * THE CARD SAYS WHAT A CLAIM IS, above the field. It is a request to correct a
 * record, settled by a person, paying nobody. A member who believes they are
 * claiming money will read a rejection very differently from one who knows they
 * asked us to check something.
 *
 * EVERY REFUSAL HAS ITS OWN SENTENCE, because each is a different next action:
 * a wrong code is worth retyping, an account that already has an inviter is
 * not, and a closed window is neither.
 */

const REFUSAL_COPY: Record<ReferralClaimRefusal, string> = {
  already_pending: webReferralPage.claim.refusals.already_pending,
  already_referred: webReferralPage.claim.refusals.already_referred,
  self_referral: webReferralPage.claim.refusals.self_referral,
  unknown_code: webReferralPage.claim.refusals.unknown_code,
  window_closed: webReferralPage.claim.refusals.window_closed,
};

const STANDING_COPY: Record<string, string> = {
  approved: webReferralPage.claim.approvedLabel,
  pending: webReferralPage.claim.pendingLabel,
  rejected: webReferralPage.claim.rejectedLabel,
};

export type MissingInviterClaimCardProps = {
  /** Injectable for tests; production talks to our own backend. */
  file?: typeof fileReferralClaim;
  /** Where an existing claim already stands, when the screen knows. */
  standing?: string | null;
};

export function MissingInviterClaimCard({
  file = fileReferralClaim,
  standing = null,
}: MissingInviterClaimCardProps) {
  const styles = useThemedStyles(createClaimCardStyles);
  const tc = useCopy();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [filed, setFiled] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const known = standing ? STANDING_COPY[standing] : null;
    if (known) setMessage(known);
  }, [standing]);

  const onSubmit = useCallback(() => {
    setBusy(true);
    setMessage(null);
    void Promise.resolve()
      .then(() => file({ apiUrl: getMobileEnv().apiUrl, value: code }))
      .then((result) => {
        setBusy(false);
        if (result.filed) {
          setFiled(true);
          setMessage(webReferralPage.claim.filedLabel);
          return;
        }
        // A missing reason means the request never landed. Saying "rejected"
        // there would tell somebody we refused an invitation we never saw.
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
  }, [code, file]);

  // A member whose claim is settled or waiting has nothing to type. The card
  // stays, because where their request stands is the thing they came to read.
  const canFile = !filed && standing !== "pending" && standing !== "approved";

  return (
    <View style={styles.card}>
      <Text style={styles.title}>{tc(webReferralPage.claim.title)}</Text>
      <Text style={styles.body}>{tc(webReferralPage.claim.description)}</Text>

      {canFile ? (
        <>
          <Text style={styles.label}>
            {tc(webReferralPage.claim.inputLabel)}
          </Text>
          <TextInput
            accessibilityLabel={tc(webReferralPage.claim.inputLabel)}
            autoCapitalize="characters"
            autoCorrect={false}
            onChangeText={setCode}
            style={styles.input}
            value={code}
          />
          <Pressable
            accessibilityRole="button"
            disabled={busy || !code.trim()}
            onPress={onSubmit}
            style={styles.action}
          >
            <Text style={styles.actionText}>
              {busy
                ? tc(webReferralPage.claim.busyLabel)
                : tc(webReferralPage.claim.actionLabel)}
            </Text>
          </Pressable>
        </>
      ) : null}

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
    action: premiumOutlineButtonStyle(colors),
    actionText: premiumOutlineButtonTextStyle(colors),
    note: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 21,
    },
  });
}
