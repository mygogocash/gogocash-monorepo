import { Redirect, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { isSpendEnabled } from "@mobile/config/featureFlags";
import { useMarketSpendEnabled } from "@mobile/navigation/appChrome";
import { useCopy } from "@mobile/i18n/useCopy";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import type { ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import {
  deleteSpendTx,
  fetchSpendTxs,
  updateSpendTx,
  type SpendTxRow,
} from "@mobile/spend/spendResource";
import {
  groupSpendTxsByDay,
  isSpendAmountEditable,
  spendRowSubtitleParts,
  spendSourceLabel,
} from "@mobile/spend/spendFrontPage";

/** 44pt floor — every control a finger touches (UI_DESIGN_SYSTEM §1). */
const CONTROL_HEIGHT = 44;

/**
 * "View all" — one list holding a member's own records and the GoGoCash cashback
 * we logged for them, every row labelled with where it came from (owner call
 * 2026-08-30).
 *
 * The day-by-day diary lives here rather than on the front page: the same
 * decision put the add panel first, so the days had to go somewhere with room.
 */
export function CustomerSpendAllScreen() {
  const styles = useThemedStyles(createStyles);
  const tc = useCopy();
  const spendLive = useMarketSpendEnabled();
  const { isAuthed } = useAuthGuardSession();
  const router = useRouter();
  /*
   * Back returns to GoGoSpend, not Profile.
   *
   * The frame's default back row links to /profile, which suits the four
   * Profile pages that own that layout. This page is only ever reached from
   * GoGoSpend, so the default would drop the member somewhere they were never
   * standing. `canGoBack` first so the chevron undoes their actual last step;
   * the replace is for a cold open with no history to pop.
   */
  const goBackToSpend = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace("/spend");
  }, [router]);

  const [rows, setRows] = useState<SpendTxRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [draftAmount, setDraftAmount] = useState("");
  const [draftCategory, setDraftCategory] = useState("");
  const [draftNote, setDraftNote] = useState("");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setRows(await fetchSpendTxs());
    } catch {
      setRows([]);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const onOpen = useCallback((row: SpendTxRow) => {
    setMessage(null);
    setConfirmingDelete(false);
    setOpenId((current) => {
      if (current === row.id) return null;
      setDraftAmount((row.amount_minor / 100).toString());
      setDraftCategory(row.category);
      setDraftNote(row.note ?? "");
      return row.id;
    });
  }, []);

  const onSave = useCallback(
    async (row: SpendTxRow) => {
      const patch: {
        amount_minor?: number;
        category?: string;
        note?: string;
      } = {};
      if (isSpendAmountEditable(row.source)) {
        const baht = Number(draftAmount.replace(/,/g, ""));
        if (!Number.isFinite(baht) || baht <= 0) {
          setMessage(tc("Type an amount first."));
          return;
        }
        const minor = Math.round(baht * 100);
        if (minor !== row.amount_minor) patch.amount_minor = minor;
      }
      const category = draftCategory.trim();
      if (!category) {
        setMessage(tc("Give the category a name."));
        return;
      }
      if (category !== row.category) patch.category = category;
      if (draftNote !== (row.note ?? "")) patch.note = draftNote;

      if (Object.keys(patch).length === 0) {
        setOpenId(null);
        return;
      }
      setBusy(true);
      try {
        await updateSpendTx(row.id, patch);
        setOpenId(null);
        setMessage(tc("Changed."));
        await refresh();
      } catch {
        setMessage(tc("Could not change that. Try again."));
      } finally {
        setBusy(false);
      }
    },
    [draftAmount, draftCategory, draftNote, refresh, tc],
  );

  const onDelete = useCallback(
    async (row: SpendTxRow) => {
      setBusy(true);
      try {
        await deleteSpendTx(row.id);
        setOpenId(null);
        setConfirmingDelete(false);
        setMessage(tc("Deleted."));
        await refresh();
      } catch {
        setMessage(tc("Could not delete that. Try again."));
      } finally {
        setBusy(false);
      }
    },
    [refresh, tc],
  );

  if (!isSpendEnabled() || !spendLive) {
    return <Redirect href="/profile" />;
  }
  if (!isAuthed) {
    return <Redirect href="/login" />;
  }

  const days = groupSpendTxsByDay(rows);

  return (
    /*
     * The header names GoGoSpend, not this page (owner call 2026-08-31), the
     * same as "More ways to add". The row is a chevron plus a title, so naming
     * the parent makes the two read as one control — "back to GoGoSpend" —
     * which is where back now goes. The route keeps "View all" as its own
     * title for the desktop sidebar and the web page name.
     */
    <ProfileSubPageFrame
      onBackPress={goBackToSpend}
      onRefresh={refresh}
      title={tc("GoGoSpend")}
    >
      {loaded && days.length === 0 ? (
        <Text style={styles.empty}>
          {tc("Nothing recorded yet. Add something on the GoGoSpend page.")}
        </Text>
      ) : null}

      {days.map((day) => (
        <View key={day.date} style={styles.card}>
          <View style={styles.dayHeader}>
            <Text style={styles.dayDate}>{day.date}</Text>
            <View style={styles.dayTotals}>
              {day.out_minor > 0 ? (
                <Text style={styles.dayOut}>−{formatBaht(day.out_minor)}</Text>
              ) : null}
              {day.in_minor > 0 ? (
                <Text style={styles.dayIn}>+{formatBaht(day.in_minor)}</Text>
              ) : null}
            </View>
          </View>

          {day.rows.map((row) => {
            const origin = spendSourceLabel(row.source);
            const title = row.merchant?.trim() || tc(row.category);
            const subtitle = spendRowSubtitleParts({
              title,
              category: tc(row.category),
              origin: origin ? tc(origin) : "",
              note: row.note,
            }).join(" · ");
            const open = openId === row.id;
            return (
              <View key={row.id} style={styles.rowBlock}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ expanded: open }}
                  accessibilityLabel={`${title} ${formatBaht(row.amount_minor)}`}
                  onPress={() => onOpen(row)}
                  style={styles.row}
                >
                  <View style={styles.rowMain}>
                    <Text style={styles.rowTitle}>{title}</Text>
                    {subtitle ? (
                      <Text style={styles.rowSub}>{subtitle}</Text>
                    ) : null}
                  </View>
                  <Text
                    style={row.type === "income" ? styles.rowIn : styles.rowOut}
                  >
                    {row.type === "income" ? "+" : ""}
                    {formatBaht(row.amount_minor)}
                  </Text>
                </Pressable>

                {open ? (
                  <View style={styles.editor}>
                    {isSpendAmountEditable(row.source) ? (
                      <TextInput
                        value={draftAmount}
                        onChangeText={setDraftAmount}
                        inputMode="decimal"
                        placeholder={tc("Amount in baht")}
                        placeholderTextColor={styles.placeholder.color}
                        style={styles.input}
                        accessibilityLabel={tc("Amount in baht")}
                      />
                    ) : (
                      <Text style={styles.rowSub}>
                        {tc(
                          "We filled this amount in — you can delete it, not change it.",
                        )}
                      </Text>
                    )}
                    <TextInput
                      value={draftCategory}
                      onChangeText={setDraftCategory}
                      placeholder={tc("Name your own category")}
                      placeholderTextColor={styles.placeholder.color}
                      style={styles.input}
                      accessibilityLabel={tc("Name your own category")}
                    />
                    <TextInput
                      value={draftNote}
                      onChangeText={setDraftNote}
                      placeholder={tc("Note (optional)")}
                      placeholderTextColor={styles.placeholder.color}
                      style={styles.input}
                      accessibilityLabel={tc("Note (optional)")}
                    />
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => void onSave(row)}
                      disabled={busy}
                      style={styles.primaryButton}
                    >
                      <Text style={styles.primaryLabel}>
                        {tc("Save changes")}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        if (confirmingDelete) void onDelete(row);
                        else setConfirmingDelete(true);
                      }}
                      disabled={busy}
                      style={styles.deleteButton}
                    >
                      <Text style={styles.deleteLabel}>
                        {confirmingDelete
                          ? tc("Tap again to delete for good")
                          : tc("Delete this")}
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ))}

      {message ? <Text style={styles.empty}>{message}</Text> : null}
    </ProfileSubPageFrame>
  );
}

function formatBaht(minor: number): string {
  return `฿${(minor / 100).toLocaleString("th-TH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function createStyles(colors: ThemeColors) {
  return StyleSheet.create({
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.md,
    },
    dayHeader: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      paddingBottom: spacing.xs,
    },
    dayDate: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: typography.actionWeight,
      lineHeight: typography.labelLineHeight,
    },
    dayTotals: {
      flexDirection: "row",
      gap: spacing.sm,
    },
    dayOut: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.labelWeight,
      lineHeight: typography.captionLineHeight,
    },
    dayIn: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.labelWeight,
      lineHeight: typography.captionLineHeight,
    },
    rowBlock: {
      gap: spacing.sm,
    },
    editor: {
      borderTopColor: colors.border,
      borderTopWidth: 1,
      gap: spacing.sm,
      paddingTop: spacing.sm,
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
    deleteButton: {
      alignItems: "center",
      borderColor: colors.danger,
      borderRadius: radii.chip,
      borderWidth: 1,
      justifyContent: "center",
      minHeight: CONTROL_HEIGHT,
      paddingHorizontal: spacing.md,
    },
    deleteLabel: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: typography.action,
      fontWeight: typography.actionWeight,
      lineHeight: typography.actionLineHeight,
    },
    row: {
      alignItems: "center",
      flexDirection: "row",
      gap: spacing.sm,
      justifyContent: "space-between",
    },
    rowMain: {
      flex: 1,
      gap: 2,
    },
    rowTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.labelWeight,
      lineHeight: typography.bodyLineHeight,
    },
    rowSub: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.captionWeight,
      lineHeight: typography.captionLineHeight,
    },
    rowOut: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.actionWeight,
      lineHeight: typography.bodyLineHeight,
    },
    rowIn: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.actionWeight,
      lineHeight: typography.bodyLineHeight,
    },
    empty: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.bodyWeight,
      lineHeight: typography.bodyLineHeight,
    },
  });
}
