import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { Text } from "@mobile/theme/AppText";

import { webPrivacyCenterPage } from "@mobile/design/webDesignParity";
import { getMobileEnv } from "@mobile/config/env";
import { useActiveLocale, useCopy } from "@mobile/i18n/useCopy";
import {
  forgetReferralViewRecord,
  readReferralViewRecord,
  type ReferralViewRecord,
} from "@mobile/pdpa/referralViewRecord";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import {
  premiumOutlineButtonStyle,
  premiumOutlineButtonTextStyle,
  premiumPanelCardStyle,
} from "@mobile/theme/premiumPanelCard";
import { spacing, typography } from "@mobile/theme/tokens";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

/**
 * The temporary record kept when somebody opens an invitation (C2).
 *
 * A friend who arrives from an invite link has no account, so there is nothing
 * for the rest of this screen to describe them with. The backend keeps a short
 * record instead — device, how far they got — that erases itself 90 days after
 * their last click. This section is the only place that record is visible, and
 * the only way to end it early.
 *
 * It renders NOTHING when nothing is held. Most people reading this screen
 * never came from an invitation, and a permanent paragraph telling them we kept
 * no record of a visit they never made is noise on the one screen that has to
 * stay readable.
 *
 * A record that belongs to a member is out of reach from here by design — see
 * the API's referral-view-forget. Once an account exists, account deletion is
 * the route, and that route asks who you are first.
 */

type SectionState = "done" | "failed" | "idle" | "working";

export type InviteRecordSectionProps = {
  /** Injectable for tests; production talks to our own backend. */
  forgetRecord?: typeof forgetReferralViewRecord;
  readRecord?: typeof readReferralViewRecord;
};

/**
 * The deletion date in the language the screen is actually rendering in.
 *
 * The app's own locale, not the browser's: a Thai screen with an English month
 * beside Thai words reads as a half-translated page, which is exactly what the
 * first pass shipped.
 */
function formatDeletesOn(iso: string | null, locale: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    const dateLocale =
      locale === "th" ? "th-TH" : locale === "vi" ? "vi-VN" : "en-GB";
    return date.toLocaleDateString(dateLocale, {
      day: "numeric",
      month: "long",
      year: "numeric",
    });
  } catch {
    return iso.slice(0, 10);
  }
}

export function InviteRecordSection({
  forgetRecord = forgetReferralViewRecord,
  readRecord = readReferralViewRecord,
}: InviteRecordSectionProps) {
  const styles = useThemedStyles(createInviteRecordStyles);
  const locale = useActiveLocale();
  const tc = useCopy();
  const [record, setRecord] = useState<ReferralViewRecord | null>(null);
  const [state, setState] = useState<SectionState>("idle");

  useEffect(() => {
    let live = true;
    void Promise.resolve()
      .then(() => readRecord({ apiUrl: getMobileEnv().apiUrl }))
      .then((found) => {
        if (live) setRecord(found);
      })
      .catch(() => {
        // Already the module's own fallback; this only covers a throw on the
        // way in, and the section simply stays hidden.
      });
    return () => {
      live = false;
    };
  }, [readRecord]);

  const onDelete = useCallback(() => {
    setState("working");
    void Promise.resolve()
      .then(() => forgetRecord({ apiUrl: getMobileEnv().apiUrl }))
      .then((result) => {
        setState(result.ok ? "done" : "failed");
      })
      .catch(() => setState("failed"));
  }, [forgetRecord]);

  if (state === "done") {
    return (
      <View style={styles.card}>
        <Text style={styles.title}>{tc(webPrivacyCenterPage.inviteRecord.title)}</Text>
        <Text style={styles.body}>
          {tc(webPrivacyCenterPage.inviteRecord.doneLabel)}
        </Text>
      </View>
    );
  }

  // Nothing held, or the answer has not arrived: render nothing rather than a
  // placeholder that would briefly claim we keep a record we may not have.
  if (!record || record.held <= 0) return null;

  const deletesOn = formatDeletesOn(record.deletesOn, locale);

  return (
    <View style={styles.card}>
      <Text style={styles.title}>{tc(webPrivacyCenterPage.inviteRecord.title)}</Text>
      <Text style={styles.body}>
        {tc(webPrivacyCenterPage.inviteRecord.description)}
      </Text>
      {deletesOn ? (
        <Text style={styles.note}>
          {tc(webPrivacyCenterPage.inviteRecord.deletesOnTemplate, {
            date: deletesOn,
          })}
        </Text>
      ) : null}
      {state === "failed" ? (
        <Text style={styles.error}>
          {tc(webPrivacyCenterPage.inviteRecord.errorLabel)}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        disabled={state === "working"}
        onPress={onDelete}
        style={styles.action}
      >
        <Text style={styles.actionText}>
          {state === "working"
            ? tc(webPrivacyCenterPage.inviteRecord.busyLabel)
            : tc(webPrivacyCenterPage.inviteRecord.actionLabel)}
        </Text>
      </Pressable>
    </View>
  );
}

function createInviteRecordStyles(colors: ThemeColors) {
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
    note: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 21,
    },
    error: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: 15,
      lineHeight: 21,
    },
    /* The quieter face of the screen's own button: this removes something. */
    action: {
      ...premiumOutlineButtonStyle(colors),
      borderColor: colors.border,
      boxShadow: "none",
    },
    actionText: {
      ...premiumOutlineButtonTextStyle(colors),
      color: colors.muted,
    },
  });
}
