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
import { useThemeColors } from "@mobile/theme/ThemeProvider";
import { pickThemed, type ThemeColors } from "@mobile/theme/colorPalettes";
import { radii, spacing, typography } from "@mobile/theme/tokens";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import Svg, {
  Circle,
  Defs,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";

import { ApiError } from "@mobile/api/client";
import { TrendingUp } from "@mobile/theme/icons";
import {
  addSpendTx,
  fetchSpendBankLinkStatus,
  fetchSpendSummary,
  fetchSpendTxs,
  readSpendSlip,
  startSpendBankLink,
  type SpendSummary,
  type SpendTxRow,
  type SpendTxType,
} from "@mobile/spend/spendResource";
import {
  monthOverMonthPercent,
  slipAmountToInput,
  spendCategoryLook,
  spendPanelGradient,
  SPEND_BANKS,
  STARTER_EXPENSE_CATEGORIES,
  STARTER_INCOME_CATEGORIES,
} from "@mobile/spend/spendFrontPage";
import { spendImportUserMessage } from "@mobile/spend/spendImportCopy";
import {
  formatIntroBaht,
  introCountValue,
  markSpendIntroSeen,
  readSpendIntroSeen,
  SPEND_INTRO_CAPTION_LIFT,
  SPEND_INTRO_COUNT_MS,
  SPEND_INTRO_CUP,
  SPEND_INTRO_CUP_LOOK,
  SPEND_INTRO_DROPS,
  SPEND_INTRO_FRAME,
  SPEND_INTRO_YEARLY_BAHT,
} from "@mobile/spend/spendIntro";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { pickSpendSlipPhoto } from "@mobile/spend/pickSpendImportFile";
import { isSpendPieShareUnlocked } from "@mobile/spend/spendShare";
import { trackSpendTxAdded } from "@mobile/spend/spendTelemetry";

/** Gradient ids are module constants — see the Quest card for why. */
/* ── the first look's rhythm ─────────────────────────────────────── */
/**
 * The intro's own spacing (owner call 2026-08-30, previewed as "A · Pairs").
 *
 * It owns these because its content sits in ONE wrapper inside the frame — see
 * `introPage`. The frame's shared 24 is deliberately left alone: it is the
 * locked rhythm for every profile sub-page and `subpage-content-rhythm` pins
 * that this screen passes no `contentStyle`.
 *
 * The shape is grouping, not evenness: things that belong together sit at
 * PAIR, and the groups themselves are pushed apart at GROUP.
 */
const INTRO_GROUP_GAP = 32;
const INTRO_PAIR_GAP = 8;
/**
 * Skip's tap area stays at CONTROL_HEIGHT, so it can never sit tighter than
 * 44 of clearance under the button. This gap is what was actually making it
 * read as marooned — it was the frame's 24 on top of that.
 */
const INTRO_ACTION_GAP = 8;
/**
 * 8px down from `typography.headline` (owner call 2026-08-30). Below the
 * figure's 58 by a wide margin, which is the point — the eye is meant to land
 * on the number first and only then read the sentence.
 */
const INTRO_HEADLINE_SIZE = typography.headline - 8;
const INTRO_HEADLINE_LINE = 26;

/* ── the first look's figure frame ───────────────────────────────── */
const INTRO_SUM_GRADIENT_ID = "spendIntroSum";
/**
 * Squarer than `radii.lg`, and taller than the content needs. Both were set on
 * the preview the owner approved: the block has to read as an object before it
 * reads as text, and at the card radius it read as another card.
 */
const INTRO_SUM_RADIUS = 20;
const INTRO_SUM_HEIGHT = 214;
/**
 * Bigger than `typography.pageTitle`, which is the point — the figure has to
 * beat the headline under it, or the eye lands on the headline first.
 */
const INTRO_FIGURE_SIZE = 58;
const INTRO_FIGURE_LINE = 61;

const PANEL_BASE_GRADIENT_ID = "spendPanelBase";

/** Shared by the panel's own corner and the gradient painted inside it. */
const PANEL_RADIUS = 26;
const PANEL_GLOW_GRADIENT_ID = "spendPanelGlow";

/** 44pt floor — every control a finger touches (UI_DESIGN_SYSTEM §1). */
const CONTROL_HEIGHT = 44;

/** The Quest tab strip's track padding, so the two strips stay identical. */
const SEGMENT_TRACK_PADDING = 4;

/** Profile's Edit button height. Below the 44 floor — see the `chip` comment. */
const EDIT_BUTTON_HEIGHT = 32;

/** Owner's chosen Save height. Below the 44 floor — see the `saveButton` comment. */
const SAVE_BUTTON_HEIGHT = 38;

/** How much bigger the typed amount runs than the headline scale. Owner's number. */
const AMOUNT_TYPE_LIFT = 8;

/**
 * Extra margin above the bank row and above the minute line. The card's own
 * `spacing.xs` gap still applies underneath, so each of those two seams comes
 * out 2 wider than it was (owner call 2026-08-30).
 */
const BANK_ROW_SEAM = spacing.xs + 2;

/** Optical correction under the entry group — see the `entryGroup` comment. */
const ENTRY_GROUP_OPTICAL_BOTTOM = 13;

/**
 * 4 more than the panel's own `spacing.sm` rhythm (owner call 2026-08-30) — the
 * amount, categories and note need room to breathe now that the typed number
 * runs at 36pt.
 */
const ENTRY_GROUP_ROW_GAP = spacing.sm + 4;

/**
 * GoGoSpend front page — "A · the add bar", owner call 2026-08-30.
 *
 * Adding comes first and stays open: no button to press before you can type.
 * The month's numbers sit under it, and the file/slip/bank instructions that
 * used to own this whole screen now live one tap away on `/spend/import`.
 */
export function CustomerSpendScreen() {
  const styles = useThemedStyles(createSpendStyles);
  /*
   * The wash is drawn by Svg props, not styles, so it reads the theme directly
   * rather than coming out of the stylesheet.
   */
  const themeColors = useThemeColors();
  const panelWash = spendPanelGradient(themeColors.isDark ? "dark" : "light");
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
  /*
   * The bank card answers inside itself (owner call 2026-08-30). It cannot
   * reuse `message`: that line is shared with saving and sharing, so "Saved."
   * would appear under the bank subtitle.
   */
  const [bankMessage, setBankMessage] = useState<string | null>(null);
  /*
   * What the last slip photo did, shown as one line under the amount. `ok`
   * also drives the ring on the money out / in switch: the reader fills in
   * "money out" for every slip because it CANNOT tell a slip the member sent
   * from one they received, so the ring asks them to confirm rather than
   * letting the guess through silently.
   */
  const [slipHint, setSlipHint] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  /** The date printed on the slip, which outranks today until the row is saved. */
  const [slipDate, setSlipDate] = useState<string | null>(null);

  const [summary, setSummary] = useState<SpendSummary | null>(null);
  const [lastMonth, setLastMonth] = useState<SpendSummary | null>(null);
  const [txs, setTxs] = useState<SpendTxRow[]>([]);
  const [bankAvailable, setBankAvailable] = useState(false);
  /*
   * `null` while the phone is still being asked. Rendering nothing for that
   * moment is what stops the panel flashing up before the intro replaces it on
   * a first visit.
   */
  const [introSeen, setIntroSeen] = useState<boolean | null>(null);

  useEffect(() => {
    void readSpendIntroSeen().then(setIntroSeen);
  }, []);

  const onLeaveIntro = useCallback(() => {
    setIntroSeen(true);
    void markSpendIntroSeen();
  }, []);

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
    // Either segment answers the ring's question, including the one already on.
    setSlipHint((hint) => (hint?.ok ? null : hint));
    setTxType(next);
    setNewCategory(null);
    setCategory(
      next === "expense"
        ? STARTER_EXPENSE_CATEGORIES[0]
        : STARTER_INCOME_CATEGORIES[0],
    );
  }, []);

  const onReadSlip = useCallback(async () => {
    const picked = await pickSpendSlipPhoto();
    if (!picked.ok) {
      if (picked.reason === "too_large") {
        setSlipHint({
          ok: false,
          text: tc(
            "That file is over 12 MB. Split the export into 12-month chunks.",
          ),
        });
      } else if (picked.reason === "unavailable") {
        setSlipHint({
          ok: false,
          text: tc(
            "This app build cannot pick files yet. Update GoGoCash, or open in the browser.",
          ),
        });
      }
      return;
    }
    setBusy(true);
    setSlipHint(null);
    try {
      const read = await readSpendSlip(picked.blob, picked.filename);
      const typed = slipAmountToInput(read.amount_minor);
      if (typed === null) {
        setSlipHint({
          ok: false,
          text: tc(spendImportUserMessage("BAD_AMOUNT")),
        });
        return;
      }
      setAmount(typed);
      setSlipDate(read.occurred_on);
      setSlipHint({ ok: true, text: tc("From your slip") });
    } catch (error) {
      const code = error instanceof ApiError ? error.code : undefined;
      setSlipHint({ ok: false, text: tc(spendImportUserMessage(code)) });
    } finally {
      setBusy(false);
    }
  }, [tc]);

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
        occurred_on: slipDate ?? today,
        category: named,
        note,
      });
      trackSpendTxAdded("manual");
      setAmount("");
      setNote("");
      setNewCategory(null);
      setSlipHint(null);
      setSlipDate(null);
      setMessage(txType === "expense" ? tc("Saved.") : tc("Money in saved."));
      void refresh();
    } catch {
      setMessage(tc("Could not save that. Try again."));
    } finally {
      setBusy(false);
    }
  }, [
    amount,
    category,
    newCategory,
    note,
    refresh,
    slipDate,
    tc,
    today,
    txType,
  ]);

  const onBankLink = useCallback(async () => {
    if (!bankAvailable) {
      setBankMessage(tc(spendImportUserMessage("BANK_LINK_UNAVAILABLE")));
      return;
    }
    setBusy(true);
    setBankMessage(null);
    try {
      const session = await startSpendBankLink();
      await Linking.openURL(session.connect_url);
    } catch (error) {
      const code = error instanceof ApiError ? error.code : undefined;
      setBankMessage(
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

  if (introSeen === null) {
    return (
      <ProfileSubPageFrame title={tc("GoGoSpend")}>{null}</ProfileSubPageFrame>
    );
  }
  if (!introSeen) {
    return <SpendIntro onLeave={onLeaveIntro} styles={styles} tc={tc} />;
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
      <View style={styles.addPanel}>
        {/*
         * Painted behind the content: RN has no CSS gradient, and an absolutely
         * positioned Svg is how every other gradient in this app is drawn. `rx`
         * rounds the wash to the panel's own corner so no square edge shows.
         */}
        <Svg
          height="100%"
          // `pointerEvents` belongs in the style: react-native-web 0.21
          // deprecates the prop, and a test pins it.
          style={styles.panelWash}
          width="100%"
        >
          <Defs>
            <LinearGradient
              id={PANEL_BASE_GRADIENT_ID}
              x1="0"
              y1="0"
              x2="0.55"
              y2="1"
            >
              <Stop offset="0" stopColor={panelWash.from} />
              <Stop offset="0.62" stopColor={panelWash.mid} />
              <Stop offset="1" stopColor={panelWash.to} />
            </LinearGradient>
            <RadialGradient
              id={PANEL_GLOW_GRADIENT_ID}
              cx="1"
              cy="0"
              r="1.2"
              fx="1"
              fy="0"
            >
              <Stop
                offset="0"
                stopColor={panelWash.glow}
                stopOpacity={panelWash.glowOpacity}
              />
              <Stop offset="0.58" stopColor={panelWash.glow} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect
            fill={`url(#${PANEL_BASE_GRADIENT_ID})`}
            height="100%"
            rx={PANEL_RADIUS}
            width="100%"
          />
          <Rect
            fill={`url(#${PANEL_GLOW_GRADIENT_ID})`}
            height="100%"
            rx={PANEL_RADIUS}
            width="100%"
          />
        </Svg>

        <View style={styles.segment}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: txType === "expense" }}
            onPress={() => onSwitchType("expense")}
            style={[
              styles.segmentOption,
              txType === "expense" && styles.segmentOptionOn,
              // A slip read guessed the direction — ask before it is saved.
              slipHint?.ok && txType === "expense"
                ? styles.segmentOptionAsk
                : null,
            ]}
          >
            <Text
              style={[
                styles.segmentArrow,
                txType === "expense" && styles.segmentLabelOn,
              ]}
            >
              ↑
            </Text>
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
              // A slip read guessed the direction — ask before it is saved.
              slipHint?.ok && txType === "income"
                ? styles.segmentOptionAsk
                : null,
            ]}
          >
            <Text
              style={[
                styles.segmentArrow,
                txType === "income" && styles.segmentLabelOn,
              ]}
            >
              ↓
            </Text>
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

        {/*
         * Amount, categories and note are ONE entry group (owner call
         * 2026-08-30). The wrapper exists to buy extra air above and below it,
         * so the group reads as a unit separate from the type switch above and
         * Save below — the panel's own gap alone made all five rows equal.
         */}
        <View style={styles.entryGroup}>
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
            {/*
             * Where "tap to type" used to sit. The big grey nought already
             * invites typing; this spot is worth a real action.
             */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tc("Read slip photo")}
              onPress={() => void onReadSlip()}
              disabled={busy}
              style={[
                styles.cameraButton,
                slipHint?.ok ? styles.cameraButtonOn : null,
              ]}
            >
              <Svg
                viewBox="0 0 24 24"
                width={18}
                height={18}
                fill="none"
                stroke={styles.cameraGlyph.color}
                strokeWidth={1.75}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <Path d="M3 8.5A1.5 1.5 0 0 1 4.5 7h2.2l1.1-2h8.4l1.1 2h2.2A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
                <Circle cx={12} cy={13} r={3.4} />
              </Svg>
            </Pressable>
          </View>
          {slipHint ? (
            <Text style={slipHint.ok ? styles.slipHint : styles.slipHintBad}>
              {slipHint.ok ? `✦ ${slipHint.text}` : slipHint.text}
            </Text>
          ) : null}

          <View style={styles.chipRow}>
            {categories.map((name) => {
              const look = spendCategoryLook(name);
              const picked = newCategory === null && category === name;
              return (
                <Pressable
                  key={name}
                  accessibilityRole="button"
                  accessibilityState={{ selected: picked }}
                  onPress={() => {
                    setNewCategory(null);
                    setCategory(name);
                  }}
                  style={[
                    styles.chip,
                    look.hue ? { borderColor: look.hue } : null,
                    // Owner call 2026-08-30: a chosen chip is filled with its own
                    // colour at full strength — the earlier 15% tint read as
                    // "sort of selected".
                    picked && look.hue
                      ? { backgroundColor: look.hue, borderColor: look.hue }
                      : null,
                    picked && !look.hue ? styles.chipOnNeutral : null,
                  ]}
                >
                  <Text style={styles.chipEmoji}>{look.emoji}</Text>
                  <Text
                    style={[
                      styles.chipLabel,
                      picked && look.hue ? styles.chipLabelOn : null,
                      picked && !look.hue ? styles.chipLabelOnNeutral : null,
                    ]}
                  >
                    {tc(name)}
                  </Text>
                </Pressable>
              );
            })}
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
        </View>

        <Pressable
          accessibilityRole="button"
          onPress={() => void onSave()}
          disabled={busy}
          style={styles.saveButton}
        >
          <Text style={styles.saveLabel}>{tc("Save")}</Text>
        </Pressable>
      </View>

      {/*
       * ── bring in your history ──────────────────────────────────────
       *
       * Was two tiles. "Slip photo" is gone — the camera in the panel above
       * does that job now, and a second door to it was only a second thing to
       * read. What is left takes the whole row in the Favorite Brands banner's
       * shape (owner call 2026-08-30, design C), copied rather than invented so
       * the app gains no new card pattern.
       *
       * The CARD is the control, not the pill: one Pressable wrapping the whole
       * thing gives a target far past the 44pt floor, and nesting a second
       * pressable inside it would put two overlapping targets in one card.
       */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={tc("Get your whole money picture")}
        onPress={() => router.push("/spend/import")}
        style={styles.historyCard}
      >
        <View style={styles.historyCopy}>
          <Text style={styles.historyTitle}>
            {tc("Get your whole money picture")}
          </Text>
          <Text style={styles.historyLine}>
            {tc(
              "Bring in past months from your apps and bank. Recording gets easier after that.",
            )}
          </Text>
          {/* Not a Pressable: see the note above. */}
          <View style={styles.historyPill}>
            <Text style={styles.historyPillLabel}>{tc("Bring it in")}</Text>
          </View>
        </View>
        <View style={styles.historyArt}>
          <TrendingUp
            color={styles.historyArt.borderColor as string}
            size={40}
            strokeWidth={typography.iconStrokeWidth}
          />
        </View>
      </Pressable>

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
        {/* Same size and colour as the line above it, so the answer reads as
            part of the card's own copy rather than an alert bolted on. */}
        {bankMessage ? <Text style={styles.step}>{bankMessage}</Text> : null}
        {/*
         * Design "A · quiet row" with C's names (owner call 2026-08-30): the
         * logos ARE the button, so the green primary that used to sit here is
         * gone. A member finds their own bank by its mark faster than they
         * read a sentence about linking one.
         */}
        <View style={styles.bankRow}>
          {SPEND_BANKS.map((bank) => (
            <Pressable
              key={bank.code}
              accessibilityRole="button"
              accessibilityLabel={tc(bank.name)}
              onPress={() => void onBankLink()}
              disabled={busy}
              style={styles.bankColumn}
            >
              {/*
               * A white tile at a fixed height, whatever fills it. The real
               * logo art drops in here later without moving anything — that is
               * the whole reason the slot is a plain white rectangle and not a
               * styled badge.
               */}
              <View style={styles.bankSlot}>
                <Text style={[styles.bankCode, { color: bank.hue }]}>
                  {bank.code}
                </Text>
              </View>
              <Text numberOfLines={1} style={styles.bankName}>
                {tc(bank.name)}
              </Text>
            </Pressable>
          ))}
        </View>
        <Text style={styles.bankMinute}>✦ {tc("Takes about a minute")}</Text>
      </View>

      {message ? <Text style={styles.message}>{message}</Text> : null}
    </ProfileSubPageFrame>
  );
}

