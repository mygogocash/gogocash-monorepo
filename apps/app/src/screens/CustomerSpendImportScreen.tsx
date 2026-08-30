import { Redirect } from "expo-router";
import { SPEND_MAX_UPLOAD_BYTES } from "@gogocash/contracts";
import { useCallback, useEffect, useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";

import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { isSpendEnabled } from "@mobile/config/featureFlags";
import { useMarketSpendEnabled } from "@mobile/navigation/appChrome";
import { useCopy } from "@mobile/i18n/useCopy";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { ApiError } from "@mobile/api/client";
import {
  autologCashbackPurchases,
  enqueueSpendImport,
  fetchSpendBankLinkStatus,
  fetchSpendImportJob,
  startSpendBankLink,
} from "@mobile/spend/spendResource";
import {
  SPEND_IMPORT_STILL_RUNNING,
  spendImportUserMessage,
} from "@mobile/spend/spendImportCopy";
import { pickSpendImportFile } from "@mobile/spend/pickSpendImportFile";
import {
  trackSpendImportStarted,
  trackSpendTxAdded,
} from "@mobile/spend/spendTelemetry";

/** 44pt floor — every control a finger touches (UI_DESIGN_SYSTEM §1). */
const CONTROL_HEIGHT = 44;

const MEOWJOT_STEPS = [
  "Open MeowJot → Human menu → Saved items → Export data",
  "Pick a range of at most 12 months, then create the CSV",
  "Share or save the file, then upload it here",
  "Have more than a year? Upload each file. We stitch them.",
] as const;

const SPENDEE_STEPS = [
  "Open Spendee on your phone → More → Export",
  "Choose CSV or XLS and the longest period you have",
  "Wait for the email, open the file, then upload it here",
  "Free Spendee only exports the last 365 days. That is their limit, not ours.",
] as const;

const MONEY_LOVER_STEPS = [
  "Open Money Lover → Settings → Export",
  "Export CSV or Excel, then pick the file here",
] as const;

/**
 * Every way of bringing money in that is NOT typing it yourself: old files from
 * another app, a slip photo, the bank, and your own cashback purchases.
 *
 * This page holds what used to fill the whole GoGoSpend screen. Owner call
 * 2026-08-30: recording today owns the front page; the one-time import job moves
 * behind a tile.
 */
export function CustomerSpendImportScreen() {
  const styles = useThemedStyles(createStyles);
  const tc = useCopy();
  const spendLive = useMarketSpendEnabled();
  const { isAuthed } = useAuthGuardSession();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [bankAvailable, setBankAvailable] = useState(false);

  useEffect(() => {
    void fetchSpendBankLinkStatus()
      .then((status) => setBankAvailable(status.available))
      .catch(() => setBankAvailable(false));
  }, []);

  useEffect(() => {
    if (!jobId) return;
    let cancelled = false;
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
      void fetchSpendImportJob(jobId)
        .then((job) => {
          if (cancelled) return;
          if (job.status === "succeeded") {
            setJobId(null);
            setMessage(tc("Import finished. Your numbers are up to date."));
          } else if (job.status === "failed") {
            setJobId(null);
            setMessage(tc(spendImportUserMessage(job.error_code)));
          }
        })
        .catch(() => {
          if (!cancelled) {
            setJobId(null);
            setMessage(tc(spendImportUserMessage()));
          }
        });
      if (ticks >= 20) {
        clearInterval(timer);
        if (!cancelled) setMessage(tc(SPEND_IMPORT_STILL_RUNNING));
      }
    }, 1500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [jobId, tc]);

  const onNativePick = useCallback(async () => {
    const picked = await pickSpendImportFile();
    if (!picked.ok) {
      if (picked.reason === "too_large") {
        setMessage(
          tc("That file is over 12 MB. Split the export into 12-month chunks."),
        );
      } else if (picked.reason === "unavailable") {
        setMessage(
          tc(
            "This app build cannot pick files yet. Update GoGoCash, or open in the browser.",
          ),
        );
      }
      return;
    }
    if (picked.blob.size > SPEND_MAX_UPLOAD_BYTES) {
      setMessage(
        tc("That file is over 12 MB. Split the export into 12-month chunks."),
      );
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      trackSpendImportStarted("unknown");
      const result = await enqueueSpendImport(picked.blob, picked.filename);
      setJobId(result.job_id);
      setMessage(tc("Import queued. Stay on this page while we read it."));
    } catch (error) {
      const code = error instanceof ApiError ? error.code : undefined;
      setMessage(
        tc(
          code === "IN_FLIGHT"
            ? spendImportUserMessage("IN_FLIGHT")
            : "Could not start the import. Try the file again.",
        ),
      );
    } finally {
      setBusy(false);
    }
  }, [tc]);

  const onAutolog = useCallback(async () => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await autologCashbackPurchases();
      trackSpendTxAdded("autolog");
      setMessage(
        result.added === 0 && result.skipped === 0
          ? tc("No new cashback purchases to add.")
          : tc("Added purchases from your cashback history."),
      );
    } catch {
      setMessage(tc("Could not add cashback purchases. Try again."));
    } finally {
      setBusy(false);
    }
  }, [tc]);

  const onBankLink = useCallback(async () => {
    if (!bankAvailable) {
      setMessage(tc(spendImportUserMessage("BANK_LINK_UNAVAILABLE")));
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const session = await startSpendBankLink();
      await Linking.openURL(session.connect_url);
    } catch (error) {
      const code = error instanceof ApiError ? error.code : undefined;
      setMessage(
        tc(
          code === "BANK_LINK_UNAVAILABLE"
            ? spendImportUserMessage("BANK_LINK_UNAVAILABLE")
            : "Bank Open API is not configured. Upload a CSV instead — we never ask for a bank login.",
        ),
      );
    } finally {
      setBusy(false);
    }
  }, [bankAvailable, tc]);

  if (!isSpendEnabled() || !spendLive) {
    return <Redirect href="/profile" />;
  }
  if (!isAuthed) {
    return <Redirect href="/login" />;
  }

  return (
    <ProfileSubPageFrame title={tc("More ways to add")}>
      <Text style={styles.lead}>
        {tc(
          "Move your history from MeowJot, Spendee, or Money Lover in about 90 seconds.",
        )}
      </Text>

      <ImportCard
        busy={busy}
        onPress={onNativePick}
        steps={MEOWJOT_STEPS}
        styles={styles}
        tc={tc}
        title="MeowJot"
      />
      <ImportCard
        busy={busy}
        onPress={onNativePick}
        steps={SPENDEE_STEPS}
        styles={styles}
        tc={tc}
        title="Spendee"
      />
      <ImportCard
        busy={busy}
        onPress={onNativePick}
        steps={MONEY_LOVER_STEPS}
        styles={styles}
        tc={tc}
        title="Money Lover"
      />

      <View style={styles.card}>
        <Text style={styles.cardTitle}>{tc("Scan a PromptPay slip")}</Text>
        <Text style={styles.step}>
          {tc(
            "Pick a slip photo. We read the QR first, then the printed amount if there is no QR.",
          )}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => void onNativePick()}
          disabled={busy}
          style={styles.primaryButton}
        >
          <Text style={styles.primaryLabel}>
            {tc("Upload CSV, XLS, or a PromptPay slip")}
          </Text>
        </Pressable>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>{tc("Your cashback purchases")}</Text>
        <Text style={styles.step}>
          {tc(
            "Pull in what you already bought through GoGoCash. We skip anything already here.",
          )}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => void onAutolog()}
          disabled={busy}
          style={styles.secondaryButton}
        >
          <Text style={styles.secondaryLabel}>
            {tc("Add my GoGoCash purchases")}
          </Text>
        </Pressable>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>{tc("Bank Open API")}</Text>
        <Text style={styles.step}>
          {tc(
            "Kasikorn and Krungsri Open API needs Salt Edge. Upload CSV instead — we never ask for a bank login.",
          )}
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => void onBankLink()}
          disabled={busy}
          style={styles.secondaryButton}
        >
          <Text style={styles.secondaryLabel}>
            {tc("Link Kasikorn or Krungsri")}
          </Text>
        </Pressable>
      </View>

      {message ? <Text style={styles.message}>{message}</Text> : null}
    </ProfileSubPageFrame>
  );
}

