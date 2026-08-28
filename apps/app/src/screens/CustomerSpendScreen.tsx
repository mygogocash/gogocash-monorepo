import { Redirect, useRouter, type Href } from "expo-router";
import { SPEND_MAX_UPLOAD_BYTES } from "@gogocash/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Linking,
  Pressable,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { isCompareEnabled, isSpendEnabled } from "@mobile/config/featureFlags";
import {
  useMarketCompareEnabled,
  useMarketSpendEnabled,
} from "@mobile/navigation/appChrome";
import { useCopy } from "@mobile/i18n/useCopy";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { ApiError } from "@mobile/api/client";
import {
  addSpendTx,
  autologCashbackPurchases,
  enqueueSpendImport,
  startSpendBankLink,
  fetchSpendBankLinkStatus,
  fetchSpendImportJob,
  fetchSpendSummary,
  fetchSpendTxs,
  type SpendSummary,
  type SpendTxRow,
} from "@mobile/spend/spendResource";
import {
  SPEND_IMPORT_STILL_RUNNING,
  spendImportUserMessage,
} from "@mobile/spend/spendImportCopy";
import { pickSpendImportFile } from "@mobile/spend/pickSpendImportFile";
import { isSpendPieShareUnlocked } from "@mobile/spend/spendShare";
import {
  trackSpendImportStarted,
  trackSpendTxAdded,
} from "@mobile/spend/spendTelemetry";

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

