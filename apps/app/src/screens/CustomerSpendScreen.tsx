import { Redirect, useRouter } from "expo-router";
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
import { isSpendEnabled } from "@mobile/config/featureFlags";
import { useMarketSpendEnabled } from "@mobile/navigation/appChrome";
import { useCopy } from "@mobile/i18n/useCopy";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { ApiError } from "@mobile/api/client";
import {
  addSpendTx,
  fetchSpendBankLinkStatus,
  fetchSpendSummary,
  fetchSpendTxs,
  startSpendBankLink,
  type SpendSummary,
  type SpendTxRow,
  type SpendTxType,
} from "@mobile/spend/spendResource";
import {
  monthOverMonthPercent,
  STARTER_EXPENSE_CATEGORIES,
  STARTER_INCOME_CATEGORIES,
} from "@mobile/spend/spendFrontPage";
import { spendImportUserMessage } from "@mobile/spend/spendImportCopy";
import { isSpendPieShareUnlocked } from "@mobile/spend/spendShare";
import { trackSpendTxAdded } from "@mobile/spend/spendTelemetry";

/** 44pt floor — every control a finger touches (UI_DESIGN_SYSTEM §1). */
const CONTROL_HEIGHT = 44;

/**
 * GoGoSpend front page — "A · the add bar", owner call 2026-08-30.
 *
 * Adding comes first and stays open: no button to press before you can type.
 * The month's numbers sit under it, and the file/slip/bank instructions that
 * used to own this whole screen now live one tap away on `/spend/import`.
 */
