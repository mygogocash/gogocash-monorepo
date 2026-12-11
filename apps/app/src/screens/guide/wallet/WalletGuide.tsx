import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useIntl } from "react-intl";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { AmountStillOwedNotice } from "@mobile/components/AmountStillOwedNotice";
import { PaidOnlyWithdrawNotice } from "@mobile/components/PaidOnlyWithdrawNotice";
import { motion } from "@mobile/theme/motion";
import { CustomerAccountResourceState } from "@mobile/account/CustomerAccountResourceState";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import {
  formatWalletTxBrand,
  formatWalletTxInfo,
  formatWalletTxListInfo,
  mapListCheckToWalletTxRows,
  type WalletTxRow,
  type WalletTxStatus,
} from "@mobile/api/walletTransactions";
import { isWalletResourceBlocking } from "@mobile/api/walletTypes";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { resolveOfferMediaUrl } from "@mobile/api/mediaUrl";
import { BRAND_LOGO_IMAGE_WIDTH } from "@mobile/api/optimizedImageUrl";
import { getMobileEnv } from "@mobile/config/env";
import { filterHiddenProfileMenuItems } from "@mobile/config/featureFlags";
import {
  GuideCopyPill,
  GuideMoneyCard,
  GuideMoneyText,
  GuidePill,
  GuideSearch,
  GuideSegmented,
  GuideTintTop,
} from "@mobile/design/guide/GuideBlocks";
import {
  GuideButton,
  GuideEmptyState,
  GuideIconDisc,
  GuideMenuRow,
  GuideRoundButton,
  GuideSection,
} from "@mobile/design/guide/GuideControls";
import { GuideSelectedFill } from "@mobile/design/guide/GuideMotion";
import { GuideSheet, GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { GText } from "@mobile/design/guide/GuideText";
import { guideButtonWords, GUIDE_ROUND } from "@mobile/design/guide/guideTokens";
import { webLineOfficialFab } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { useSessionAppChrome } from "@mobile/navigation/appChrome";
import {
  ArrowRight,
  CalendarDays,
  ChatCircleDots,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileText,
  HelpCircle,
  Landmark,
  ShoppingBagOpen,
  Ticket,
  Trophy,
  UserPlus,
  type IconComponent,
} from "@mobile/theme/icons";
import { useGuide } from "@mobile/design/guide/useGuide";
import { goBackOr } from "@mobile/navigation/goBackOr";
import { useAmountsHidden } from "@mobile/wallet/hideAmounts";

import {
  filterWalletRows,
  guideWalletSampleRows,
  isFutureMonth,
  isWalletMonthPicked,
  walletAmountTone,
  walletStatusColor,
  walletLocale,
  walletLongDate,
  walletMonthLabel,
  walletMonthShort,
  walletPickerYears,
  walletRowKind,
  walletShortDate,
  WALLET_GUIDE_PREVIEW_ROWS,
  type WalletGuideFilter,
  type WalletGuideLedgerMoney,
  type WalletGuideTab,
  type WalletRowKind,
} from "./walletGuideModel";
import { walletBrandLine, walletListLine, walletSheetNote, walletStatusWords, type WalletSheetNote, type WalletWords } from "./walletBrandWords";

/** Room under the last row for the floating bottom bar (drawing: 112). */
export const GUIDE_NAV_CLEARANCE = 112;

const KIND_ICON: Record<WalletRowKind, IconComponent> = {
  adjustment: FileText,
  quest: Trophy,
  referral: UserPlus,
  shop: ShoppingBagOpen,
  withdraw: Landmark,
};

/**
 * The member's rows; in a fixture build, the drawing's sample rows dated back
 * from today. The resource rides along so a page can tell "still loading" or
 * "could not load" apart from a month that is really empty.
 */
export function useWalletGuideRows() {
  const fixtures = getMobileEnv().accountDataSource === "fixtures";
  const resource = useCustomerAccountResource({
    enabled: !fixtures,
    fixtureData: [] as WalletTxRow[],
    resourceId: "walletTransactions",
  });
  const rows = useMemo<readonly WalletTxRow[]>(() => {
    if (fixtures) return guideWalletSampleRows(new Date());
    return Array.isArray(resource.data)
      ? (resource.data as WalletTxRow[])
      : mapListCheckToWalletTxRows(resource.data);
  }, [fixtures, resource.data]);
  return { resource, rows };
}

function useWalletLocale() {
  return walletLocale(useIntl().locale);
}

/** Opens on All time (owner, 2026-10-22) unless a month AND its year are passed in. */
export function useWalletGuideFilter(initial?: Partial<WalletGuideFilter>) {
  const picked = initial?.month != null && initial?.year != null;
  const [filter, setFilter] = useState<WalletGuideFilter>({
    month: picked ? (initial?.month ?? null) : null,
    query: initial?.query ?? "",
    tab: initial?.tab ?? "all",
    year: picked ? (initial?.year ?? null) : null,
  });
  return { filter, setFilter };
}

/** The month sheet: whether it is open, and the choice on it before OK. */
type WalletMonthSheetView = {
  readonly open: boolean;
  readonly allTime: boolean;
  readonly month: number;
  readonly year: number;
};

/** Closed; each opening starts again from the pill's month. */
function closedMonthSheet(): WalletMonthSheetView {
  const now = new Date();
  return { allTime: true, month: now.getMonth(), open: false, year: now.getFullYear() };
}

/**
 * Where the member is on the Wallet list. The screen draws this page below the
 * desktop line and the desktop list from it up, so the place covers both: one
 * search and one tab, and each layout's other controls for when it comes back.
 */
export type WalletListView = {
  readonly query: string;
  readonly tab: WalletGuideTab;
  /** The desktop list: its status, date range and page, and its cashback help. */
  readonly status: "all" | WalletTxStatus;
  readonly dateDays: number;
  readonly page: number;
  readonly helpOpen: boolean;
  /** This page: its month (both null: All time) and the month sheet. */
  readonly month: number | null;
  readonly year: number | null;
  readonly monthSheet: WalletMonthSheetView;
};

/** The place and its setter travel together, so neither can be passed alone. */
export type WalletListViewState = {
  readonly view: WalletListView;
  readonly setView: Dispatch<SetStateAction<WalletListView>>;
};

/** The list's place: kept by the screen above its desktop-line switch, or by a layout drawn alone. */
export function useWalletListView(): WalletListViewState {
  const [view, setView] = useState<WalletListView>(() => ({
    dateDays: 0,
    helpOpen: false,
    month: null,
    monthSheet: closedMonthSheet(),
    page: 1,
    query: "",
    status: "all",
    tab: "all",
    year: null,
  }));
  return { view, setView };
}

/** The pill's words: the picked month, or "All time". */
function useWalletPeriodLabel(filter: WalletGuideFilter): string {
  const tc = useCopy();
  const locale = useWalletLocale();
  return isWalletMonthPicked(filter) ? walletMonthLabel(filter.year, filter.month, locale) : tc("All time");
}

/** Nothing to list: per month, "try another month"; over All time, the member has none yet. */
function WalletGuideEmpty({ filter }: { filter: WalletGuideFilter }) {
  const tc = useCopy();
  return isWalletMonthPicked(filter) ? (
    <GuideEmptyState icon={CalendarDays} line={tc("Try another month")} title={tc("No transactions this month")} />
  ) : (
    <GuideEmptyState icon={CalendarDays} line={tc("Your cashback and withdrawals will show here")} title={tc("No transactions yet")} />
  );
}

/** Tabs, search and the one month pill (flow 1), with the month sheet behind the pill. */
export function WalletGuideControls({
  filter,
  monthSheet,
  setFilter,
}: {
  filter: WalletGuideFilter;
  /** The month sheet, when the page's keeper holds it; left out, the controls keep it. */
  monthSheet?: { sheet: WalletMonthSheetView; setSheet: (next: WalletMonthSheetView) => void };
  setFilter: (next: WalletGuideFilter) => void;
}) {
  const tc = useCopy();
  const periodLabel = useWalletPeriodLabel(filter);
  const [ownSheet, setOwnSheet] = useState(closedMonthSheet);
  const { sheet, setSheet } = monthSheet ?? { setSheet: setOwnSheet, sheet: ownSheet };
  return (
    <>
      <GuideSegmented<WalletGuideTab>
        onChange={(tab) => setFilter({ ...filter, tab })}
        options={[
          { label: tc("All"), value: "all" },
          { label: tc("Earned"), value: "earn" },
          { label: tc("Withdraw"), value: "withdraw" },
        ]}
        value={filter.tab}
      />
      <View style={{ gap: 8, marginTop: 4 }}>
        <GuideSearch
          onChange={(query) => setFilter({ ...filter, query })}
          placeholder={tc("Search shop or transaction ID")}
          value={filter.query}
        />
        <GuidePill
          icon={CalendarDays}
          label={periodLabel}
          testID="guide-wallet-month-pill"
          onPress={() => {
            // Each opening starts from the pill's month, so a cancelled pick never comes back.
            const now = new Date();
            setSheet({
              allTime: !isWalletMonthPicked(filter),
              month: filter.month ?? now.getMonth(),
              open: true,
              year: filter.year ?? now.getFullYear(),
            });
          }}
        />
      </View>
      <WalletMonthSheet
        onChange={setSheet}
        onClose={() => setSheet({ ...sheet, open: false })}
        onPick={(picked) => {
          setFilter({ ...filter, month: picked?.month ?? null, year: picked?.year ?? null });
          setSheet({ ...sheet, open: false });
        }}
        sheet={sheet}
      />
    </>
  );
}

/**
 * "All time" + the year chips + 4×3 month boxes; future months cannot be
 * picked; OK applies. All time (owner, 2026-10-22) clears the month; picking a
 * year or a month leaves it. A chip that changes the choice ticks (haptic
 * language, owner 2026-10-22); one already on stays silent.
 */
function WalletMonthSheet({
  onChange,
  onClose,
  onPick,
  sheet,
}: {
  onChange: (next: WalletMonthSheetView) => void;
  onClose: () => void;
  onPick: (picked: { month: number; year: number } | null) => void;
  sheet: WalletMonthSheetView;
}) {
  const g = useGuide();
  const tc = useCopy();
  const locale = useWalletLocale();
  const now = new Date();
  const { allTime, month, year } = sheet;
  // The chosen chip's solid fill fades in over its edge (founder option B, 2026-10-23).
  const chipStyle = {
    alignItems: "center" as const,
    backgroundColor: "transparent",
    borderColor: g.line,
    borderRadius: GUIDE_ROUND,
    borderWidth: 1,
    height: 36,
    justifyContent: "center" as const,
    paddingHorizontal: 16,
  };
  return (
    <GuideSheet onClose={onClose} title={tc("Choose month")} visible={sheet.open}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <MotionPressable
          hoverLift={false}
          accessibilityLabel={tc("All time, every month")}
          accessibilityRole="button"
          accessibilityState={{ selected: allTime }}
          hitSlop={{ bottom: 4, top: 4 }}
          onPress={() => {
            if (!allTime) playHaptic("segmentChange");
            onChange({ ...sheet, allTime: true });
          }}
          style={chipStyle}
        >
          <GuideSelectedFill borderColor={g.solid} color={g.solid} outset={1} radius={GUIDE_ROUND} selected={allTime} />
          <GText bold color={allTime ? g.white : g.ink} size={14}>
            {tc("All time")}
          </GText>
        </MotionPressable>
        {walletPickerYears(now).map((y) => {
          const on = !allTime && y === year;
          return (
            <MotionPressable
              hoverLift={false}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              hitSlop={{ bottom: 4, top: 4 }}
              key={y}
              onPress={() => {
                if (!on) playHaptic("segmentChange");
                onChange({ ...sheet, allTime: false, month: isFutureMonth(y, month, now) ? now.getMonth() : month, year: y });
              }}
              style={chipStyle}
            >
              <GuideSelectedFill borderColor={g.solid} color={g.solid} outset={1} radius={GUIDE_ROUND} selected={on} />
              <GText bold color={on ? g.white : g.ink} size={14}>
                {String(y)}
              </GText>
            </MotionPressable>
          );
        })}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {Array.from({ length: 12 }, (_, m) => {
          const future = isFutureMonth(year, m, now);
          const on = !allTime && m === month && !future;
          return (
            <MotionPressable
              hoverLift={false}
              accessibilityLabel={`${walletMonthShort(m, locale)} ${year}`}
              accessibilityRole="button"
              accessibilityState={{ disabled: future, selected: on }}
              disabled={future}
              key={m}
              onPress={() => {
                if (!on) playHaptic("segmentChange");
                onChange({ ...sheet, allTime: false, month: m });
              }}
              style={{
                alignItems: "center",
                backgroundColor: g.surface,
                borderRadius: 12,
                height: 44,
                justifyContent: "center",
                opacity: future ? 0.45 : 1,
                width: "22.9%",
                flexGrow: 1,
              }}
            >
              <GuideSelectedFill color={g.button} radius={12} selected={on} />
              <GText
                bold={on}
                color={on ? g.white : future ? g.ink3 : g.ink}
                size={14}
                style={on ? guideButtonWords() : undefined}
              >
                {walletMonthShort(m, locale)}
              </GText>
            </MotionPressable>
          );
        })}
      </View>
      <GuideButton label={tc("OK")} onPress={() => onPick(allTime ? null : { month, year })} />
    </GuideSheet>
  );
}

/**
 * The row's round mark: the shop's logo when it has one (owner, 2026-10-23),
 * else the kind icon. A logo that fails to load falls back to the icon rather
 * than leaving an empty circle.
 */
export function WalletRowMark({ row, size }: { row: WalletTxRow; size: 40 | 56 }) {
  const g = useGuide();
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const uri = row.logoRef
    ? resolveOfferMediaUrl(row.logoRef, getMobileEnv().apiUrl, { width: BRAND_LOGO_IMAGE_WIDTH })
    : undefined;
  if (uri && failedUri !== uri) {
    return (
      <Image
        accessible={false}
        cachePolicy="memory-disk"
        contentFit="contain"
        onError={() => setFailedUri(uri)}
        recyclingKey={row.id}
        source={{ uri }}
        style={{ backgroundColor: g.surface, borderRadius: GUIDE_ROUND, flexShrink: 0, height: size, width: size }}
        testID="guide-wallet-logo"
      />
    );
  }
  return (
    <View testID="guide-wallet-kind-icon">
      <GuideIconDisc icon={KIND_ICON[walletRowKind(row)]} size={size} />
    </View>
  );
}

/** A transaction row: the round mark (brand logo or kind icon), name / date · item / status word, amount on the right. */
function WalletGuideRow({
  last,
  onPress,
  row,
}: {
  last: boolean;
  onPress: () => void;
  row: WalletTxRow;
}) {
  const g = useGuide();
  const tc = useCopy();
  const locale = useWalletLocale();
  const tone = walletAmountTone(row, g);
  // The brand decides (owner 2026-11-04): its name leads the status, the reason and a take-back.
  const brandLine = walletBrandLine(row);
  const listLine = walletListLine(row);
  const status = walletStatusWords(row);
  return (
    <MotionPressable
      hoverLift={false}
      pressScale={motion.scale.subtlePress}
      accessibilityRole="button"
      onPress={onPress}
      pressedTint={g.surface}
      style={{
        alignItems: "flex-start",
        backgroundColor: "transparent",
        borderBottomColor: g.line,
        borderBottomWidth: last ? 0 : 1,
        flexDirection: "row",
        gap: 12,
        paddingVertical: 12,
      }}
      testID="guide-wallet-row"
    >
      <WalletRowMark row={row} size={40} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <GText bold numberOfLines={1} size={14}>
          {brandLine ? tc(brandLine.text, brandLine.values) : formatWalletTxBrand(row, tc)}
        </GText>
        <GText color={g.ink2} numberOfLines={1} size={12}>
          {/* A failed order says why here instead of the product (#3052), in the brand's name. */}
          {`${walletShortDate(row.ts, locale)} · ${listLine ? tc(listLine.text, listLine.values) : formatWalletTxListInfo(row, tc)}`}
        </GText>
        <GText color={walletStatusColor(row.status, g)} size={12}>
          {tc(status.text, status.values)}
        </GText>
      </View>
      {/* Follows the money card's eye: "*****" while amounts are hidden. */}
      <GuideMoneyText
        bold
        color={tone.color}
        size={14}
        style={tone.struck ? { textDecorationLine: "line-through" } : null}
        testID="guide-wallet-row-amount"
        value={row.amount}
      />
    </MotionPressable>
  );
}

const TYPE_WORD: Record<WalletRowKind, string> = {
  adjustment: "Balance adjustment",
  quest: "GoGoQuest prize",
  referral: "Referral bonus",
  shop: "Earned",
  withdraw: "Withdraw",
};

/** Tap a row → this sheet: icon, amount, status, then type / date / brand / product / ID with Copy. */
function WalletDetailSheet({
  onClose,
  row,
}: {
  onClose: () => void;
  row: WalletTxRow | null;
}) {
  const g = useGuide();
  const tc = useCopy();
  const locale = useWalletLocale();
  if (!row) return null;
  const kind = walletRowKind(row);
  const tone = walletAmountTone(row, g);
  const lines: Array<[string, ReactNode]> = [
    [tc("Type"), tc(TYPE_WORD[kind])],
    [tc("Date"), walletLongDate(row.ts, locale)],
  ];
  if (kind === "shop" || kind === "adjustment")
    lines.push([tc("Brand"), formatWalletTxBrand(row, tc)]);
  if (kind === "withdraw" && row.info) lines.push([tc("Account"), row.info]);
  else if (row.info && !row.infoIsStatusFallback)
    lines.push([tc("Product"), formatWalletTxInfo(row, tc)]);
  // 18B (#4812): a referral bonus taken back or given back says so in the sheet,
  // as its list row does; a partner line has its own notice block below.
  else if (kind === "adjustment" && row.info && !row.partnerNotice)
    lines.push([tc("Reason"), formatWalletTxInfo(row, tc)]);
  const id = row.identifiers[0]?.value;
  const note = walletSheetNote(row);
  const status = walletStatusWords(row);
  return (
    <GuideSheet onClose={onClose} visible>
      <View style={{ gap: 16 }} testID="guide-wallet-detail">
        <View style={{ alignItems: "center", gap: 8, marginTop: -24 }}>
          <WalletRowMark row={row} size={56} />
          <View
            style={{ alignItems: "baseline", flexDirection: "row", gap: 4 }}
          >
            <GuideMoneyText
              bold
              color={tone.color}
              size={28}
              style={
                tone.struck ? { textDecorationLine: "line-through" } : null
              }
              testID="guide-wallet-detail-amount"
              value={row.amount}
            />
            <GText bold color={tone.color} size={14}>
              {row.currency}
            </GText>
          </View>
          <GText color={walletStatusColor(row.status, g)} size={14}>
            {tc(status.text, status.values)}
          </GText>
        </View>
        <View>
          {lines.map(([label, value]) => (
            <View
              key={label}
              style={{
                alignItems: "center",
                borderBottomColor: g.line,
                borderBottomWidth: 1,
                flexDirection: "row",
                gap: 12,
                justifyContent: "space-between",
                minHeight: 48,
              }}
            >
              <GText color={g.ink2} size={14}>
                {label}
              </GText>
              <GText
                bold
                numberOfLines={1}
                size={14}
                style={{ flexShrink: 1, textAlign: "right" }}
              >
                {value}
              </GText>
            </View>
          ))}
          {id ? (
            <View
              style={{
                alignItems: "center",
                borderBottomColor: g.line,
                borderBottomWidth: 1,
                flexDirection: "row",
                gap: 12,
                justifyContent: "space-between",
                minHeight: 48,
              }}
            >
              <GText color={g.ink2} size={14}>
                {tc("Transaction ID")}
              </GText>
              <View
                style={{ alignItems: "center", flexDirection: "row", gap: 8 }}
              >
                <GText bold size={14}>
                  {id}
                </GText>
                <GuideCopyPill value={id} />
              </View>
            </View>
          ) : null}
          {/* Waiting, rejected, on hold or taken back: what happened, in the brand's name (owner 2026-11-04). */}
          {note ? <WalletNoteBlock note={note} /> : null}
        </View>
      </View>
    </GuideSheet>
  );
}

/** A sheet's explanation box: heading, title, lines, then "Chat with us" when the member may want to ask. */
function WalletNoteBlock({ note }: { note: WalletSheetNote }) {
  const g = useGuide();
  const tc = useCopy();
  const say = (words: WalletWords) => tc(words.text, words.values);
  return (
    <View style={{ backgroundColor: g.surface, borderRadius: 12, gap: 4, marginTop: 16, padding: 12 }} testID={note.testID}>
      {note.heading ? (
        <GText color={g.ink2} size={12}>
          {say(note.heading)}
        </GText>
      ) : null}
      {note.title ? (
        <GText bold size={14}>
          {say(note.title)}
        </GText>
      ) : null}
      {note.lines.map((line) => (
        <GText color={g.ink2} key={line.text} size={14}>
          {say(line)}
        </GText>
      ))}
      {note.chat ? (
        <MotionPressable
          accessibilityRole="link"
          hoverLift={false}
          onPress={() => openExternalUrl(webLineOfficialFab.href)}
          style={{ alignSelf: "flex-start", marginTop: 4 }}
        >
          <GText bold color={g.greenText} size={14} style={{ textDecorationLine: "underline" }}>
            {say(note.chat)}
          </GText>
        </MotionPressable>
      ) : null}
    </View>
  );
}

/** A list of rows that opens the detail sheet. */
export function WalletGuideRowList({ rows }: { rows: readonly WalletTxRow[] }) {
  const [open, setOpen] = useState<WalletTxRow | null>(null);
  return (
    <View>
      {rows.map((row, index) => (
        <WalletGuideRow
          key={row.id}
          last={index === rows.length - 1}
          onPress={() => setOpen(row)}
          row={row}
        />
      ))}
      <GuideSheetPresence>{open ? <WalletDetailSheet onClose={() => setOpen(null)} row={open} /> : null}</GuideSheetPresence>
    </View>
  );
}

export type WalletGuideMoney = WalletGuideLedgerMoney & {
  amount: string;
  currency: string;
  myCashback: string | null;
  pending: string;
  rejected: string;
  total: string;
  withdrawn: string;
};

function StatusTile({
  color,
  label,
  testID,
  value,
  wide = false,
}: {
  color: string;
  label: string;
  testID?: string;
  value: string;
  wide?: boolean;
}) {
  const g = useGuide();
  return (
    <View
      style={{
        backgroundColor: g.surface,
        borderRadius: 12,
        gap: 4,
        padding: 12,
        width: wide ? "100%" : "48.8%",
        flexGrow: 1,
      }}
      testID={testID}
    >
      <View style={{ alignItems: "center", flexDirection: "row", gap: 8 }}>
        <View
          style={{
            backgroundColor: color,
            borderRadius: GUIDE_ROUND,
            height: 8,
            width: 8,
          }}
        />
        <GText color={g.ink2} size={12}>
          {label}
        </GText>
      </View>
      <GuideMoneyText bold size={16} value={value} />
    </View>
  );
}

/** The Wallet page body (drawing "Wallet · this month"). */
export function WalletGuidePage({
  corrections,
  money,
  paidOnlyFrom,
  stillOwedTHB,
  rows,
  viewState,
}: {
  /**
   * #3473: the bank-details correction panel, when a withdrawal waits on the
   * member. The drawn page has no place for it, and without it a phone member
   * could not fix their details at all, so it sits above the cashback status.
   */
  corrections?: ReactNode;
  money: WalletGuideMoney;
  /**
   * #3107: the paid-only cut-over the server announces (ISO instant). The
   * notice sits under the correction panel; null or absent shows nothing.
   */
  paidOnlyFrom?: string | null;
  /**
   * #3107 D3-B: how much of a partner take-back the balance could not cover
   * (THB). The notice sits above the paid-only notice; null or absent shows
   * nothing.
   */
  stillOwedTHB?: number | null;
  rows: readonly WalletTxRow[];
  /**
   * The list's place, kept by the screen (useWalletListView). The screen swaps this
   * page for the desktop list at the desktop line, so a page that kept it itself
   * would start over after a rotation, a resize or a fold across it. Left out, the
   * page keeps its own.
   */
  viewState?: WalletListViewState;
}) {
  const g = useGuide();
  const tc = useCopy();
  const router = useRouter();
  const chrome = useSessionAppChrome();
  const ownViewState = useWalletListView();
  const { view, setView } = viewState ?? ownViewState;
  const filter: WalletGuideFilter = { month: view.month, query: view.query, tab: view.tab, year: view.year };
  const setFilter = (next: WalletGuideFilter) =>
    setView((current) => ({
      ...current,
      ...next,
      // The desktop list goes back to its first page when the search or tab it shares changes.
      page: next.query === current.query && next.tab === current.tab ? current.page : 1,
    }));
  const shown = filterWalletRows(rows, filter);
  // The money card's eye hides every figure on the page, the still-owed notice's included.
  const amountsHidden = useAmountsHidden();
  // Same market gate as the Profile menu's missing-order entry.
  const showMissingOrder =
    filterHiddenProfileMenuItems([{ href: "/missing-orders" }], chrome.features)
      .length > 0;
  // Status grid, two columns. The fee tile always shows, so Total earned −
  // Total withdrawn − Withdrawal fees − in progress ± adjustments reads as
  // Withdrawable; in progress and adjustments only when there are any. An odd
  // count lets the last tile take the full row, so the grid never ends ragged.
  const tiles: Array<{ color: string; key: string; label: string; value: string }> = [
    { color: g.gold, key: "pending", label: tc("Pending"), value: money.pending },
    { color: g.red, key: "rejected", label: tc("Rejected"), value: money.rejected },
    { color: g.ink3, key: "withdrawn", label: tc("Total withdrawn"), value: money.withdrawn },
    { color: g.silver, key: "fees", label: tc("Withdrawal fees"), value: money.fees },
  ];
  if (money.inProgress != null) {
    tiles.push({ color: g.amber, key: "in-progress", label: tc("Withdrawals in progress"), value: money.inProgress });
  }
  if (money.adjustments != null) {
    tiles.push({ color: g.ink, key: "adjustments", label: tc("Balance adjustments"), value: money.adjustments });
  }
  if (money.myCashback != null) {
    tiles.push({ color: g.green, key: "mycashback", label: tc("MyCashback total"), value: money.myCashback });
  }
  return (
    <View
      style={{
        backgroundColor: g.page,
        paddingBottom: GUIDE_NAV_CLEARANCE,
      }}
    >
      <GuideTintTop
        card={
          <GuideMoneyCard
            action={{
              icon: ArrowRight,
              label: tc("Withdraw"),
              onPress: () => router.push("/withdraw"),
            }}
            amount={money.amount}
            currency={money.currency}
            label={tc("Withdrawable cashback")}
            subLabel={tc("Total cashback earned")}
            subValue={money.total}
          />
        }
        header={
          <View
            style={{
              alignItems: "center",
              flexDirection: "row",
              justifyContent: "space-between",
            }}
          >
            <GText
              accessibilityRole="header"
              bold
              size={22}
              testID="guide-wallet-title"
            >
              {tc("Wallet")}
            </GText>
            <GuideRoundButton
              accessibilityLabel={tc("How the wallet works")}
              icon={HelpCircle}
              iconSize={24}
              onPress={() => router.push("/faqs")}
              tone="white"
            />
          </View>
        }
      />
      <View style={{ gap: 32, paddingHorizontal: 16, paddingTop: 32 }}>
        {corrections}
        <AmountStillOwedNotice
          amountHidden={amountsHidden}
          owedTHB={stillOwedTHB}
          testID="wallet-amount-still-owed"
        />
        <PaidOnlyWithdrawNotice
          from={paidOnlyFrom}
          testID="wallet-paid-only-notice"
        />
        <GuideSection title={tc("Cashback status")}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {tiles.map((tile, index) => (
              <StatusTile
                color={tile.color}
                key={tile.key}
                label={tile.label}
                testID={`guide-wallet-tile-${tile.key}`}
                value={tile.value}
                wide={tiles.length % 2 === 1 && index === tiles.length - 1}
              />
            ))}
          </View>
          <MotionPressable
            hoverLift={false}
            pressScale={motion.scale.subtlePress}
            accessibilityRole="button"
            onPress={() => router.push("/wallet/coupons")}
            pressedTint={g.surface}
            style={{
              alignItems: "center",
              backgroundColor: "transparent",
              borderColor: g.line,
              borderRadius: 12,
              borderWidth: 1,
              flexDirection: "row",
              gap: 12,
              height: 52,
              marginTop: 4,
              paddingHorizontal: 12,
            }}
          >
            <Ticket color={g.ink} size={24} />
            <GText size={16} style={{ flex: 1 }}>
              {tc("Use a withdrawal coupon code")}
            </GText>
            <ChevronRight color={g.ink3} size={16} />
          </MotionPressable>
        </GuideSection>
        <GuideSection title={tc("Transactions")}>
          <WalletGuideControls
            filter={filter}
            monthSheet={{ setSheet: (monthSheet) => setView((current) => ({ ...current, monthSheet })), sheet: view.monthSheet }}
            setFilter={setFilter}
          />
          {shown.length === 0 ? (
            <WalletGuideEmpty filter={filter} />
          ) : (
            <View>
              <WalletGuideRowList
                rows={shown.slice(0, WALLET_GUIDE_PREVIEW_ROWS)}
              />
              {shown.length > WALLET_GUIDE_PREVIEW_ROWS ? (
                <GuideButton
                  count={tc("({count} items)", { count: shown.length })}
                  kind="outline"
                  label={tc("View more")}
                  onPress={() =>
                    router.push({
                      // No month in the link means All time on the full list too.
                      params: isWalletMonthPicked(filter)
                        ? { month: String(filter.month), q: filter.query, tab: filter.tab, year: String(filter.year) }
                        : { q: filter.query, tab: filter.tab },
                      pathname: "/wallet/transactions",
                    })
                  }
                  style={{ marginTop: 4 }}
                />
              ) : null}
            </View>
          )}
        </GuideSection>
        <GuideSection title={tc("Need help?")}>
          <View>
            {showMissingOrder ? (
              <GuideMenuRow
                end={ExternalLink}
                endSize={20}
                icon={FileText}
                label={tc("Report a missing order")}
                onPress={() => router.push("/missing-orders")}
              />
            ) : null}
            <GuideMenuRow
              end={ExternalLink}
              endSize={20}
              icon={UserPlus}
              label={tc("Invite friends")}
              onPress={() => router.push("/referral")}
            />
            <GuideMenuRow
              end={ExternalLink}
              endSize={20}
              icon={ChatCircleDots}
              label={tc("Chat with us on LINE")}
              last
              onPress={() => openExternalUrl(webLineOfficialFab.href)}
            />
          </View>
        </GuideSection>
      </View>
    </View>
  );
}

/** "View more" → every row of the month (drawing "Wallet · full list"). */
export function WalletGuideAllTransactions({
  initial,
}: {
  initial: Partial<WalletGuideFilter>;
}) {
  const g = useGuide();
  const tc = useCopy();
  const router = useRouter();
  const { resource, rows } = useWalletGuideRows();
  const { filter, setFilter } = useWalletGuideFilter(initial);
  const periodLabel = useWalletPeriodLabel(filter);
  const shown = filterWalletRows(rows, filter);
  // The page draws edge to edge, so the back row clears the status bar itself.
  const insets = useSafeAreaInsets();
  // Same hold as the Wallet page: no "No transactions" until the list has loaded.
  const blocked = isWalletResourceBlocking(resource.status);
  return (
    <View
      style={{
        backgroundColor: g.page,
        paddingBottom: GUIDE_NAV_CLEARANCE,
      }}
    >
      <View
        style={{
          alignItems: "center",
          flexDirection: "row",
          gap: 12,
          paddingBottom: 8,
          paddingHorizontal: 16,
          paddingTop: insets.top + 16,
        }}
        testID="guide-wallet-all-header"
      >
        <GuideRoundButton
          accessibilityLabel={tc("Back")}
          icon={ChevronLeft}
          onPress={() => goBackOr(router, "/wallet")}
        />
        <GText accessibilityRole="header" bold size={22}>
          {tc("All transactions")}
        </GText>
      </View>
      <View style={{ gap: 16, paddingHorizontal: 16 }}>
        <View style={{ gap: 4 }}>
          <WalletGuideControls filter={filter} setFilter={setFilter} />
        </View>
        {blocked ? (
          <CustomerAccountResourceState
            embedded
            resource={resource}
            resourceLabel="wallet transactions"
          />
        ) : shown.length === 0 ? (
          <WalletGuideEmpty filter={filter} />
        ) : (
          <View>
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                paddingTop: 8,
              }}
            >
              <GText bold color={g.ink3} size={12}>
                {periodLabel}
              </GText>
              <GText color={g.ink3} size={12}>
                {tc("{count} items", { count: shown.length })}
              </GText>
            </View>
            <WalletGuideRowList rows={shown} />
            <View style={{ alignItems: "center", paddingVertical: 16 }}>
              <GText color={g.ink3} size={12}>
                {isWalletMonthPicked(filter) ? tc("That's every transaction this month") : tc("That's every transaction")}
              </GText>
            </View>
          </View>
        )}
      </View>
    </View>
  );
}