/**
 * The figure counting up from zero, once, when the page opens.
 *
 * Driven off the clock rather than a frame counter so a slow device lands on
 * the real number at the same moment a fast one does — it just gets there in
 * fewer steps. `introCountValue` owns the arithmetic and is pinned separately.
 */
function useIntroCount(): number {
  const reducedMotion = useReducedMotion();
  const [value, setValue] = useState(() =>
    reducedMotion ? SPEND_INTRO_YEARLY_BAHT : 0,
  );

  useEffect(() => {
    if (reducedMotion) {
      setValue(SPEND_INTRO_YEARLY_BAHT);
      return;
    }
    let frame = 0;
    const started = Date.now();
    const tick = () => {
      const elapsed = Date.now() - started;
      setValue(
        introCountValue(elapsed, SPEND_INTRO_COUNT_MS, SPEND_INTRO_YEARLY_BAHT),
      );
      if (elapsed < SPEND_INTRO_COUNT_MS) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [reducedMotion]);

  return value;
}

/**
 * The first look, shown once per phone (owner call 2026-08-30). It argues for
 * the habit rather than describing the buttons: the sum at the top is the whole
 * case, and the three lines under it are what recording gives back.
 *
 * Both ways out mark it seen — a member who skips is not asked twice.
 */
function SpendIntro({
  onLeave,
  styles,
  tc,
}: {
  onLeave: () => void;
  styles: ReturnType<typeof createSpendStyles>;
  tc: (value: string) => string;
}) {
  const counted = useIntroCount();
  const points = [
    ["Where did it all go?", "We sort your month out so you do not have to."],
    [
      "The small stuff is not small",
      "The ones you forget about are exactly the ones adding up.",
    ],
    [
      "No more payday surprises",
      "Find out while there is still time to do something.",
    ],
  ] as const;

  return (
    <ProfileSubPageFrame title={tc("GoGoSpend")}>
      {/*
       * ONE child, on purpose. The frame puts its shared 24 between every child
       * it is given, and that rhythm is locked across all the profile sub-pages
       * — so the only way this page can have a rhythm of its own is to hand the
       * frame a single wrapper and set the spacing inside it. Adding a sibling
       * here would quietly put the shared 24 back between these blocks.
       */}
      <View style={styles.introPage}>
        <View style={styles.introSum}>
          {/*
           * RN has no CSS gradient, so the wash is an absolutely positioned Svg —
           * the same way the add panel above draws its own. `rx` rounds it to the
           * block's corner so no square edge shows through.
           */}
          <Svg height="100%" style={styles.introSumWash} width="100%">
            <Defs>
              <LinearGradient
                id={INTRO_SUM_GRADIENT_ID}
                x1="0"
                y1="0"
                x2="0.35"
                y2="1"
              >
                <Stop offset="0" stopColor={SPEND_INTRO_FRAME.gradientFrom} />
                <Stop offset="1" stopColor={SPEND_INTRO_FRAME.gradientTo} />
              </LinearGradient>
            </Defs>
            <Rect
              fill={`url(#${INTRO_SUM_GRADIENT_ID})`}
              height="100%"
              rx={INTRO_SUM_RADIUS}
              width="100%"
            />
          </Svg>

          {/*
           * The knocked-over cup and what came out of it. Drawn before the text
           * so the text paints over it, and clipped by the block's own
           * `overflow: hidden` — the cup is deliberately bigger than its corner.
           */}
          <View style={styles.introSpill}>
            <Text style={styles.introCup}>{SPEND_INTRO_CUP}</Text>
            {SPEND_INTRO_DROPS.map((drop) => (
              <View
                key={`${drop.left}-${drop.top}`}
                style={[
                  styles.introDrop,
                  {
                    borderRadius: drop.size / 2,
                    height: drop.size,
                    left: drop.left,
                    opacity: drop.opacity,
                    top: drop.top,
                    width: drop.size,
                  },
                ]}
              />
            ))}
          </View>

          <Text style={styles.introSumSmall}>
            {tc("One ฿60 coffee, every day")}
          </Text>
          {/*
           * Computed, not written into the copy: the figure is `60 × 365` in one
           * place, so it cannot drift away from the line above it, and it reads
           * the same in all three languages.
           *
           * The label is the settled figure, not the ticking one — a screen
           * reader announcing every frame of a count-up is unusable.
           */}
          <Text
            accessibilityLabel={formatIntroBaht(SPEND_INTRO_YEARLY_BAHT)}
            style={styles.introSumBig}
          >
            {formatIntroBaht(counted)}
          </Text>
          <Text style={styles.introSumSmall}>{tc("a year")}</Text>
        </View>

        <View style={styles.introHeadGroup}>
          <Text style={styles.introHeadline}>
            {tc("Your money has been sneaking off")}
          </Text>
          <Text style={styles.introSub}>
            {tc(
              "Let's catch it. Seconds a day, and it stops getting away with it.",
            )}
          </Text>
        </View>

        <View style={styles.introPoints}>
          {points.map(([title, line]) => (
            <View key={title} style={styles.introPoint}>
              <View style={styles.introMark}>
                <Text style={styles.introMarkGlyph}>→</Text>
              </View>
              <View style={styles.introPointBody}>
                <Text style={styles.introPointTitle}>{tc(title)}</Text>
                <Text style={styles.introPointLine}>{tc(line)}</Text>
              </View>
            </View>
          ))}
        </View>

        {/* The loud way on and the quiet way past, as one pair. */}
        <View style={styles.introActions}>
          <Pressable
            accessibilityRole="button"
            onPress={onLeave}
            style={styles.introStart}
          >
            <Text style={styles.introStartLabel}>{tc("Let's start!")}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={onLeave}
            style={styles.introSkip}
          >
            <Text style={styles.introSkipLabel}>{tc("Skip")}</Text>
          </Pressable>
        </View>
      </View>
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
    /*
     * "C · lit panel" (owner call 2026-08-30). A raised, green-tinted surface
     * with a shadow under it, so the thing a member types into sits ON the
     * screen. Rounder than the cards below it — corner radius was deliberately
     * left out of the locked spec, so the panel may lead.
     */
    /** The gradient sits behind everything and must never eat a tap. */
    panelWash: {
      bottom: 0,
      left: 0,
      pointerEvents: "none",
      position: "absolute",
      right: 0,
      top: 0,
    },
    addPanel: {
      // Under the gradient, not instead of it — the wash covers this entirely.
      // It only shows if the Svg fails to draw, and then the panel still reads.
      backgroundColor: colors.panelRaised,
      borderColor: pickThemed(colors, colors.borderStrong, "#34544A"),
      borderRadius: PANEL_RADIUS,
      borderWidth: 1,
      elevation: 10,
      gap: spacing.sm,
      padding: spacing.md,
      shadowColor: "#000000",
      shadowOffset: { width: 0, height: 12 },
      shadowOpacity: 0.34,
      shadowRadius: 24,
    },
    card: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: radii.lg,
      borderWidth: 1,
      gap: spacing.sm,
      padding: spacing.md,
    },
    /*
     * Five columns that share the width, so the tiles stay wide enough to hit
     * and the whole row never scrolls.
     */
    bankRow: {
      flexDirection: "row",
      gap: spacing.sm,
      marginTop: BANK_ROW_SEAM,
    },
    bankColumn: {
      alignItems: "center",
      flex: 1,
      gap: 6,
    },
    /*
     * White whatever the theme, because that is the ground every bank's real
     * logo is drawn for. The hairline keeps it from vanishing into the light
     * theme's pale mint card.
     */
    bankSlot: {
      alignItems: "center",
      alignSelf: "stretch",
      // Square (owner call 2026-08-30) — the shape bank logos are drawn for.
      // The height follows the column width, which is never below the 44 floor:
      // five columns of the narrowest phone still leave 49 each.
      aspectRatio: 1,
      backgroundColor: "#FFFFFF",
      borderColor: colors.border,
      borderRadius: 12,
      borderWidth: 1,
      justifyContent: "center",
    },
    bankCode: {
      fontFamily: typography.family,
      fontSize: 11,
      fontWeight: typography.actionWeight,
      letterSpacing: 0.4,
    },
    /*
     * `colors.ink` reads as white on the dark theme, which is what the owner
     * asked for, and flips to near-black on the light theme, where white on
     * pale mint would be invisible. 400 is the thinnest weight the app ships.
     */
    bankName: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 11,
      fontWeight: typography.bodyWeight,
    },
    bankMinute: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.labelWeight,
      marginTop: BANK_ROW_SEAM,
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
    /* ── the first look ──────────────────────────────────────────── */
    /** The intro's whole rhythm. See INTRO_GROUP_GAP for why it lives here. */
    introPage: {
      gap: INTRO_GROUP_GAP,
    },
    /** Headline and its line underneath, read as one thing. */
    introHeadGroup: {
      gap: INTRO_PAIR_GAP,
    },
    introActions: {
      gap: INTRO_ACTION_GAP,
    },
    /*
     * The same values in light and dark, on purpose — see SPEND_INTRO_FRAME.
     * `overflow: hidden` is load-bearing: the cup is wider than its corner and
     * is meant to be cut off by the block's edge.
     */
    introSum: {
      alignItems: "center",
      // Under the wash, not instead of it. Only shows if the Svg fails to
      // draw, and then the block still reads.
      backgroundColor: SPEND_INTRO_FRAME.gradientTo,
      borderColor: SPEND_INTRO_FRAME.edge,
      borderRadius: INTRO_SUM_RADIUS,
      borderWidth: 1,
      gap: 6,
      justifyContent: "center",
      minHeight: INTRO_SUM_HEIGHT,
      overflow: "hidden",
      paddingHorizontal: spacing.md,
      paddingVertical: 26,
    },
    /** Behind everything, and must never eat a tap. */
    introSumWash: {
      bottom: 0,
      left: 0,
      pointerEvents: "none",
      position: "absolute",
      right: 0,
      top: 0,
    },
    introSpill: {
      bottom: 0,
      left: 0,
      pointerEvents: "none",
      position: "absolute",
      right: 0,
      top: 0,
    },
    /*
     * The system emoji, so no `fontFamily` — the platform's own emoji font is
     * what should draw it, and naming Apple's would break Android. It cannot be
     * recoloured, so opacity is the only lever (owner call 2026-08-30).
     */
    introCup: {
      bottom: SPEND_INTRO_CUP_LOOK.bottom,
      fontSize: SPEND_INTRO_CUP_LOOK.fontSize,
      height: SPEND_INTRO_CUP_LOOK.size,
      lineHeight: SPEND_INTRO_CUP_LOOK.size,
      opacity: SPEND_INTRO_CUP_LOOK.opacity,
      position: "absolute",
      right: SPEND_INTRO_CUP_LOOK.right,
      transform: [{ rotate: SPEND_INTRO_CUP_LOOK.rotation }],
      width: SPEND_INTRO_CUP_LOOK.size,
    },
    introDrop: {
      backgroundColor: SPEND_INTRO_FRAME.figure,
      position: "absolute",
    },
    introSumSmall: {
      color: SPEND_INTRO_FRAME.caption,
      fontFamily: typography.family,
      fontSize: typography.caption + SPEND_INTRO_CAPTION_LIFT,
      lineHeight: typography.captionLineHeight + SPEND_INTRO_CAPTION_LIFT,
      textAlign: "center",
    },
    introSumBig: {
      color: SPEND_INTRO_FRAME.figure,
      fontFamily: typography.family,
      fontSize: INTRO_FIGURE_SIZE,
      fontWeight: "700",
      lineHeight: INTRO_FIGURE_LINE,
    },
    introHeadline: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: INTRO_HEADLINE_SIZE,
      fontWeight: typography.pageTitleWeight,
      lineHeight: INTRO_HEADLINE_LINE,
    },
    introSub: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.label,
      lineHeight: typography.bodyLineHeight,
    },
    introPoints: {
      gap: spacing.md,
    },
    introPoint: {
      flexDirection: "row",
      gap: spacing.sm,
    },
    introMark: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderRadius: radii.chip,
      height: 26,
      justifyContent: "center",
      marginTop: 1,
      width: 26,
    },
    introMarkGlyph: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.actionWeight,
    },
    introPointBody: {
      flex: 1,
      gap: 2,
      minWidth: 0,
    },
    introPointTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.action,
      fontWeight: typography.titleWeight,
      lineHeight: typography.actionLineHeight,
    },
    introPointLine: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: typography.captionLineHeight,
    },
    introStart: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: 48,
    },
    introStartLabel: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: typography.action,
      fontWeight: typography.actionWeight,
      lineHeight: typography.actionLineHeight,
    },
    /* The quiet way past, under the loud one. */
    introSkip: {
      alignItems: "center",
      justifyContent: "center",
      minHeight: CONTROL_HEIGHT,
    },
    introSkipLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: typography.captionLineHeight,
      textDecorationLine: "underline",
    },
    /*
     * The Quest tab strip, copied (owner call 2026-08-30: "make 1st item the
     * same design as 2nd"). A track with the segments inside it, and selection
     * shown by a lighter fill plus a coloured border rather than a solid green
     * pill — which is what made it read as another Save button.
     *
     * Every segment carries the border so only its COLOUR changes on selection;
     * adding a border on activation would shift the label by 1px.
     */
    segment: {
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: radii.sm + SEGMENT_TRACK_PADDING,
      borderWidth: 1,
      flexDirection: "row",
      gap: SEGMENT_TRACK_PADDING,
      padding: SEGMENT_TRACK_PADDING,
    },
    segmentOption: {
      alignItems: "center",
      borderColor: "transparent",
      borderRadius: radii.sm,
      borderWidth: 1,
      flex: 1,
      flexDirection: "row",
      gap: spacing.xs,
      justifyContent: "center",
      // The pressable IS the segment, so the 44 floor lives here — the track's
      // own padding is not tappable.
      minHeight: CONTROL_HEIGHT,
      paddingHorizontal: spacing.sm,
    },
    /*
     * The ring, not a colour swap: the chosen segment keeps its normal look so
     * nothing suggests the guess is wrong — only that it is unconfirmed.
     */
    segmentOptionAsk: {
      borderColor: colors.warning,
    },
    segmentOptionOn: {
      backgroundColor: colors.card,
      // One green cannot serve both themes at a 3:1 boundary — same per-theme
      // pick the Quest strip makes.
      borderColor: pickThemed(colors, colors.accentSoft, colors.primary),
    },
    /** Stands in for the Quest tab's icon, so the row gap spaces it the same. */
    segmentArrow: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
    },
    segmentLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: "400",
      textAlign: "center",
    },
    segmentLabelOn: {
      color: pickThemed(colors, colors.accent, colors.primaryDark),
    },
    /*
     * Rows inside keep the panel's own rhythm; the margins are the whole point
     * of the wrapper — they widen only the seams at the group's edges.
     *
     * The two margins are deliberately UNEQUAL so the two gaps LOOK equal
     * (owner call 2026-08-30). At the top, the amount row centres a 20pt glyph
     * in a 53pt box, so ~13pt of that row's own slack reads as part of the gap.
     * At the bottom there is no slack — the note field's border is its edge —
     * so that 13pt is added back as margin.
     */
    entryGroup: {
      gap: ENTRY_GROUP_ROW_GAP,
      marginBottom: spacing.xs + ENTRY_GROUP_OPTICAL_BOTTOM,
      marginTop: spacing.xs,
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
      // Without this the field keeps its intrinsic width and shoves the hint
      // beside it off the panel's right edge.
      minWidth: 0,
      fontFamily: typography.family,
      // +8 on the headline scale (owner call 2026-08-30) — the typed number is
      // the one thing on this panel that should be unmissable.
      fontSize: typography.headline + AMOUNT_TYPE_LIFT,
      fontWeight: typography.pageTitleWeight,
      // Raised with the type: the 44 floor no longer clears a 36px line.
      minHeight: CONTROL_HEIGHT + AMOUNT_TYPE_LIFT,
    },
    /*
     * Same 38 height as Save, so the amount line ends on a control that lines
     * up with the panel's other edges instead of a stray icon.
     */
    cameraButton: {
      alignItems: "center",
      borderColor: colors.borderStrong,
      borderRadius: radii.chip,
      borderWidth: 1,
      flexShrink: 0,
      height: SAVE_BUTTON_HEIGHT,
      justifyContent: "center",
      width: 44,
    },
    cameraButtonOn: {
      backgroundColor: colors.primarySoft,
      borderColor: colors.primary,
    },
    /** Colour only — react-native-svg needs it as a prop, not a style. */
    cameraGlyph: {
      color: colors.primary,
    },
    slipHint: {
      color: colors.primary,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.labelWeight,
    },
    /*
     * A failed read is not an alarm — the member is already sitting where they
     * can type the amount themselves, so it reads as a note, not an error.
     */
    slipHintBad: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.captionWeight,
      lineHeight: typography.captionLineHeight,
    },
    amountHint: {
      color: colors.textSoft,
      // The input beside it is flex:1, so without this the hint is squeezed to
      // one word per line.
      flexShrink: 0,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.captionWeight,
    },
    chipRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: spacing.xs,
    },
    /*
     * Profile's Edit button, copied down to its 32pt height (owner call
     * 2026-08-30: "same design as 3rd item, especially size").
     *
     * That height is BELOW the 44pt floor in UI_DESIGN_SYSTEM §1. The Edit
     * button has always been under it, so this matches a shipped exception
     * rather than inventing one — but it is an exception, and the owner has
     * been told. One number here takes it back to 44.
     */
    chip: {
      alignItems: "center",
      borderColor: colors.borderStrong,
      borderRadius: radii.chip,
      borderWidth: 1,
      flexDirection: "row",
      gap: 6,
      height: EDIT_BUTTON_HEIGHT,
      justifyContent: "center",
      paddingHorizontal: spacing.md,
    },
    /** A category the member invented has no hue, so selection falls back to brand. */
    chipOnNeutral: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    chipNew: {
      borderStyle: "dashed",
    },
    chipEmoji: {
      fontSize: 14,
    },
    chipLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 12,
      fontWeight: "500",
    },
    /*
     * A chosen chip is filled with its hue at full strength, so the label needs
     * a dark ink: every hue in the set is a light pastel, and the theme's own
     * ink is near-white on the dark theme.
     */
    chipLabelOn: {
      color: colors.onPrimaryDark,
      fontWeight: "700",
    },
    chipLabelOnNeutral: {
      color: colors.onPrimary,
      fontWeight: "700",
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
    /*
     * Full panel width (owner call 2026-08-30) at 38 tall — BELOW the 44 floor
     * in UI_DESIGN_SYSTEM §1, the same exception the category chips carry. The
     * full width keeps the target easy to hit despite the short height.
     *
     * No marginTop: the entry group's own marginBottom sets the gap, and both
     * would stack.
     */
    saveButton: {
      alignItems: "center",
      alignSelf: "stretch",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      minHeight: SAVE_BUTTON_HEIGHT,
      paddingHorizontal: spacing.lg,
    },
    saveLabel: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: typography.actionWeight,
      lineHeight: typography.labelLineHeight,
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
    /* Every number below is FavoriteBrandsHero's — the banner this copies. */
    historyCard: {
      alignItems: "center",
      backgroundColor: pickThemed(colors, "#F2FBF8", colors.fieldMuted),
      borderColor: pickThemed(colors, "#D8F0E8", colors.border),
      borderRadius: radii.lg,
      borderWidth: 1,
      boxShadow: "0 4px 16px rgba(16, 53, 34, 0.10)",
      flexDirection: "row",
      gap: spacing.md,
      overflow: "hidden",
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
    },
    historyCopy: {
      alignItems: "flex-start",
      flex: 1,
      gap: spacing.xs,
      minWidth: 0,
    },
    historyTitle: {
      color: colors.primaryDark,
      fontFamily: typography.family,
      fontSize: 16,
      fontWeight: "700",
      lineHeight: 22,
    },
    historyLine: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 13,
      lineHeight: 18,
    },
    /*
     * 36 is the banner's own button height. Below the 44 floor, and allowed
     * here for the same reason the shortcut card allows it: this is a label
     * inside the target, not the target.
     */
    historyPill: {
      alignItems: "center",
      backgroundColor: colors.primary,
      borderRadius: radii.chip,
      justifyContent: "center",
      marginTop: spacing.xs,
      minHeight: 36,
      paddingHorizontal: spacing.lg,
    },
    historyPillLabel: {
      color: colors.onPrimary,
      fontFamily: typography.family,
      fontSize: typography.label,
      fontWeight: typography.actionWeight,
      lineHeight: typography.labelLineHeight,
    },
    /*
     * Stands in for the rendered artwork the sibling banners carry. The circle
     * holds the picture's footprint, so real art can replace the icon without
     * the copy column changing width. `borderColor` doubles as the icon's own
     * colour — react-native-svg takes it as a prop, not a style.
     */
    historyArt: {
      alignItems: "center",
      backgroundColor: colors.primarySoft,
      borderColor: colors.primary,
      borderRadius: radii.chip,
      borderWidth: 1,
      height: 76,
      justifyContent: "center",
      width: 76,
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