export function CustomerSpendScreen() {
  const styles = useThemedStyles(createSpendStyles);
  const tc = useCopy();
  const router = useRouter();
  const spendLive = useMarketSpendEnabled();
  const { isAuthed } = useAuthGuardSession();

  const [txType, setTxType] = useState<SpendTxType>("expense");
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState<string>(
    STARTER_EXPENSE_CATEGORIES[0],
  );
  const [newCategory, setNewCategory] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const [summary, setSummary] = useState<SpendSummary | null>(null);
  const [lastMonth, setLastMonth] = useState<SpendSummary | null>(null);
  const [txs, setTxs] = useState<SpendTxRow[]>([]);
  const [bankAvailable, setBankAvailable] = useState(false);

  const today = useMemo(() => bangkokToday(), []);

  const refresh = useCallback(async () => {
    try {
      const [thisMonth, previous, rows, bank] = await Promise.all([
        fetchSpendSummary(),
        fetchSpendSummary(bangkokMonth(-1)).catch(() => null),
        fetchSpendTxs().catch(() => [] as SpendTxRow[]),
        fetchSpendBankLinkStatus().catch(() => ({ available: false })),
      ]);
      setSummary(thisMonth);
      setLastMonth(previous);
      setTxs(rows);
      setBankAvailable(bank.available);
    } catch {
      // Allowlist 404 or a session gap: leave the add panel usable.
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const categories =
    txType === "expense"
      ? STARTER_EXPENSE_CATEGORIES
      : STARTER_INCOME_CATEGORIES;

  const onSwitchType = useCallback((next: SpendTxType) => {
    setTxType(next);
    setNewCategory(null);
    setCategory(
      next === "expense"
        ? STARTER_EXPENSE_CATEGORIES[0]
        : STARTER_INCOME_CATEGORIES[0],
    );
  }, []);

  const onSave = useCallback(async () => {
    const baht = Number(amount.replace(/,/g, ""));
    if (!Number.isFinite(baht) || baht <= 0) {
      setMessage(tc("Type an amount first."));
      return;
    }
    const named = (newCategory ?? category).trim();
    if (!named) {
      setMessage(tc("Give the category a name."));
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await addSpendTx({
        amount_minor: Math.round(baht * 100),
        type: txType,
        occurred_on: today,
        category: named,
        note,
      });
      trackSpendTxAdded("manual");
      setAmount("");
      setNote("");
      setNewCategory(null);
      setMessage(txType === "expense" ? tc("Saved.") : tc("Money in saved."));
      void refresh();
    } catch {
      setMessage(tc("Could not save that. Try again."));
    } finally {
      setBusy(false);
    }
  }, [amount, category, newCategory, note, refresh, tc, today, txType]);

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

  const spent = summary?.expense_minor ?? 0;
  const came = summary?.income_minor ?? 0;
  const change = monthOverMonthPercent(spent, lastMonth?.expense_minor ?? 0);
  const cashback = txs
    .filter((row) => row.source === "autolog" && row.type === "income")
    .reduce((total, row) => total + row.amount_minor, 0);

  return (
    <ProfileSubPageFrame keyboardAware title={tc("GoGoSpend")}>
      {/* ── the add bar ─────────────────────────────────────────────── */}
      <View style={styles.card}>
        <View style={styles.segment}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: txType === "expense" }}
            onPress={() => onSwitchType("expense")}
            style={[
              styles.segmentOption,
              txType === "expense" && styles.segmentOptionOn,
            ]}
          >
            <Text
              style={[
                styles.segmentLabel,
                txType === "expense" && styles.segmentLabelOn,
              ]}
            >
              {tc("Money out")}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: txType === "income" }}
            onPress={() => onSwitchType("income")}
            style={[
              styles.segmentOption,
              txType === "income" && styles.segmentOptionOn,
            ]}
          >
            <Text
              style={[
                styles.segmentLabel,
                txType === "income" && styles.segmentLabelOn,
              ]}
            >
              {tc("Money in")}
            </Text>
          </Pressable>
        </View>

        <View style={styles.amountRow}>
          <Text style={styles.amountCurrency}>฿</Text>
          <TextInput
            value={amount}
            onChangeText={setAmount}
            inputMode="decimal"
            placeholder="0"
            placeholderTextColor={styles.placeholder.color}
            style={styles.amountInput}
            accessibilityLabel={tc("Amount in baht")}
          />
        </View>

        <View style={styles.chipRow}>
          {categories.map((name) => (
            <Pressable
              key={name}
              accessibilityRole="button"
              accessibilityState={{
                selected: newCategory === null && category === name,
              }}
              onPress={() => {
                setNewCategory(null);
                setCategory(name);
              }}
              style={[
                styles.chip,
                newCategory === null && category === name && styles.chipOn,
              ]}
            >
              <Text
                style={[
                  styles.chipLabel,
                  newCategory === null &&
                    category === name &&
                    styles.chipLabelOn,
                ]}
              >
                {tc(name)}
              </Text>
            </Pressable>
          ))}
          <Pressable
            accessibilityRole="button"
            onPress={() => setNewCategory(newCategory === null ? "" : null)}
            style={[styles.chip, styles.chipNew]}
          >
            <Text style={styles.chipLabel}>{tc("＋ New")}</Text>
          </Pressable>
        </View>

        {newCategory !== null ? (
          <TextInput
            value={newCategory}
            onChangeText={setNewCategory}
            placeholder={tc("Name your own category")}
            placeholderTextColor={styles.placeholder.color}
            style={styles.input}
            autoFocus
          />
        ) : null}

        <TextInput
          value={note}
          onChangeText={setNote}
          placeholder={tc("Note (optional)")}
          placeholderTextColor={styles.placeholder.color}
          style={styles.input}
        />

        <Pressable
          accessibilityRole="button"
          onPress={() => void onSave()}
          disabled={busy}
          style={styles.primaryButton}
        >
          <Text style={styles.primaryLabel}>{tc("Save")}</Text>
        </Pressable>
      </View>

      {/* ── two tiles ───────────────────────────────────────────────── */}
      <View style={styles.tileRow}>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push("/spend/import")}
          style={styles.tile}
        >
          <Text style={styles.tileTitle}>{tc("Slip photo")}</Text>
          <Text style={styles.tileHint}>{tc("read it for me")}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => router.push("/spend/import")}
          style={styles.tile}
        >
          <Text style={styles.tileTitle}>{tc("More ways")}</Text>
          <Text style={styles.tileHint}>{tc("files and bank")}</Text>
        </Pressable>
      </View>

      {/* ── this month ──────────────────────────────────────────────── */}
      <View style={styles.card}>
        <Text style={styles.cardLabel}>{tc("This month so far")}</Text>
        <View style={styles.summaryTop}>
          <View style={styles.summaryOut}>
            <Text style={styles.bigNumber}>{formatBaht(spent)}</Text>
            {change === null ? (
              <Text style={styles.step}>{tc("No last month to compare")}</Text>
            ) : (
              <Text style={change <= 0 ? styles.deltaDown : styles.deltaUp}>
                {change <= 0 ? "▼" : "▲"} {Math.abs(change)}%{" "}
                {tc("vs last month")}
              </Text>
            )}
          </View>
          <View style={styles.summaryIn}>
            <Text style={styles.metric}>{formatBaht(came)}</Text>
            <Text style={styles.step}>{tc("came in")}</Text>
          </View>
        </View>

        {summary?.pie.map((slice) => (
          <View key={slice.category} style={styles.pieRow}>
            <View style={styles.pieHeader}>
              <Text style={styles.metric}>{tc(slice.category)}</Text>
              <Text style={styles.metric}>
                {formatBaht(slice.amount_minor)}
              </Text>
            </View>
            <View style={styles.pieTrack}>
              <View
                style={[
                  styles.pieBar,
                  { width: pieWidth(slice.amount_minor, spent) },
                ]}
              />
            </View>
          </View>
        ))}

        {cashback > 0 ? (
          <View style={styles.pieHeader}>
            <Text style={styles.metric}>{tc("GoGoCash cashback")}</Text>
            <Text style={styles.cashbackValue}>+{formatBaht(cashback)}</Text>
          </View>
        ) : null}

        <Pressable
          accessibilityRole="button"
          onPress={() => router.push("/spend/all")}
          style={styles.viewAll}
        >
          <Text style={styles.viewAllLabel}>{tc("View all")}</Text>
        </Pressable>

        {summary && isSpendPieShareUnlocked(summary.successful_import_count) ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => void onSharePie()}
            disabled={busy}
            style={styles.secondaryButton}
          >
            <Text style={styles.secondaryLabel}>
              {tc("Share this month on LINE")}
            </Text>
          </Pressable>
        ) : (
          <Text style={styles.step}>
            {tc("Share unlocks after 20 successful imports")}
          </Text>
        )}
      </View>

      {/* ── bank offer ──────────────────────────────────────────────── */}
      <View style={styles.offerCard}>
        <Text style={styles.cardTitle}>{tc("Stop typing every coffee")}</Text>
        <Text style={styles.step}>
          {tc("Link your bank and we fill the day in for you.")}
        </Text>
        <Text style={styles.step}>{tc("Kasikorn and Krungsri.")}</Text>
        <Pressable
          accessibilityRole="button"
          onPress={() => void onBankLink()}
          disabled={busy}
          style={styles.primaryButton}
        >
          <Text style={styles.primaryLabel}>{tc("Link my bank")}</Text>
        </Pressable>
      </View>

      {message ? <Text style={styles.message}>{message}</Text> : null}
    </ProfileSubPageFrame>
  );
}

