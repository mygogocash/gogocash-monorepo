import { Redirect } from "expo-router";
import { SPEND_MAX_UPLOAD_BYTES } from "@gogocash/contracts";
import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { ChevronDown as ChevronDownIcon } from "@mobile/theme/icons";
import { useTheme } from "@mobile/theme/ThemeProvider";

import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { isSpendEnabled } from "@mobile/config/featureFlags";
import { useMarketSpendEnabled } from "@mobile/navigation/appChrome";
import { useCopy } from "@mobile/i18n/useCopy";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { ApiError } from "@mobile/api/client";
import {
  autologCashbackPurchases,
  enqueueSpendImport,
  fetchSpendImportJob,
} from "@mobile/spend/spendResource";
import {
  SPEND_IMPORT_STILL_RUNNING,
  spendImportUserMessage,
} from "@mobile/spend/spendImportCopy";
import { pickSpendImportFile } from "@mobile/spend/pickSpendImportFile";
import {
  SPEND_IMPORT_APPS,
  SPEND_IMPORT_FINAL_STEP,
  SPEND_IMPORT_HERE_LABEL,
  spendImportShelf,
} from "@mobile/spend/spendImportApps";
import {
  trackSpendImportStarted,
  trackSpendTxAdded,
} from "@mobile/spend/spendTelemetry";

/** 44pt floor — every control a finger touches (UI_DESIGN_SYSTEM §1). */
const CONTROL_HEIGHT = 44;

/** The bank row's tile, to the point: the shelf and it are the same size. */
const SHELF_SLOT = 67;

/**
 * Every way of bringing money in that is NOT typing it yourself: old files from
 * another app, and your own cashback purchases.
 *
 * The slip card and the bank card both left on 2026-08-30 (owner calls). The
 * camera in the add panel reads slips now, and the bank offer lives on the
 * GoGoSpend front page — each was a second door to something that already had
 * one.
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

  if (!isSpendEnabled() || !spendLive) {
    return <Redirect href="/profile" />;
  }
  if (!isAuthed) {
    return <Redirect href="/login" />;
  }

  return (
    <ProfileSubPageFrame title={tc("More ways to add")}>
      {/*
       * ── move your history ────────────────────────────────────────
       *
       * Was three cards — MeowJot, Spendee, Money Lover — that differed only in
       * their steps and repeated the same button three times. One card now: a
       * shelf saying which apps can move across, a select that chooses, the
       * steps for the chosen one, and a single button (owner call 2026-08-30,
       * design D).
       */}
      <ImportPicker
        busy={busy}
        onPress={onNativePick}
        styles={styles}
        tc={tc}
      />

      <View style={styles.card}>
        <Text style={styles.cardTitle}>{tc("Add my earn cashback too")}</Text>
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

      {message ? <Text style={styles.message}>{message}</Text> : null}
    </ProfileSubPageFrame>
  );
}

/**
 * The shelf shows what is possible; the select does the choosing. Nothing on
 * the shelf is tappable — one job each, so neither control has to be guessed at
 * (owner call 2026-08-30).
 *
 * The select mirrors `MoneyActionSelect` on Add withdrawal method: same bar,
 * same 1.5pt frame that turns green once something is chosen, same list opening
 * in place rather than over the page. It is copied rather than imported because
 * that one is private to its screen; pulling it out into a shared component
 * would edit the withdraw flow, which is a separate change to ask for.
 */
