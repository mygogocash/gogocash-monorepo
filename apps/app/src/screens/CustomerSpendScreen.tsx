import { Redirect, useRouter } from "expo-router";
import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import {
  Linking,
  Pressable,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { IntlContext } from "react-intl";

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
  G,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
} from "react-native-svg";

import { ApiError } from "@mobile/api/client";
import { ChevronDown, Download } from "@mobile/theme/icons";
import { SpendNewCategorySheet } from "@mobile/components/SpendNewCategorySheet";
import { SpendDatePicker } from "@mobile/components/SpendDatePicker";
import {
  addSpendTx,
  createSpendCategory,
  fetchSpendCategories,
  fetchSpendMonths,
  fetchSpendSummary,
  fetchSpendTxs,
  readSpendSlip,
  type SpendCategoryRow,
  type SpendMonthRow,
  type SpendSummary,
  type SpendTxRow,
  type SpendTxType,
} from "@mobile/spend/spendResource";
import {
  monthOverMonthPercent,
  previousMonth,
  slipAmountToInput,
  spendCategoryLookFor,
  spendDirectionBars,
  spendGroupedSlices,
  spendDonutArcs,
  spendMonthLabel,
  spendPanelGradient,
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
import {
  pickSpendSlipFromPhotos,
  pickSpendSlipPhoto,
  takeSpendSlipPhoto,
} from "@mobile/spend/pickSpendImportFile";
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
/** Where a slip photo can come from, in the order the menu offers them. */
type SlipSource = "photos" | "camera" | "files";

const INTRO_GROUP_GAP = 32;
const INTRO_PAIR_GAP = 8;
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
 * 4 more than the panel's own `spacing.sm` rhythm (owner call 2026-08-30) — the
 * amount, categories and note need room to breathe now that the typed number
 * runs at 36pt.
 */
const ENTRY_GROUP_ROW_GAP = spacing.sm + 4;

/**
 * Air above and below the entry group, on top of the panel's own `spacing.sm`.
 *
 * Equal on both sides (owner call 2026-09-07). The group carried 6 above and 19
 * below, which put 16 between it and the row above and 29 between it and Save —
 * enough of a difference to read as a mistake rather than a grouping.
 */
const ENTRY_GROUP_OUTER_GAP = spacing.sm;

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
  /*
   * Every hook has to run on every render, and four early returns sit below —
   * the feature flag, the auth guard, and the two the first-look page needs.
   * Reading the locale after those made the hook count jump the moment
   * `introSeen` resolved, which is the render every member reaches: React threw
   * "Rendered more hooks than during the previous render" and GoGoSpend came up
   * blank. `useContext` rather than `useIntl` because the latter throws when no
   * provider is mounted, and the month name has a sane English fallback.
   */
  const locale = useContext(IntlContext)?.locale ?? "en";
  const router = useRouter();
  const spendLive = useMarketSpendEnabled();
  const { isAuthed } = useAuthGuardSession();

  const [txType, setTxType] = useState<SpendTxType>("expense");
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState<string>(
    STARTER_EXPENSE_CATEGORIES[0],
  );
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  /*
   * The panel's one feedback line. `tone` exists because success and failure
   * used to render in the same `colors.ink` and were indistinguishable even
   * when they were on screen at all.
   */
  const [message, setMessage] = useState<{
    text: string;
    tone: "good" | "bad";
  } | null>(null);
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
  /** Whether the "where is the slip" menu under the camera is showing. */
  const [slipMenuOpen, setSlipMenuOpen] = useState(false);
  /*
   * The day the row will be filed under, `YYYY-MM-DD`. Filled in with today and
   * changeable, because a spend is often recorded after the fact (owner call
   * 2026-09-07) — the panel used to save everything on today, so a Saturday
   * lunch remembered on Monday became a Monday lunch.
   *
   * A slip read WRITES here rather than to a hidden field of its own, so the
   * date printed on the paper is shown to the member and can be corrected
   * before saving. It stays where they leave it after a save, which is what
   * makes catching up on several days one pass instead of many.
   */
  const [entryDate, setEntryDate] = useState(() => bangkokToday());

  const [selectedMonth, setSelectedMonth] = useState<string>(() =>
    bangkokMonth(0),
  );
  const [months, setMonths] = useState<SpendMonthRow[]>([]);
  const [monthDropdownOpen, setMonthDropdownOpen] = useState(false);
  const [summaryFilter, setSummaryFilter] = useState<"all" | "in" | "out">(
    "all",
  );

  const [summary, setSummary] = useState<SpendSummary | null>(null);
  const [lastMonth, setLastMonth] = useState<SpendSummary | null>(null);
  /*
   * This month's own read did not come back — which is NOT a quiet synonym for
   * an empty month.
   *
   * Seen on the simulator 2026-09-11: every spend read returned 428 and the
   * card rendered ฿0.00, "No last month to compare" and "Nothing recorded
   * yet". `summary` was null because the read threw, and every
   * `summary?.<field> ?? 0` downstream turned that into a confident zero. On
   * the one screen in this app that is about a member's money, a request we
   * could not complete must never be drawn as a month they did not spend in.
   *
   * Still fabricated: the first paint of every visit, where `summary` is null
   * because nothing has been asked for yet and the card draws zeroes for that
   * moment too. Suppressing those needs a loading state the card does not have
   * a design for; it belongs with the summary card's own redesign, not here.
   */
  const [monthUnreachable, setMonthUnreachable] = useState(false);
  /*
   * Tracked apart from `lastMonth` for the same reason. Both a failed read and
   * a genuinely first month leave `lastMonth` null, and only one of them
   * entitles the card to say "No last month to compare" — which is a claim
   * about what last month held, not about our own connection.
   */
  const [lastMonthFailed, setLastMonthFailed] = useState(false);
  const [txs, setTxs] = useState<SpendTxRow[]>([]);
  /*
   * The member's own categories. Empty until the fetch lands, which is exactly
   * what `spendCategoryLookFor` wants — every chip keeps its old look rather
   * than flashing the neutral tag on the way in.
   */
  const [ownCategories, setOwnCategories] = useState<SpendCategoryRow[]>([]);
  const [namingCategory, setNamingCategory] = useState(false);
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

  const refresh = useCallback(async () => {
    /*
     * This month is the one read the card cannot draw without, so it is
     * awaited on its own and its failure is a state rather than a silence.
     * The others still fail quiet — a chip row of starters is a far better
     * outcome than a page that will not draw because one list did not arrive
     * — but a failure is now RECORDED rather than flattened into an empty
     * success, because "we did not get last month" and "last month was empty"
     * are different sentences and the card says one of them out loud.
     */
    let thisMonth: SpendSummary | null;
    try {
      thisMonth = await fetchSpendSummary(selectedMonth);
    } catch {
      // The add panel stays usable: that was always the right call here, and
      // the only thing wrong with it was the fabricated zeroes beside it.
      setMonthUnreachable(true);
      return;
    }

    const [previous, monthList, rows, mine] = await Promise.all([
      fetchSpendSummary(previousMonth(selectedMonth))
        .then((row) => ({ reached: true, row }))
        .catch(() => ({ reached: false, row: null as SpendSummary | null })),
      fetchSpendMonths().catch(() => [] as SpendMonthRow[]),
      fetchSpendTxs(selectedMonth).catch(() => [] as SpendTxRow[]),
      fetchSpendCategories().catch(() => [] as SpendCategoryRow[]),
    ]);

    setSummary(thisMonth);
    setLastMonth(previous.row);
    setLastMonthFailed(!previous.reached);
    setMonths(monthList);
    setTxs(rows);
    setOwnCategories(mine);
    setMonthUnreachable(false);
  }, [selectedMonth]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /*
   * Starters first, then the member's own, deduped by name.
   *
   * Their categories were being stored and never handed back, so one they made
   * disappeared the moment they left the page and had to be retyped. Starters
   * lead because they are the ones most days need; a name that matches a
   * starter is not repeated, it just wears whatever look they gave it.
   */
  const starters =
    txType === "expense"
      ? STARTER_EXPENSE_CATEGORIES
      : STARTER_INCOME_CATEGORIES;
  const categories = useMemo(() => {
    const seen = new Set(starters.map((name) => name.trim().toLowerCase()));
    const mine = ownCategories
      .filter((row) => row.type === txType)
      .map((row) => row.name)
      .filter((name) => {
        const key = name.trim().toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    return [...starters, ...mine];
  }, [ownCategories, starters, txType]);

  const onNameCategory = useCallback(
    async (input: { name: string; emoji?: string; hue?: string }) => {
      setBusy(true);
      try {
        const made = await createSpendCategory({
          ...input,
          // Narrowed the same way the server does: categories are only ever
          // expense or income, while a transaction type can also be transfer.
          type: txType === "income" ? "income" : "expense",
        });
        // Straight into the list and straight into the field: the member named
        // it because they are about to use it.
        setOwnCategories((rows) => [
          made,
          ...rows.filter(
            (row) =>
              row.type !== made.type ||
              row.name.trim().toLowerCase() !== made.name.trim().toLowerCase(),
          ),
        ]);
        setCategory(made.name);
        setNamingCategory(false);
      } catch {
        setMessage({ text: tc("Could not add that category. Try again."), tone: "bad" });
      } finally {
        setBusy(false);
      }
    },
    [tc, txType],
  );

  const onSwitchType = useCallback((next: SpendTxType) => {
    // Either segment answers the ring's question, including the one already on.
    setSlipHint((hint) => (hint?.ok ? null : hint));
    setTxType(next);
    setCategory(
      next === "expense"
        ? STARTER_EXPENSE_CATEGORIES[0]
        : STARTER_INCOME_CATEGORIES[0],
    );
  }, []);

  /**
   * Read a slip, from wherever the member keeps it.
   *
   * Three sources rather than one (owner call 2026-09-11). This button used to
   * be the file browser alone, which on a phone is the Files app — the slip a
   * member had just screenshotted or photographed was in their camera roll,
   * where this could not reach, so the camera glyph promised something it never
   * did.
   */
  const onReadSlip = useCallback(
    async (from: SlipSource) => {
      setSlipMenuOpen(false);
      const picked =
        from === "photos"
          ? await pickSpendSlipFromPhotos()
          : from === "camera"
            ? await takeSpendSlipPhoto()
            : await pickSpendSlipPhoto();
      if (!picked.ok) {
        if (picked.reason === "denied") {
          setSlipHint({
            ok: false,
            text: tc("Allow photo access to pick a slip."),
          });
        } else if (picked.reason === "too_large") {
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
        setEntryDate(read.occurred_on);
        setSlipHint({ ok: true, text: tc("From your slip") });
      } catch (error) {
        const code = error instanceof ApiError ? error.code : undefined;
        setSlipHint({ ok: false, text: tc(spendImportUserMessage(code)) });
      } finally {
        setBusy(false);
      }
    },
    [tc],
  );

  const onSave = useCallback(async () => {
    const baht = Number(amount.replace(/,/g, ""));
    if (!Number.isFinite(baht) || baht <= 0) {
      setMessage({ text: tc("Type an amount first."), tone: "bad" });
      return;
    }
    const named = category.trim();
    if (!named) {
      setMessage({ text: tc("Give the category a name."), tone: "bad" });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      await addSpendTx({
        amount_minor: Math.round(baht * 100),
        type: txType,
        occurred_on: entryDate,
        category: named,
        note,
      });
      trackSpendTxAdded("manual");
      setAmount("");
      setNote("");
      setSlipHint(null);
      setMessage({
        text: txType === "expense" ? tc("Saved.") : tc("Money in saved."),
        tone: "good",
      });
      void refresh();
    } catch {
      setMessage({ text: tc("Could not save that. Try again."), tone: "bad" });
    } finally {
      setBusy(false);
    }
  }, [amount, category, entryDate, note, refresh, tc, txType]);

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
        setMessage({ text: tc("Could not open LINE to share this month."), tone: "bad" });
      });
    }
  }, [summary, tc]);

  /*
   * Everything the card is drawn from, worked out BEFORE the guards below.
   *
   * Six of these are hooks, and the guards return early — most importantly the
   * two for the first-look page, which stop rendering until `introSeen` has
   * resolved. Leaving them underneath meant the hook count grew on the render
   * where it resolved, which is the render every member reaches: React threw
   * "Rendered more hooks than during the previous render" and GoGoSpend came up
   * blank. Cheap enough to compute on a render that is about to redirect.
   */
  const spent = summary?.expense_minor ?? 0;
  const came = summary?.income_minor ?? 0;
  const leftOver = came - spent;
  const change = monthOverMonthPercent(spent, lastMonth?.expense_minor ?? 0);
  const cashback = txs
    .filter((row) => row.source === "autolog" && row.type === "income")
    .reduce((total, row) => total + row.amount_minor, 0);

  const activeSlices = useMemo(() => {
    if (!summary) return [];
    if (summaryFilter === "in") return summary.pie_in ?? [];
    return summary.pie ?? [];
  }, [summary, summaryFilter]);

  const SPEND_DONUT_RADIUS = 45;
  const SPEND_DONUT_CIRCUMFERENCE = 2 * Math.PI * SPEND_DONUT_RADIUS;

  const colourForCategory = useCallback(
    (categoryName: string) =>
      spendCategoryLookFor(categoryName, ownCategories).hue ??
      themeColors.muted,
    [ownCategories, themeColors.muted],
  );

  const donutArcs = useMemo(
    () =>
      spendDonutArcs(
        activeSlices,
        SPEND_DONUT_CIRCUMFERENCE,
        colourForCategory,
      ),
    [activeSlices, colourForCategory],
  );

  const directionBars = useMemo(
    () =>
      spendDirectionBars(
        summary?.income_minor ?? 0,
        summary?.expense_minor ?? 0,
      ),
    [summary],
  );

  const sliceGroups = useMemo(
    () =>
      spendGroupedSlices(
        summaryFilter,
        summary?.pie_in ?? [],
        summary?.pie ?? [],
      ),
    [summary, summaryFilter],
  );

  const dropdownMonths = useMemo(() => {
    if (months.length === 0) {
      return [
        {
          month: selectedMonth,
          expense_minor: summary?.expense_minor ?? 0,
          income_minor: summary?.income_minor ?? 0,
        },
      ];
    }
    if (!months.some((m) => m.month === selectedMonth)) {
      return [
        {
          month: selectedMonth,
          expense_minor: summary?.expense_minor ?? 0,
          income_minor: summary?.income_minor ?? 0,
        },
        ...months,
      ];
    }
    return months;
  }, [months, selectedMonth, summary]);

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
              {tc("Expense")}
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
              {tc("Income")}
            </Text>
          </Pressable>
        </View>

        {/*
         * The day this will be filed under (owner call 2026-09-07). Directly
         * under the money switch, because both answer "what am I recording"
         * before the amount answers "how much".
         *
         * A strip of the last fortnight with our own calendar behind it. This
         * briefly used the browser's `<input type="date">`, which cannot be
         * styled, which Chrome and Safari draw differently, and which becomes
         * the OS wheel on a phone — one control that looked like three things,
         * none of them GoGoSpend.
         */}
        <View style={styles.entryDateRow}>
          <SpendDatePicker
            onChange={setEntryDate}
            today={bangkokToday()}
            value={entryDate}
          />
        </View>

        {/*
         * Amount, categories and note are ONE entry group (owner call
         * 2026-08-30). The wrapper exists to buy extra air above and below it,
         * so the group reads as a unit separate from the date above and Save
         * below — the panel's own gap alone made all five rows equal.
         */}
        <View style={styles.entryGroup}>
          <View style={styles.amountRow}>
            <Text style={styles.amountCurrency}>฿</Text>
            <TextInput
              value={amount}
              onChangeText={setAmount}
              inputMode="decimal"
              placeholder="0"
              placeholderTextColor={themeColors.placeholder}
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
              accessibilityState={{ expanded: slipMenuOpen }}
              onPress={() => setSlipMenuOpen((open) => !open)}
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
                stroke={themeColors.primary}
                strokeWidth={1.75}
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <Path d="M3 8.5A1.5 1.5 0 0 1 4.5 7h2.2l1.1-2h8.4l1.1 2h2.2A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
                <Circle cx={12} cy={13} r={3.4} />
              </Svg>
            </Pressable>
          </View>
          {/*
           * Photos first, because that is where a slip already is: a member
           * screenshots a transfer far more often than they photograph paper,
           * and the files browser — the only source this button used to have —
           * cannot see the camera roll at all.
           */}
          {slipMenuOpen ? (
            <View style={styles.slipMenu}>
              {(
                [
                  ["photos", "Choose from photos"],
                  ["camera", "Take a photo"],
                  ["files", "Browse files"],
                ] as const
              ).map(([source, label]) => (
                <Pressable
                  key={source}
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => void onReadSlip(source)}
                  style={styles.slipMenuItem}
                >
                  <Text style={styles.slipMenuLabel}>{tc(label)}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}

          {slipHint ? (
            <Text style={slipHint.ok ? styles.slipHint : styles.slipHintBad}>
              {slipHint.ok ? `✦ ${slipHint.text}` : slipHint.text}
            </Text>
          ) : null}

          <View style={styles.chipRow}>
            {categories.map((name) => {
              const look = spendCategoryLookFor(name, ownCategories);
              const picked = category === name;
              return (
                <Pressable
                  key={name}
                  accessibilityRole="button"
                  accessibilityState={{ selected: picked }}
                  onPress={() => {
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
              onPress={() => setNamingCategory(true)}
              style={[styles.chip, styles.chipNew]}
            >
              <Text style={styles.chipLabel}>{tc("＋ New")}</Text>
            </Pressable>
          </View>

          <TextInput
            value={note}
            onChangeText={setNote}
            placeholder={tc("Note (optional)")}
            placeholderTextColor={themeColors.placeholder}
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

        {/*
         * Directly under the button that sets it.
         *
         * This line used to render at the very foot of the page, AFTER the
         * whole summary card, while Save sits at the top of the panel — so on
         * a phone both "Saved." and "Could not save that. Try again." landed a
         * full screen below the member's thumb. Save read as a button that did
         * nothing, which is exactly how a 428 on `POST /spend/txs` looked on
         * the simulator on 2026-09-11.
         */}
        {message ? (
          <Text
            accessibilityRole={message.tone === "bad" ? "alert" : undefined}
            style={[
              styles.message,
              message.tone === "bad" && styles.messageBad,
            ]}
            testID={`spend-message-${message.tone}`}
          >
            {message.text}
          </Text>
        ) : null}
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
          {/*
           * An arrow coming IN, not a rising line: the card's whole offer is
           * "Bring it in", and a growth chart promises numbers rather than
           * describing the thing the card actually does.
           */}
          <Download
            color={styles.historyArt.borderColor as string}
            size={40}
            strokeWidth={typography.iconStrokeWidth}
          />
        </View>
      </Pressable>

      {/* ── summary card ─────────────────────────────────────────────── */}
      {monthUnreachable ? (
        /*
         * No figures at all. Absent beats wrong here: a member whose month did
         * not arrive is better served by "we could not load it" than by a
         * ฿0.00 that says their records are gone.
         */
        <View style={[styles.card, styles.summaryHeroCard]}>
          <Text style={styles.loadFailedTitle}>
            {tc("We could not load this month")}
          </Text>
          <Text style={styles.step}>
            {tc(
              "Your records are safe. This is a connection problem, not an empty month.",
            )}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => void refresh()}
            style={styles.saveButton}
          >
            <Text style={styles.saveLabel}>{tc("Try again")}</Text>
          </Pressable>
        </View>
      ) : (
      <View style={[styles.card, styles.summaryHeroCard]}>
        {/* 1 · month dropdown */}
        <View style={styles.monthSection}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={spendMonthLabel(selectedMonth, locale)}
            onPress={() => setMonthDropdownOpen((open) => !open)}
            style={styles.monthDropdown}
          >
            <Text style={styles.monthDropdownLabel}>
              {spendMonthLabel(selectedMonth, locale)}
            </Text>
            <ChevronDown
              color={themeColors.muted}
              size={18}
              strokeWidth={typography.iconStrokeWidth}
            />
          </Pressable>

          {monthDropdownOpen ? (
            <View style={styles.monthMenu}>
              {dropdownMonths.map((m) => {
                const isSelected = m.month === selectedMonth;
                return (
                  <Pressable
                    key={m.month}
                    accessibilityRole="button"
                    onPress={() => {
                      setSelectedMonth(m.month);
                      setMonthDropdownOpen(false);
                    }}
                    style={[
                      styles.monthMenuItem,
                      isSelected && styles.monthMenuItemActive,
                    ]}
                  >
                    <Text
                      style={[
                        styles.monthMenuItemText,
                        isSelected && styles.monthMenuItemTextActive,
                      ]}
                    >
                      {spendMonthLabel(m.month, locale)}
                    </Text>
                    <Text style={styles.monthMenuItemSub}>
                      {formatSummaryBaht(m.expense_minor)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
        </View>

        {/* 2 · status */}
        <View style={styles.segmentRow}>
          <Pressable
            accessibilityRole="button"
            onPress={() => setSummaryFilter("all")}
            style={[
              styles.segmentButton,
              summaryFilter === "all" && styles.segmentButtonActive,
            ]}
          >
            <Text
              style={[
                styles.segmentButtonLabel,
                summaryFilter === "all" && styles.segmentButtonLabelActive,
              ]}
            >
              {tc("All")}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => setSummaryFilter("in")}
            style={[
              styles.segmentButton,
              summaryFilter === "in" && styles.segmentButtonActive,
            ]}
          >
            <Text
              style={[
                styles.segmentButtonLabel,
                summaryFilter === "in" && styles.segmentButtonLabelActive,
              ]}
            >
              {tc("Money in")}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => setSummaryFilter("out")}
            style={[
              styles.segmentButton,
              summaryFilter === "out" && styles.segmentButtonActive,
            ]}
          >
            <Text
              style={[
                styles.segmentButtonLabel,
                summaryFilter === "out" && styles.segmentButtonLabelActive,
              ]}
            >
              {tc("Money out")}
            </Text>
          </Pressable>
        </View>

        {/*
         * The month's body, and one big target for View all.
         *
         * The frames, the chart and the category list are ONE Pressable
         * (owner call 2026-09-11): a member after the detail aims at the
         * numbers, not at a 15px link under them. The month dropdown and the
         * All / in / out buttons stay OUTSIDE it — on web a Pressable renders
         * a <button>, and a button inside a button is invalid markup that
         * fires both handlers, so picking a filter would also navigate away.
         */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tc("View all")}
          onPress={() => router.push("/spend/all")}
          style={styles.summaryBody}
        >
          {/* 3 · frames */}
          <View style={styles.framesRow}>
            <View style={styles.frameCard}>
              <Text style={styles.frameLabel}>{tc("Money in")}</Text>
              <Text style={[styles.frameValue, styles.frameValuePos]}>
                +{formatSummaryBaht(came)}
              </Text>
            </View>
            <View style={styles.frameCard}>
              <Text style={styles.frameLabel}>{tc("Money out")}</Text>
              <Text style={styles.frameValue}>{formatSummaryBaht(spent)}</Text>
            </View>
            <View style={styles.frameCard}>
              <Text style={styles.frameLabel}>{tc("Left over")}</Text>
              <Text
                style={[
                  styles.frameValue,
                  leftOver >= 0 && styles.frameValuePos,
                ]}
              >
                {leftOver >= 0
                  ? `+${formatSummaryBaht(leftOver)}`
                  : `-${formatSummaryBaht(Math.abs(leftOver))}`}
              </Text>
            </View>
          </View>

          {change === null ? (
            /*
             * Silence when the read failed. We do not know what last month
             * held, and "No last month to compare" asserts that we do.
             */
            lastMonthFailed ? null : (
              <Text style={styles.step}>{tc("No last month to compare")}</Text>
            )
          ) : (
            <Text style={change <= 0 ? styles.deltaDown : styles.deltaUp}>
              {change <= 0 ? "▼" : "▲"} {Math.abs(change)}%{" "}
              {tc("vs last month")}
            </Text>
          )}

          {/* 4 · the chart */}
          <View style={styles.sectionLeadRow}>
            <Text style={styles.sectionLeadText}>
              {tc(
                summaryFilter === "all"
                  ? "In and out"
                  : summaryFilter === "in"
                    ? "Where it came from"
                    : "Where it went",
              )}
            </Text>
          </View>

          {/*
           * All compares the two directions; a ring cannot, because its arcs
           * would be parts of income-plus-spending, a total nobody tracks. The
           * other two modes are one direction split by category, which is what a
           * ring is actually for (owner call 2026-09-07, design A of two).
           */}
          {summaryFilter === "all" ? (
            <View style={styles.duo}>
              <View style={styles.duoRow}>
                <View style={styles.duoHead}>
                  <Text style={styles.duoLabelIn}>{tc("Money in")}</Text>
                  <Text style={styles.duoValueIn}>
                    {formatBaht(summary?.income_minor ?? 0)}
                  </Text>
                </View>
                <View style={styles.duoTrack}>
                  <View
                    style={[
                      styles.duoFillIn,
                      { width: directionBars.inWidth as `${number}%` },
                    ]}
                  />
                </View>
              </View>

              <View style={styles.duoRow}>
                <View style={styles.duoHead}>
                  <Text style={styles.duoLabelOut}>{tc("Money out")}</Text>
                  <Text style={styles.duoValueOut}>
                    {formatBaht(summary?.expense_minor ?? 0)}
                  </Text>
                </View>
                <View style={styles.duoTrack}>
                  <View
                    style={[
                      styles.duoFillOut,
                      { width: directionBars.outWidth as `${number}%` },
                    ]}
                  />
                </View>
              </View>

              <View style={styles.duoBalance}>
                <Text style={styles.duoBalanceLabel}>
                  {tc(directionBars.short ? "Short by" : "Left over")}
                </Text>
                <Text
                  style={
                    directionBars.short
                      ? styles.duoBalanceShort
                      : styles.duoBalanceLeft
                  }
                >
                  {directionBars.short ? "−" : "+"}
                  {formatBaht(Math.abs(directionBars.balance_minor))}
                </Text>
              </View>
            </View>
          ) : (
            <View style={styles.donutWrap}>
              <View style={styles.donutRing}>
                <Svg
                  accessibilityRole="image"
                  height="100%"
                  viewBox="0 0 118 118"
                  width="100%"
                >
                  <G fill="none" transform="rotate(-90 59 59)">
                    <Circle
                      cx={59}
                      cy={59}
                      r={SPEND_DONUT_RADIUS}
                      stroke={themeColors.fieldMuted}
                      strokeWidth={15}
                    />
                    {donutArcs.map((arc) => (
                      <Circle
                        key={arc.category}
                        cx={59}
                        cy={59}
                        r={SPEND_DONUT_RADIUS}
                        stroke={arc.colour}
                        strokeDasharray={`${arc.length} ${SPEND_DONUT_CIRCUMFERENCE}`}
                        strokeDashoffset={arc.offset}
                        strokeWidth={15}
                      />
                    ))}
                  </G>
                </Svg>
              </View>

              <View style={styles.donutLegend}>
                {donutArcs.length === 0 ? (
                  <Text style={styles.step}>
                    {tc(
                      summaryFilter === "in"
                        ? "No money in recorded"
                        : "Nothing recorded yet",
                    )}
                  </Text>
                ) : (
                  donutArcs.map((arc) => {
                    const look = spendCategoryLookFor(
                      arc.category,
                      ownCategories,
                    );
                    return (
                      <View key={arc.category} style={styles.donutLegendRow}>
                        <View
                          style={[
                            styles.donutDot,
                            { backgroundColor: arc.colour },
                          ]}
                        />
                        <Text numberOfLines={1} style={styles.donutLegendText}>
                          {look.emoji ? `${look.emoji} ` : ""}
                          {tc(arc.category)}
                        </Text>
                      </View>
                    );
                  })
                )}
              </View>
            </View>
          )}

          {/*
           * 5 · list. Every category from both directions on All, grouped so a
           * salary is never mistaken for a bill. Only All shows the headings —
           * with one group there is nothing to tell apart.
           */}
          {sliceGroups.map((group) => (
            <View key={group.direction} style={styles.groupWrap}>
              {summaryFilter === "all" ? (
                <View style={styles.groupHead}>
                  <View
                    style={
                      group.direction === "in"
                        ? styles.groupDotIn
                        : styles.groupDotOut
                    }
                  />
                  <Text style={styles.groupHeadLabel}>
                    {tc(group.direction === "in" ? "Money in" : "Money out")}
                  </Text>
                </View>
              ) : null}

              {group.slices.map((slice) => {
                const look = spendCategoryLookFor(
                  slice.category,
                  ownCategories,
                );
                const colour = colourForCategory(slice.category);
                return (
                  <View key={slice.category} style={styles.pieRow}>
                    <View style={styles.pieHeader}>
                      <Text style={styles.metric}>
                        {look.emoji ? `${look.emoji} ` : ""}
                        {tc(slice.category)}
                      </Text>
                      <Text style={styles.metric}>
                        {formatBaht(slice.amount_minor)}
                      </Text>
                    </View>
                    <View style={styles.pieTrack}>
                      <View
                        style={[
                          styles.pieBar,
                          {
                            backgroundColor: colour,
                            width: pieWidth(
                              slice.amount_minor,
                              group.total_minor,
                            ),
                          },
                        ]}
                      />
                    </View>
                  </View>
                );
              })}
            </View>
          ))}

          {cashback > 0 ? (
            <View style={styles.pieHeader}>
              <Text style={styles.metric}>{tc("GoGoCash cashback")}</Text>
              <Text style={styles.cashbackValue}>+{formatBaht(cashback)}</Text>
            </View>
          ) : null}
        </Pressable>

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
            disabled={busy}
            onPress={() => void onSharePie()}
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
      )}


      {/*
       * A sheet, not rows in the panel (owner call 2026-08-31, design A). The
       * panel is already the busiest thing on this page and naming a category
       * is a once-ever act — and the emoji keyboard covers the bottom of the
       * screen, so inline it would hide the colours being chosen from.
       */}
      {namingCategory ? (
        <SpendNewCategorySheet
          busy={busy}
          onClose={() => setNamingCategory(false)}
          onCreate={(input) => void onNameCategory(input)}
        />
      ) : null}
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

        {/*
         * One control, on purpose (owner call 2026-08-30). This sat next to a
         * "Skip" that ran the exact same handler — two labels promising
         * different things and doing the same one. The title bar's back arrow
         * is the way out, and the page never asks twice either way.
         */}
        <Pressable
          accessibilityRole="button"
          onPress={onLeave}
          style={styles.introStart}
        >
          <Text style={styles.introStartLabel}>{tc("Let's start!")}</Text>
        </Pressable>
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

function formatSummaryBaht(minor: number): string {
  const baht = minor / 100;
  return `฿${baht.toLocaleString("th-TH", {
    minimumFractionDigits: minor % 100 === 0 ? 0 : 2,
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
      borderColor: colors.panelLine,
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
      /*
       * The same air above and below (owner call 2026-09-07: "smoother").
       * It used to be 6 above and 19 below, which read as the group sliding
       * toward Save; the wrapper's job is to set the group apart, not to lean.
       */
      marginBottom: ENTRY_GROUP_OUTER_GAP,
      marginTop: ENTRY_GROUP_OUTER_GAP,
    },
    /* The picker owns its own heading, strip and calendar. */
    entryDateRow: {
      gap: spacing.sm,
    },
    amountRow: {
      alignItems: "center",
      borderBottomColor: colors.panelLine,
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
      /*
       * Both of these are load-bearing on iOS (seen on the simulator
       * 2026-09-11): at 36px with no explicit line box, the field clipped the
       * top of its own digits — the grey placeholder nought rendered as a bare
       * "u" and a typed 8 lost its upper loop. The line box has to be told to
       * clear the type, and the default vertical padding then has to come off
       * or the taller box pushes the baseline into the divider below.
       */
      lineHeight: CONTROL_HEIGHT + AMOUNT_TYPE_LIFT,
      paddingVertical: 0,
      // Raised with the type: the 44 floor no longer clears a 36px line.
      minHeight: CONTROL_HEIGHT + AMOUNT_TYPE_LIFT,
    },
    /*
     * Same 38 height as Save, so the amount line ends on a control that lines
     * up with the panel's other edges instead of a stray icon.
     */
    /*
     * The slip source menu. Sits in the flow under the amount rather than
     * floating: the panel is inside a scroll view, and an absolute menu here
     * was clipped by the categories row below it.
     */
    slipMenu: {
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderRadius: 12,
      borderWidth: 1,
      overflow: "hidden",
    },
    slipMenuItem: {
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      justifyContent: "center",
      minHeight: CONTROL_HEIGHT,
      paddingHorizontal: spacing.md,
    },
    slipMenuLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.actionWeight,
      lineHeight: typography.bodyLineHeight,
    },
    cameraButton: {
      alignItems: "center",
      borderColor: colors.panelLine,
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
      borderColor: colors.panelLine,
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
      paddingTop: spacing.xs,
    },
    /** Failure has to look unlike success; both were `colors.ink` before. */
    messageBad: {
      color: colors.danger,
    },
    loadFailedTitle: {
      color: colors.ink,
      fontFamily: typography.family,
      /*
       * `title`, not `headline`: there is no `headlineLineHeight` token, and a
       * 28px headline with a 28px line box is the clipping bug #2630 fixed in
       * the amount field. The title pair is the largest scale that ships with
       * a line height measured for it.
       */
      fontSize: typography.title,
      fontWeight: typography.pageTitleWeight,
      lineHeight: typography.titleLineHeight,
    },
    summaryHeroCard: {
      borderColor: pickThemed(colors, "#3B4A44", colors.borderStrong),
      gap: spacing.md,
    },
    /*
     * The tappable body. It carries the card's own gap, because wrapping the
     * rows in one view took them out of the card's flex gap and stacked the
     * frames, the chart and the list flush against each other.
     */
    summaryBody: {
      gap: spacing.md,
    },
    monthSection: {
      position: "relative",
      zIndex: 10,
    },
    monthDropdown: {
      alignItems: "center",
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: 10,
      borderWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: 44,
      paddingHorizontal: spacing.md,
    },
    monthDropdownLabel: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 15,
      fontWeight: typography.actionWeight,
      lineHeight: typography.bodyLineHeight,
    },
    monthMenu: {
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: 10,
      borderWidth: 1,
      marginTop: spacing.xs,
      overflow: "hidden",
    },
    monthMenuItem: {
      alignItems: "center",
      borderBottomColor: colors.border,
      borderBottomWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: 40,
      paddingHorizontal: spacing.md,
    },
    monthMenuItemActive: {
      backgroundColor: colors.primarySoft,
    },
    monthMenuItemText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: typography.body,
      lineHeight: typography.bodyLineHeight,
    },
    monthMenuItemTextActive: {
      color: colors.primary,
      fontWeight: typography.actionWeight,
    },
    monthMenuItemSub: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontVariant: ["tabular-nums"],
      lineHeight: typography.captionLineHeight,
    },
    segmentRow: {
      flexDirection: "row",
      gap: spacing.sm,
    },
    segmentButton: {
      alignItems: "center",
      borderColor: colors.border,
      borderRadius: radii.chip,
      borderWidth: 1,
      flex: 1,
      justifyContent: "center",
      minHeight: 40,
      paddingHorizontal: spacing.xs,
    },
    segmentButtonActive: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    segmentButtonLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 12.5,
      fontWeight: typography.captionWeight,
      lineHeight: 16,
    },
    segmentButtonLabelActive: {
      color: colors.onPrimaryDark,
      fontWeight: typography.actionWeight,
    },
    framesRow: {
      flexDirection: "row",
      gap: spacing.sm,
    },
    frameCard: {
      backgroundColor: colors.fieldMuted,
      borderColor: colors.border,
      borderRadius: 10,
      borderWidth: 1,
      flex: 1,
      gap: 3,
      minWidth: 0,
      paddingHorizontal: 9,
      paddingVertical: 10,
    },
    frameLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: 11,
      fontWeight: typography.captionWeight,
      lineHeight: 14,
    },
    frameValue: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 14,
      fontWeight: "700",
      fontVariant: ["tabular-nums"],
      lineHeight: 18,
    },
    frameValuePos: {
      color: colors.primary,
    },
    /*
     * The card is read in bands — filters, then the chart, then the
     * categories. `md` above the chart's heading and below the chart itself
     * makes the three read apart at a glance (owner call 2026-09-07), where the
     * card's own `sm` gap had them running together.
     */
    sectionLeadRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.sm,
      marginTop: spacing.md,
    },
    sectionLeadText: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.labelWeight,
      lineHeight: typography.captionLineHeight,
    },
    /*
     * "All" · money in against money out, two lengths off one edge (owner call
     * 2026-09-07). The larger fills the scale, so an overspent month just flips
     * which bar is long — no negative widths, nothing invented.
     */
    duo: {
      gap: spacing.sm,
      marginBottom: spacing.md,
    },
    duoRow: {
      gap: 5,
    },
    duoHead: {
      flexDirection: "row",
      justifyContent: "space-between",
    },
    duoLabelIn: {
      // Match frameLabel / duoBalanceLabel — semantic colour stays on amounts.
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: typography.captionLineHeight,
    },
    duoValueIn: {
      color: pickThemed(colors, colors.accentSoft, colors.primary),
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.actionWeight,
      lineHeight: typography.captionLineHeight,
    },
    duoLabelOut: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: typography.captionLineHeight,
    },
    duoValueOut: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.actionWeight,
      lineHeight: typography.captionLineHeight,
    },
    duoTrack: {
      backgroundColor: colors.fieldMuted,
      borderRadius: radii.sm,
      height: 14,
      overflow: "hidden",
    },
    duoFillIn: {
      backgroundColor: pickThemed(colors, colors.accentSoft, colors.primary),
      borderRadius: radii.sm,
      height: 14,
    },
    duoFillOut: {
      backgroundColor: colors.danger,
      borderRadius: radii.sm,
      height: 14,
    },
    /** The answer the two bars are being compared for, so it closes them off. */
    duoBalance: {
      alignItems: "baseline",
      borderTopColor: colors.border,
      borderTopWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      paddingTop: spacing.xs,
    },
    duoBalanceLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      lineHeight: typography.captionLineHeight,
    },
    duoBalanceLeft: {
      color: pickThemed(colors, colors.accentSoft, colors.primary),
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.actionWeight,
    },
    duoBalanceShort: {
      color: colors.danger,
      fontFamily: typography.family,
      fontSize: typography.body,
      fontWeight: typography.actionWeight,
    },
    /** One direction's categories, headed only when both are on screen. */
    groupWrap: {
      gap: spacing.sm,
    },
    groupHead: {
      alignItems: "center",
      flexDirection: "row",
      gap: 7,
    },
    groupDotIn: {
      backgroundColor: pickThemed(colors, colors.accentSoft, colors.primary),
      borderRadius: 2,
      height: 9,
      width: 9,
    },
    groupDotOut: {
      backgroundColor: colors.danger,
      borderRadius: 2,
      height: 9,
      width: 9,
    },
    groupHeadLabel: {
      color: colors.muted,
      fontFamily: typography.family,
      fontSize: typography.caption,
      fontWeight: typography.labelWeight,
      letterSpacing: 0.6,
      lineHeight: typography.captionLineHeight,
      textTransform: "uppercase",
    },
    donutWrap: {
      alignItems: "center",
      flexDirection: "row",
      // 24 between the ring and its names (owner call 2026-09-07).
      gap: spacing.lg,
      marginBottom: spacing.md,
      paddingVertical: spacing.xs,
    },
    /*
     * The ring spends whatever width the names do not need, and stays round
     * doing it — `flex: 1` for the leftover, `aspectRatio` to keep it square,
     * so the Svg inside can be 100% of both and let the viewBox do the scaling.
     */
    donutRing: {
      aspectRatio: 1,
      flex: 1,
    },
    /*
     * Sized by its own text now, not by what is left over. `flexShrink` keeps
     * a long category name giving way on a narrow phone rather than shoving
     * the ring off the card.
     */
    donutLegend: {
      flexShrink: 1,
      gap: 5,
      minWidth: 0,
    },
    donutLegendRow: {
      alignItems: "center",
      flexDirection: "row",
      gap: 7,
    },
    donutDot: {
      borderRadius: 3,
      flexShrink: 0,
      height: 10,
      width: 10,
    },
    donutLegendText: {
      color: colors.ink,
      fontFamily: typography.family,
      fontSize: 12,
      fontWeight: typography.bodyWeight,
      lineHeight: 16,
    },
  });
}