function bangkokToday(): string {
  return new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** `offset` in whole months from the current Bangkok month; -1 is last month. */
function bangkokMonth(offset = 0): string {
  const now = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const shifted = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1),
  );
  return shifted.toISOString().slice(0, 7);
}

function formatBaht(minor: number): string {
  return `฿${(minor / 100).toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function pieWidth(amount: number, total: number): `${number}%` {
  if (total <= 0) return "0%";
  return `${Math.max(4, Math.round((amount / total) * 100))}%`;
}

function createSpendStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.md,
    },
    offerCard: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.borderStrong,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.xs,
      padding: spacing.md,
    },
    cardTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.title,
      fontWeight: typography.titleWeight,
      lineHeight: typography.titleLineHeight,
    },
    cardLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.labelWeight,
      lineHeight: typography.captionLineHeight,
    },
    segment: {
      backgroundColor: colors.fieldMuted,
      borderRadius: radii.chip,
      flexDirection: "row",
      gap: spacing.xs,
      padding: 3,
    },
    segmentOption: {
      alignItems: "center",
      borderRadius: radii.chip,
      flex: 1,
      justifyContent: "center",
      minHeight: CONTROL_HEIGHT,
    },
    segmentOptionOn: {
      backgroundColor: colors.primary,
    },
    segmentLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: typography.labelWeight,
      lineHeight: typography.labelLineHeight,
    },
    segmentLabelOn: {
      color: colors.onPrimary,
      fontWeight: typography.actionWeight,
    },
    amountRow: {
      alignItems: "center",
      borderBottomColor: colors.borderStrong,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: spacing.xs,
    },
    amountCurrency: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.title,
      fontWeight: typography.titleWeight,
    },
    amountInput: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: typography.headline,
      fontWeight: typography.pageTitleWeight,
      minHeight: CONTROL_HEIGHT,
    },
    chipRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.xs,
    },
    chip: {
      alignItems: "center",
      borderColor: colors.borderStrong,
      borderRadius: radii.chip,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: CONTROL_HEIGHT,
      paddingHorizontal: spacing.md,
    },
    chipOn: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    chipNew: {
      borderStyle: "dashed",
    },
    chipLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.labelWeight,
      lineHeight: typography.captionLineHeight,
    },
    chipLabelOn: {
      color: colors.onPrimary,
      fontWeight: typography.actionWeight,
    },
    input: {
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      minHeight: CONTROL_HEIGHT,
      paddingHorizontal: spacing.sm,
    },
    placeholder: {
      color: colors.placeholder,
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
    tileRow: {
      flexDirection: "row",
      gap: spacing.sm,
    },
    tile: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      flex: 1,
      gap: spacing.xs,
      justifyContent: "center",
      minHeight: 66,
      padding: spacing.sm,
    },
    tileTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: typography.labelWeight,
      lineHeight: typography.labelLineHeight,
    },
    tileHint: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.captionWeight,
      lineHeight: typography.captionLineHeight,
    },
    summaryTop: {
      alignItems: "flex-end",
      flexDirection: "row",
      gap: spacing.sm,
      justifyContent: "space-between",
    },
    summaryOut: {
      flex: 1,
      gap: 2,
    },
    summaryIn: {
      alignItems: "flex-end",
      gap: 2,
    },
    bigNumber: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.headline,
      fontWeight: typography.pageTitleWeight,
      lineHeight: typography.pageTitleLineHeight,
    },
    deltaDown: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.labelWeight,
      lineHeight: typography.captionLineHeight,
    },
    deltaUp: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.labelWeight,
      lineHeight: typography.captionLineHeight,
    },
    metric: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.bodyWeight,
      lineHeight: typography.bodyLineHeight,
    },
    cashbackValue: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.actionWeight,
      lineHeight: typography.bodyLineHeight,
    },
    step: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.captionWeight,
      lineHeight: typography.captionLineHeight,
    },
    pieRow: {
      gap: spacing.xs,
    },
    pieHeader: {
      flexDirection: "row",
      justifyContent: "space-between",
    },
    pieTrack: {
      backgroundColor: colors.fieldMuted,
      borderRadius: radii.sm,
      height: 6,
    },
    pieBar: {
      backgroundColor: colors.primary,
      borderRadius: radii.sm,
      height: 6,
    },
    viewAll: {
      alignItems: "center",
      borderTopColor: colors.border,
      borderTopWidth: 1,
      justifyContent: "center",
      minHeight: CONTROL_HEIGHT,
    },
    viewAllLabel: {
      color: colors.primary,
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
