import { Redirect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { Keyboard, Pressable, StyleSheet, Text, TextInput } from "react-native";

import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { isCompareEnabled } from "@mobile/config/featureFlags";
import { useCopy } from "@mobile/i18n/useCopy";
import { useMarketCompareEnabled } from "@mobile/navigation/appChrome";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import {
  fetchCompareQuotes,
  type CompareQuote,
} from "@mobile/compare/compareResource";

export function CustomerCompareScreen() {
  const styles = useThemedStyles(createCompareStyles);
  const tc = useCopy();
  const router = useRouter();
  const compareLive = useMarketCompareEnabled();
  const { isAuthed } = useAuthGuardSession();
  const [query, setQuery] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [quotes, setQuotes] = useState<CompareQuote[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  const onSearch = useCallback(async () => {
    const term = query.trim();
    if (term.length < 2) {
      setQuotes([]);
      setMessage(tc("Type at least 2 letters to compare shops."));
      return;
    }
    const baht = Number(amount.replace(/,/g, ""));
    setBusy(true);
    setMessage(null);
    Keyboard.dismiss();
    try {
      const rows = await fetchCompareQuotes(
        term,
        Number.isFinite(baht) && baht > 0 ? Math.round(baht * 100) : undefined,
      );
      setQuotes(rows);
      if (rows.length === 0) {
        setMessage(tc("No matching shops with cashback."));
      }
    } catch {
      setMessage(tc("Could not compare shops right now. Try again."));
    } finally {
      setBusy(false);
    }
  }, [amount, query, tc]);

  if (!isCompareEnabled() || !compareLive) {
    return <Redirect href="/profile" />;
  }
  if (!isAuthed) {
    return <Redirect href="/login" />;
  }

  return (
    <ProfileSubPageFrame keyboardAware title={tc("GoGoCompare")}>
      <Text style={styles.lead}>
        {tc(
          "Search a shop. We rank cashback using the catalog rate, system fee, then max cap. No travel scrape.",
        )}
      </Text>
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder={tc("Shop or hotel name")}
        placeholderTextColor={styles.placeholder.color}
        style={styles.input}
        returnKeyType="search"
        onSubmitEditing={() => void onSearch()}
      />
      <TextInput
        value={amount}
        onChangeText={setAmount}
        keyboardType="decimal-pad"
        placeholder={tc("Spend amount in baht (optional)")}
        placeholderTextColor={styles.placeholder.color}
        style={styles.input}
        returnKeyType="search"
        onSubmitEditing={() => void onSearch()}
      />
      <Pressable
        onPress={() => void onSearch()}
        disabled={busy || query.trim().length < 2}
        style={styles.button}
      >
        <Text style={styles.buttonLabel}>{tc("Compare cashback")}</Text>
      </Pressable>
      {quotes.map((row) => (
        <Pressable
          key={`${row.merchant_id}-${row.offer_name}`}
          onPress={() => router.push(row.href as never)}
          style={styles.card}
        >
          <Text style={styles.cardTitle}>{row.offer_name}</Text>
          <Text style={styles.step}>
            {row.rate_percent}% ·{" "}
            {row.estimated_net_minor != null
              ? formatBaht(row.estimated_net_minor)
              : tc("Add a spend amount to estimate")}
          </Text>
          <Text style={styles.link}>{tc("Shop Now")}</Text>
        </Pressable>
      ))}
      {message ? <Text style={styles.message}>{message}</Text> : null}
    </ProfileSubPageFrame>
  );
}

function formatBaht(minor: number): string {
  return `฿${(minor / 100).toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function createCompareStyles(colors: ThemeColors) {
  return StyleSheet.create({
    lead: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.bodyWeight,
      lineHeight: typography.bodyLineHeight,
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
    placeholder: { color: colors.placeholder },
    button: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.md,
      padding: spacing.sm,
    },
    buttonLabel: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: typography.action,
      fontWeight: typography.actionWeight,
      lineHeight: typography.actionLineHeight,
    },
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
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
    },
    message: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
    },
  });
}