function ImportPicker({
  busy,
  onPress,
  styles,
  tc,
}: {
  busy: boolean;
  onPress: () => Promise<void>;
  styles: ReturnType<typeof createStyles>;
  tc: (value: string) => string;
}) {
  const { colors } = useTheme();
  const [appId, setAppId] = useState(SPEND_IMPORT_APPS[0].id);
  const [open, setOpen] = useState(false);
  const chosen =
    SPEND_IMPORT_APPS.find((app) => app.id === appId) ?? SPEND_IMPORT_APPS[0];
  const shelf = spendImportShelf(SPEND_IMPORT_APPS);

  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>{tc("Move your history")}</Text>
      <Text style={styles.step}>
        {tc("About 90 seconds. These apps can move across.")}
      </Text>

      {/* A shelf, not a control: no Pressable, nothing to tap. */}
      <View style={styles.shelf}>
        {shelf.shown.map((app) => (
          <View key={app.id} style={styles.shelfSlot}>
            <Text style={[styles.shelfCode, { color: app.hue }]}>
              {app.code}
            </Text>
          </View>
        ))}
        {shelf.hiddenCount > 0 ? (
          <View
            accessibilityLabel={tc("{n} more").replace(
              "{n}",
              String(shelf.hiddenCount),
            )}
            accessible
            style={styles.shelfMore}
          >
            <Text style={styles.shelfMoreLabel}>{`${shelf.hiddenCount}+`}</Text>
          </View>
        ) : null}
      </View>

      <View style={styles.selectWrap}>
        <Pressable
          accessibilityLabel={`${tc("Choose which app")}: ${tc(chosen.name)}`}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((isOpen) => !isOpen)}
          style={[styles.selectBar, styles.selectBarChosen]}
        >
          <Text numberOfLines={1} style={styles.selectValue}>
            {tc(chosen.name)}
          </Text>
          <ChevronDownIcon color={colors.muted} size={18} />
        </Pressable>
        {open ? (
          <View style={styles.selectMenu}>
            {SPEND_IMPORT_APPS.map((app) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: app.id === chosen.id }}
                key={app.id}
                onPress={() => {
                  setAppId(app.id);
                  setOpen(false);
                }}
                style={[
                  styles.selectOption,
                  app.id === chosen.id ? styles.selectOptionPicked : null,
                ]}
              >
                <View style={styles.selectOptionSlot}>
                  <Text style={[styles.selectOptionCode, { color: app.hue }]}>
                    {app.code}
                  </Text>
                </View>
                <Text style={styles.selectOptionLabel}>{tc(app.name)}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>

      {/*
       * Two groups, each named by a coloured tag (owner call 2026-08-30, design
       * B): the confusing part was never the words, it was not knowing which
       * app you were meant to be holding. Numbering runs straight through both,
       * so "step 3" means the same thing to the member and to support.
       *
       * The box hugs its steps — Money Lover has fewer, and its card is shorter
       * for it.
       */}
      <View style={styles.stepList}>
        <View style={styles.stepGroup}>
          <View
            style={[styles.whereTag, { backgroundColor: `${chosen.hue}29` }]}
          >
            <Text style={[styles.whereTagLabel, { color: chosen.hue }]}>
              {tc(chosen.whereLabel)}
            </Text>
          </View>
          {chosen.theirSteps.map((step, at) => (
            <View key={step} style={styles.stepRow}>
              <Text style={styles.stepNumber}>{at + 1}</Text>
              <Text style={styles.step}>{tc(step)}</Text>
            </View>
          ))}
        </View>

        <View style={styles.stepGroup}>
          <View style={[styles.whereTag, styles.whereTagHere]}>
            <Text style={[styles.whereTagLabel, styles.whereTagLabelHere]}>
              {tc(SPEND_IMPORT_HERE_LABEL)}
            </Text>
          </View>
          <View style={styles.stepRow}>
            <Text style={styles.stepNumber}>
              {chosen.theirSteps.length + 1}
            </Text>
            <Text style={styles.step}>{tc(SPEND_IMPORT_FINAL_STEP)}</Text>
          </View>
        </View>

        {/* Amber and marked, outside the numbers: it is not a thing to do. */}
        {chosen.note ? (
          <View style={styles.stepNote}>
            <Text style={styles.stepNoteMark}>⚠</Text>
            <Text style={styles.stepNoteText}>{tc(chosen.note)}</Text>
          </View>
        ) : null}
      </View>

      <Pressable
        accessibilityRole="button"
        onPress={() => void onPress()}
        disabled={busy}
        style={styles.primaryButton}
      >
        <Text style={styles.primaryLabel}>{tc("Upload your file")}</Text>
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
    /* Eight 67pt squares is the shelf's whole width — see `spendImportShelf`. */
    shelf: {
      flexDirection: "row",
      gap: spacing.sm,
      marginTop: spacing.xs,
    },
    shelfSlot: {
      alignItems: "center",
      backgroundColor: "#FFFFFF",
      borderColor: colors.border,
      borderRadius: 12,
      borderWidth: 1,
      height: SHELF_SLOT,
      justifyContent: "center",
      width: SHELF_SLOT,
    },
    shelfCode: {
      fontFamily: typography.family,
      fontSize: 10,
      fontWeight: typography.actionWeight,
      letterSpacing: 0.4,
    },
    /*
     * The counter, not a logo: a faded green square with no outline and white
     * text (owner call 2026-08-30), so it reads as "and more" rather than as an
     * app nobody recognises.
     */
    shelfMore: {
      alignItems: "center",
      /*
       * Faded green on the dark theme is `primarySoft`. The light theme's
       * `primarySoft` is a pale mint, and white on pale mint is invisible — so
       * light takes the deeper `accentSoft` instead. Same idea, readable ground
       * either way; a test pins the contrast.
       */
      backgroundColor: pickThemed(
        colors,
        colors.accentSoft,
        colors.primarySoft,
      ),
      borderRadius: 12,
      height: SHELF_SLOT,
      justifyContent: "center",
      width: SHELF_SLOT,
    },
    shelfMoreLabel: {
      color: colors.white,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: typography.actionWeight,
    },
    /* Every number below is MoneyActionSelect's — see the ImportPicker note. */
    selectWrap: {
      gap: 6,
      marginTop: spacing.sm,
    },
    selectBar: {
      alignItems: "center",
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1.5,
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: CONTROL_HEIGHT,
      overflow: "hidden",
      paddingHorizontal: spacing.md,
    },
    selectBarChosen: {
      borderColor: colors.primary,
    },
    selectValue: {
      color: colors.ink,
      flex: 1,
      fontFamily: typography.family,
      fontSize: 15,
    },
    selectMenu: {
      borderColor: colors.border,
      borderRadius: radii.md,
      borderWidth: 1,
      overflow: "hidden",
    },
    selectOption: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      gap: spacing.sm,
      minHeight: CONTROL_HEIGHT,
      paddingHorizontal: spacing.md,
      paddingVertical: 10,
    },
    selectOptionPicked: {
      backgroundColor: colors.primarySoft,
    },
    selectOptionSlot: {
      alignItems: "center",
      backgroundColor: "#FFFFFF",
      borderColor: colors.border,
      borderRadius: 6,
      borderWidth: 1,
      height: 24,
      justifyContent: "center",
      width: 24,
    },
    selectOptionCode: {
      fontFamily: typography.family,
      fontSize: 8,
      fontWeight: typography.actionWeight,
    },
    selectOptionLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
    },
    /* Hugs its steps (owner call 2026-08-30) — no floor, so the card is as tall
       as the app it is describing and no taller. */
    stepList: {
      gap: spacing.sm,
      marginTop: spacing.sm,
    },
    stepGroup: {
      alignItems: "flex-start",
      gap: spacing.xs,
    },
    /** Takes the app's own colour, so MeowJot and Spendee read apart at a glance. */
    whereTag: {
      borderRadius: radii.chip,
      paddingHorizontal: 10,
      paddingVertical: 3,
    },
    whereTagHere: {
      backgroundColor: colors.primarySoft,
    },
    whereTagLabel: {
      fontFamily: typography.family,
      fontSize: 11,
      fontWeight: typography.actionWeight,
    },
    whereTagLabelHere: {
      color: pickThemed(colors, colors.accentSoft, colors.primary),
    },
    stepRow: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: spacing.xs,
    },
    stepNumber: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.actionWeight,
      lineHeight: typography.captionLineHeight,
      // Wide enough for a two-digit step, so the text stays in one column.
      minWidth: 14,
    },
    stepNote: {
      alignItems: "flex-start",
      flexDirection: "row",
      gap: 6,
    },
    stepNoteMark: {
      color: colors.warning,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: typography.captionLineHeight,
    },
    stepNoteText: {
      color: colors.warning,
      flex: 1,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: typography.captionLineHeight,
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