export function CustomerSpendScreen() {
  const styles = useThemedStyles(createSpendStyles);
  const tc = useCopy();
  const router = useRouter();
  const spendLive = useMarketSpendEnabled();
  const compareLive = useMarketCompareEnabled();
  const { isAuthed } = useAuthGuardSession();
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [summary, setSummary] = useState<SpendSummary | null>(null);
  const [txs, setTxs] = useState<SpendTxRow[]>([]);
  const [jobId, setJobId] = useState<string | null>(null);
  const [bankAvailable, setBankAvailable] = useState(false);
  const [bankLinkStatus, setBankLinkStatus] = useState<
    "none" | "pending" | "active"
  >("none");

  const today = useMemo(() => bangkokToday(), []);

  const refresh = useCallback(async () => {
    try {
      const [nextSummary, nextTxs, bank] = await Promise.all([
        fetchSpendSummary(),
        fetchSpendTxs(),
        fetchSpendBankLinkStatus().catch(() => ({
          available: false,
          link_status: "none" as const,
        })),
      ]);
      setSummary(nextSummary);
      setTxs(nextTxs);
      setBankAvailable(bank.available);
      setBankLinkStatus(bank.link_status ?? "none");
    } catch {
      // Allowlist 404 or session gap: keep the migrate hub on screen.
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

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
            setMessage(tc("Import finished. Your pie is up to date."));
            void refresh();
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
        if (!cancelled) {
          setMessage(tc(SPEND_IMPORT_STILL_RUNNING));
        }
      }
    }, 1500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [jobId, refresh, tc]);

  const onPickFile = useCallback(
    async (file: Blob | null, filename: string) => {
      if (!file) return;
      if (file.size > SPEND_MAX_UPLOAD_BYTES) {
        setMessage(
          tc("That file is over 12 MB. Split the export into 12-month chunks."),
        );
        return;
      }
      setBusy(true);
      setMessage(null);
      try {
        trackSpendImportStarted("unknown");
        const result = await enqueueSpendImport(file, filename);
        setJobId(result.job_id);
        setMessage(
          tc("Import queued. Stay on this page — we will refresh the pie."),
        );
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
    },
    [tc],
  );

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
    await onPickFile(picked.blob, picked.filename);
  }, [onPickFile, tc]);

  const onAdd = useCallback(async () => {
    const baht = Number(amount.replace(/,/g, ""));
    if (!Number.isFinite(baht) || baht <= 0) return;
    setBusy(true);
    setMessage(null);
    try {
      await addSpendTx({
        amount_minor: Math.round(baht * 100),
        type: "expense",
        occurred_on: today,
        category: "Other",
        note,
      });
      trackSpendTxAdded("manual");
      setAmount("");
      setNote("");
      setMessage(tc("Expense saved."));
      void refresh();
    } catch {
      setMessage(tc("Could not save that expense. Try again."));
    } finally {
      setBusy(false);
    }
  }, [amount, note, refresh, tc, today]);

  const onAutolog = useCallback(async () => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await autologCashbackPurchases();
      trackSpendTxAdded("autolog");
      if (result.added === 0 && result.skipped === 0) {
        setMessage(tc("No new cashback purchases to add."));
      } else {
        setMessage(tc("Added purchases from your cashback history."));
      }
      void refresh();
    } catch {
      setMessage(tc("Could not add cashback purchases. Try again."));
    } finally {
      setBusy(false);
    }
  }, [refresh, tc]);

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

  const onSharePie = useCallback(async () => {
    if (!summary) return;
    const lines = [
      `GoGoSpend ${summary.month}`,
      `${tc("GoGoSpend expenses")}: ${formatBaht(summary.expense_minor)}`,
      ...summary.pie.map(
        (slice) => `${slice.category} · ${formatBaht(slice.amount_minor)}`,
      ),
    ];
    const messageText = lines.join("\n");
    try {
      await Share.share({ message: messageText });
    } catch {
      const url = `https://line.me/R/share?text=${encodeURIComponent(messageText)}`;
      await Linking.openURL(url).catch(() => {
        setMessage(tc("Could not open LINE to share this month."));
      });
    }
  }, [summary, tc]);

  if (!isSpendEnabled() || !spendLive) {
    return <Redirect href="/profile" />;
  }

  if (!isAuthed) {
    return <Redirect href="/login" />;
  }

  const pieTotal = summary?.expense_minor ?? 0;

  return (
    <ProfileSubPageFrame keyboardAware title={tc("GoGoSpend")}>
      {summary && summary.tx_count > 0 ? (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{tc("This month in GoGoSpend")}</Text>
          <Text style={styles.metric}>
            {tc("GoGoSpend expenses")}: {formatBaht(summary.expense_minor)}
          </Text>
          <Text style={styles.metric}>
            {tc("GoGoSpend income")}: {formatBaht(summary.income_minor)}
          </Text>
          {summary.pie.map((slice) => (
            <View key={slice.category} style={styles.pieRow}>
              <View
                style={[
                  styles.pieBar,
                  {
                    width: pieWidth(slice.amount_minor, pieTotal),
                  },
                ]}
              />
              <Text style={styles.step}>
                {slice.category} · {formatBaht(slice.amount_minor)}
              </Text>
            </View>
          ))}
          {txs.slice(0, 8).map((row) => (
            <View key={row.id} style={styles.txBlock}>
              <Text style={styles.step}>
                {row.occurred_on} · {row.category} ·{" "}
                {formatBaht(row.amount_minor)}
              </Text>
              {row.missed_cashback ? (
                <Pressable
                  onPress={() => router.push(row.missed_cashback!.href as Href)}
                >
                  <Text style={styles.link}>
                    {tc("Shop this with cashback")}
                  </Text>
                </Pressable>
              ) : null}
              {row.compare && isCompareEnabled() && compareLive ? (
                <Pressable onPress={() => router.push("/compare")}>
                  <Text style={styles.link}>
                    {tc("Compare next trip on GoGoCash")}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ))}
          {isSpendPieShareUnlocked(summary.successful_import_count) ? (
            <Pressable
              onPress={() => void onSharePie()}
              disabled={busy}
              style={styles.button}
            >
              <Text style={styles.buttonLabel}>
                {tc("Share this month on LINE")}
              </Text>
            </Pressable>
          ) : (
            <Text style={styles.step}>
              {tc("Share unlocks after 20 successful imports")}
            </Text>
          )}
        </View>
      ) : (
        <Text style={styles.lead}>
          {tc(
            "Move your history from MeowJot, Spendee, or Money Lover in about 90 seconds.",
          )}
        </Text>
      )}

      <View style={styles.card}>
        <Text style={styles.cardTitle}>{tc("MeowJot")}</Text>
        {MEOWJOT_STEPS.map((step) => (
          <Text key={step} style={styles.step}>
            {tc(step)}
          </Text>
        ))}
        <SpendFilePicker
          busy={busy}
          onPress={onNativePick}
          styles={styles}
          tc={tc}
        />
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>{tc("Spendee")}</Text>
        {SPENDEE_STEPS.map((step) => (
          <Text key={step} style={styles.step}>
            {tc(step)}
          </Text>
        ))}
        <Text style={styles.step}>
          {tc(
            "Kasikorn and BAY rows come in that file. We never ask for a bank login.",
          )}
        </Text>
        <SpendFilePicker
          busy={busy}
          onPress={onNativePick}
          styles={styles}
          tc={tc}
        />
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>{tc("Money Lover")}</Text>
        {MONEY_LOVER_STEPS.map((step) => (
          <Text key={step} style={styles.step}>
            {tc(step)}
          </Text>
        ))}
        <SpendFilePicker
          busy={busy}
          onPress={onNativePick}
          styles={styles}
          tc={tc}
        />
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>{tc("Scan a PromptPay slip")}</Text>
        <Text style={styles.step}>
          {tc(
            "Pick a slip photo. We read the QR first, then the printed amount if there is no QR.",
          )}
        </Text>
        <SpendFilePicker
          busy={busy}
          onPress={onNativePick}
          styles={styles}
          tc={tc}
        />
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>{tc("Bank Open API")}</Text>
        <Text style={styles.step}>
          {tc(
            bankLinkStatus === "active"
              ? "Bank linked. New rows import after you finish in the bank app."
              : bankLinkStatus === "pending"
                ? "Finish linking in the bank page. We never store the password."
                : "Kasikorn and Krungsri Open API needs Salt Edge. Upload CSV instead — we never ask for a bank login.",
          )}
        </Text>
        <Pressable
          onPress={() => void onBankLink()}
          disabled={busy}
          style={styles.secondaryButton}
        >
          <Text style={styles.secondaryLabel}>
            {tc("Link Kasikorn or Krungsri")}
          </Text>
        </Pressable>
      </View>

      <View style={styles.card}>
        <Text style={styles.cardTitle}>{tc("Add by hand")}</Text>
        <TextInput
          value={amount}
          onChangeText={setAmount}
          keyboardType="decimal-pad"
          placeholder={tc("Amount in baht")}
          placeholderTextColor={styles.placeholder.color}
          style={styles.input}
        />
        <TextInput
          value={note}
          onChangeText={setNote}
          placeholder={tc("Note for this expense")}
          placeholderTextColor={styles.placeholder.color}
          style={styles.input}
        />
        <Pressable
          onPress={() => void onAdd()}
          disabled={busy}
          style={styles.button}
        >
          <Text style={styles.buttonLabel}>{tc("Save expense")}</Text>
        </Pressable>
        <Pressable
          onPress={() => void onAutolog()}
          disabled={busy}
          style={styles.secondaryButton}
        >
          <Text style={styles.secondaryLabel}>
            {tc("Add my GoGoCash purchases")}
          </Text>
        </Pressable>
      </View>

      {message ? <Text style={styles.message}>{message}</Text> : null}
    </ProfileSubPageFrame>
  );
}

function SpendFilePicker({
  busy,
  onPress,
  styles,
  tc,
}: {
  busy: boolean;
  onPress: () => Promise<void>;
  styles: ReturnType<typeof createSpendStyles>;
  tc: (value: string) => string;
}) {
  return (
    <Pressable
      onPress={() => void onPress()}
      disabled={busy}
      style={styles.button}
    >
      <Text style={styles.buttonLabel}>
        {tc("Upload CSV, XLS, or a PromptPay slip")}
      </Text>
    </Pressable>
  );
}

function bangkokToday(): string {
  return new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function formatBaht(minor: number): string {
  return `฿${(minor / 100).toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function pieWidth(amount: number, total: number): `${number}%` {
  if (total <= 0) return "0%";
  return `${Math.max(8, Math.round((amount / total) * 100))}%`;
}

function createSpendStyles(colors: ThemeColors) {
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
    link: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.captionWeight,
      lineHeight: typography.captionLineHeight,
    },
    txBlock: {
      gap: spacing.xs,
    },
    metric: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.bodyWeight,
      lineHeight: typography.bodyLineHeight,
    },
    pieRow: {
      gap: spacing.xs,
    },
    pieBar: {
      backgroundColor: colors.primary,
      borderRadius: radii.sm,
      height: 8,
    },
    input: {
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      padding: spacing.sm,
    },
    placeholder: {
      color: colors.placeholder,
    },
    button: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.md,
      marginTop: spacing.xs,
      padding: spacing.sm,
    },
    buttonLabel: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: typography.action,
      fontWeight: typography.actionWeight,
      lineHeight: typography.actionLineHeight,
    },
    secondaryButton: {
      alignItems: "center",
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      marginTop: spacing.xs,
      padding: spacing.sm,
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