function ImportCard({
  busy,
  onPress,
  steps,
  styles,
  tc,
  title,
}: {
  busy: boolean;
  onPress: () => Promise<void>;
  steps: readonly string[];
  styles: ReturnType<typeof createStyles>;
  tc: (value: string) => string;
  title: string;
}) {
  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>{tc(title)}</Text>
      {steps.map((step) => (
        <Text key={step} style={styles.step}>
          {tc(step)}
        </Text>
      ))}
      <Pressable
        accessibilityRole="button"
        onPress={() => void onPress()}
        disabled={busy}
        style={styles.primaryButton}
      >
        <Text style={styles.primaryLabel}>
          {tc("Upload CSV, XLS, or a PromptPay slip")}
        </Text>
      </Pressable>
    </View>
  );
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    lead: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.bodyWeight,
      lineHeight: typography.bodyLineHeight,
    },
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.md,
    },
    cardTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.title,
      fontWeight: typography.titleWeight,
      lineHeight: typography.titleLineHeight,
    },
    step: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.captionWeight,
      lineHeight: typography.captionLineHeight,
    },
    primaryButton: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      marginTop: spacing.xs,
      minHeight: CONTROL_HEIGHT,
      paddingHorizontal: spacing.md,
    },
    primaryLabel: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: typography.action,
      fontWeight: typography.actionWeight,
      lineHeight: typography.actionLineHeight,
    },
    secondaryButton: {
      alignItems: "center",
      borderColor: colors.borderStrong,
      borderRadius: radii.chip,
      borderWidth: 1,
      justifyContent: "center",
      marginTop: spacing.xs,
      minHeight: CONTROL_HEIGHT,
      paddingHorizontal: spacing.md,
    },
    secondaryLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.action,
      fontWeight: typography.actionWeight,
      lineHeight: typography.actionLineHeight,
    },
    message: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.bodyWeight,
      lineHeight: typography.bodyLineHeight,
    },
  });
}
