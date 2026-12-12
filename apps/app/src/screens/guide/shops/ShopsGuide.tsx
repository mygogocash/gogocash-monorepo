import { useEffect, useRef, type ReactNode } from "react";
import {
  Image,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { RefreshControl } from "@mobile/components/RefreshControl";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@mobile/components/MotionPressable";
import { motion } from "@mobile/theme/motion";
import { BrandDetailLink } from "@mobile/components/BrandDetailLink";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { GuideSelectedFill } from "@mobile/design/guide/GuideMotion";
import { GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GuideSheet, GuideSheetPresence } from "@mobile/design/guide/GuideSheet";
import { GuideHeart, GuideSavedHeart } from "@mobile/design/guide/GuideShops";
import { GText } from "@mobile/design/guide/GuideText";
import { guideButtonWords, GUIDE_EDGE, type GuidePalette } from "@mobile/design/guide/guideTokens";
import { useCopy } from "@mobile/i18n/useCopy";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { TextInput } from "@mobile/theme/AppText";
import {
  ArrowLeft,
  ArrowsDownUp,
  Check,
  ChevronDown,
  Hourglass,
  Search,
  Storefront,
  Ticket,
  XCircle,
  type IconComponent,
} from "@mobile/theme/icons";
import { ShopDirectoryPagination } from "@mobile/screens/discovery/ShopDirectoryPagination";
import type { ShopDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";
import { useGuide, useGuideStyles } from "@mobile/design/guide/useGuide";
import {
  type GuideDirectorySheetState,
  useGuideDirectorySheet,
} from "@mobile/screens/guide/shops/guideDirectorySheet";

/** The frame's words and sorts (today's webShopDirectory, webBrandDirectory or webProductDiscovery). */
export type GuideDirectoryWords = {
  title: string;
  searchLabel: string;
  searchPlaceholder: string;
  /** Only where the page sorts. */
  sortLabel?: string;
  sortPills?: readonly { label: string; value: string }[];
};

/** The page's own words and sorts (today's webShopDirectory or webBrandDirectory). */
export type ShopsGuideWords = GuideDirectoryWords & {
  emptyTitle: string;
  emptyBody: string;
};

/** What a tile shows: an All shops row, or a category page's shop. */
export type ShopsGuideStore = Pick<ShopDirectoryStore, "brand" | "cashback" | "href" | "id" | "logoUri" | "tint"> &
  Partial<Pick<ShopDirectoryStore, "expireInDays" | "isXtra" | "label" | "platform" | "showGrabCoupon" | "xtraShopId">>;

/** The page around the tiles: back, title, search, categories, filters and their sheets. */
export type GuideDirectoryFrameProps = {
  testID: string;
  words: GuideDirectoryWords;
  /** "26 shops", already translated. */
  count: string;
  query: string;
  onQuery(value: string): void;
  /** The category chips; a page without them (รายการโปรด) leaves these out. */
  categories?: readonly string[];
  category?: string;
  onCategory?(value: string): void;
  /** The sort button; a page that does not sort leaves these out. */
  sort?: string;
  onSort?(value: string): void;
  /** A control under the search in place of the chips (รายการโปรด's tabs). */
  toolbar?: ReactNode;
  /** Pull to refresh on the page's scroll: the screen re-reads its own lists. */
  refreshing?: boolean;
  onRefresh?(): void;
  onBack(): void;
  /** The admin's page banner, when one is set (not drawn; kept above the search). */
  banner?: ReactNode;
  /** The tiles, cards or states under the filters. */
  children: ReactNode;
  /** The page in view, where the list has pages; picking another starts it again from the top. */
  page?: number;
  /** The open sheet, held by the screen so a crossing of the desktop line keeps it; the frame keeps its own when left out. */
  sheetState?: GuideDirectorySheetState;
};

export type ShopsGuideProps = Omit<GuideDirectoryFrameProps, "children" | "page" | "testID" | "words"> & {
  words: ShopsGuideWords;
  /** This page's shops (already searched, filtered, sorted and paged by the screen). */
  stores: readonly ShopsGuideStore[];
  page: number;
  totalPages: number;
  onPage(page: number): void;
  /** Where the shops come from the server a page at a time (All shops); ready when omitted. */
  status?: GuideDirectoryStatus;
  onRetry?(): void;
};

export type GuideDirectoryStatus = "error" | "loading" | "ready";

const COLUMNS = 3;
const GAP = 12;

/**
 * All shops, design C (owner picked 2026-10-10; canvas "ร้านค้าทั้งหมด" C1 +
 * the sort sheet and nothing-found): three small logo tiles a row under
 * today's search, categories, shop type, sort and count. Explore Brands uses
 * the same page with its own words and no shop type (owner, 2026-10-10).
 * Presentation only: the search, filters, sort and pages stay in the screens.
 */
export function ShopsGuide({ onPage, onRetry, page, status = "ready", stores, totalPages, ...frame }: ShopsGuideProps) {
  const styles = useGuideStyles(createStyles);
  const { width } = useWindowDimensions();
  const side = Math.floor((width - GUIDE_EDGE * 2 - GAP * (COLUMNS - 1)) / COLUMNS);
  return (
    <GuideDirectoryFrame {...frame} page={page} testID="shops-guide-screen">
      <GuideDirectoryNotice
        emptyBody={frame.words.emptyBody}
        emptyTitle={frame.words.emptyTitle}
        isEmpty={stores.length === 0}
        onRetry={onRetry}
        status={status}
      />
      {stores.length > 0 ? (
        <View style={styles.grid}>
          {stores.map((store) => (
            <ShopsGuideTile key={store.id} side={side} store={store} />
          ))}
        </View>
      ) : null}
      {totalPages > 1 ? <ShopDirectoryPagination activePage={page} onChangePage={onPage} totalPages={totalPages} /> : null}
    </GuideDirectoryFrame>
  );
}

/** The All shops page without its tiles (Discover fills it with product cards). */
export function GuideDirectoryFrame(props: GuideDirectoryFrameProps) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const ownSheet = useGuideDirectorySheet();
  const { sheet, setSheet } = props.sheetState ?? ownSheet;
  // #1416 — a chip far along the row (Travel) opens in view, or the row reads as
  // if "All" were picked. Offsets exist only after layout, so the picked chip's
  // onLayout scrolls it in (again on any re-layout) until the member taps a chip,
  // so a tap never jumps the row.
  const chipRow = useRef<ScrollView>(null);
  const chipTapped = useRef(false);
  // A page-number tap sits at the bottom of the list; the next page starts at the top.
  const pageScroll = useRef<ScrollView>(null);
  useEffect(() => {
    pageScroll.current?.scrollTo({ animated: false, y: 0 });
  }, [props.page]);
  const showPickedChip = (x: number) => {
    if (chipTapped.current) return;
    chipRow.current?.scrollTo({ animated: false, x });
  };
  const { words } = props;
  // As drawn: the sort title without today's trailing colon ("Sort by:" on Explore Brands).
  const sortTitle = (words.sortLabel ?? "").replace(/:$/, "");
  // "All" would repeat the "All" category, so the button reads the sort title until one is picked.
  const sortLabel = props.sort === "all" ? sortTitle : words.sortPills?.find((pill) => pill.value === props.sort)?.label;

  return (
    <View style={styles.root} testID={props.testID}>
      <ScrollView
        contentContainerStyle={[styles.page, { paddingBottom: insets.bottom + 40, paddingTop: insets.top + 16 }]}
        ref={pageScroll}
        refreshControl={
          props.onRefresh ? (
            <RefreshControl onRefresh={props.onRefresh} progressViewOffset={insets.top} refreshing={props.refreshing ?? false} style={{ zIndex: 1 }} tintColor={g.greenText} />
          ) : undefined
        }
        showsVerticalScrollIndicator={false}
        testID="guide-directory-scroll"
      >
        <View style={styles.topBar}>
          <GuideRoundButton accessibilityLabel={tc("Back")} icon={ArrowLeft} onPress={props.onBack} />
          <GText accessibilityRole="header" bold size={16}>
            {tc(words.title)}
          </GText>
          <View style={styles.spacer} />
        </View>
        {props.banner}
        <View style={styles.search}>
          <Search color={g.ink3} size={18} />
          <TextInput
            accessibilityLabel={tc(words.searchLabel)}
            autoCapitalize="none"
            autoCorrect={false}
            inputMode="search"
            onChangeText={props.onQuery}
            placeholder={tc(words.searchPlaceholder)}
            placeholderTextColor={g.ink3}
            returnKeyType="search"
            // The browser's focus ring stays off (as GuideSearch).
            style={[styles.searchInput, { outlineStyle: "none" } as never]}
            value={props.query}
          />
          {props.query ? (
            <MotionPressable hoverLift={false} accessibilityLabel={tc("Clear search")} accessibilityRole="button" hitSlop={12} onPress={() => props.onQuery("")}>
              <XCircle color={g.ink3} size={20} />
            </MotionPressable>
          ) : null}
        </View>
        {props.toolbar ? <View style={styles.toolbar}>{props.toolbar}</View> : null}
        {props.categories?.length ? (
          <ScrollView contentContainerStyle={styles.chips} horizontal ref={chipRow} showsHorizontalScrollIndicator={false} style={styles.chipRow}>
            {props.categories.map((category) => {
              const on = category === props.category;
              return (
                <MotionPressable
                  hoverLift={false}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  // RN Web does not turn accessibilityState into aria-selected (as GuideSegmented).
                  aria-selected={on}
                  key={category}
                  onLayout={on ? (event: LayoutChangeEvent) => showPickedChip(event.nativeEvent.layout.x) : undefined}
                  onPress={() => {
                    chipTapped.current = true;
                    props.onCategory?.(category);
                  }}
                  style={styles.chip}
                  testID={`shops-category-${category}`}
                >
                  <GuideSelectedFill color={g.button} radius={999} selected={on} />
                  <GText bold={on} color={on ? g.white : g.ink} numberOfLines={1} size={14} style={on ? guideButtonWords() : undefined}>
                    {tc(category)}
                  </GText>
                </MotionPressable>
              );
            })}
          </ScrollView>
        ) : null}
        <View style={styles.filters}>
          {props.onSort ? (
            <FilterButton icon={ArrowsDownUp} label={tc(sortLabel ?? "")} onPress={() => setSheet("sort")} testID="shops-sort-button" />
          ) : null}
          <View style={styles.grow} />
          <GText color={g.ink3} size={12}>
            {props.count}
          </GText>
        </View>
        {props.children}
      </ScrollView>
      <GuideSheetPresence>{sheet === "sort" && props.onSort ? (
        <OptionSheet
          onClose={() => setSheet(null)}
          onPick={(value) => {
            props.onSort?.(value);
            setSheet(null);
          }}
          options={words.sortPills ?? []}
          picked={props.sort ?? ""}
          testID="shops-sort-sheet"
          title={tc(sortTitle)}
        />
      ) : null}</GuideSheetPresence>
    </View>
  );
}

/** Loading, a failed load with its retry, or nothing found, under the filters. */
export function GuideDirectoryNotice({
  emptyBody,
  emptyTitle,
  isEmpty,
  onRetry,
  status,
}: {
  emptyBody?: string;
  emptyTitle: string;
  isEmpty: boolean;
  onRetry?(): void;
  status: GuideDirectoryStatus;
}) {
  const g = useGuide();
  const tc = useCopy();
  if (status === "loading") {
    return (
      <GText color={g.ink3} size={12}>
        {tc("Loading…")}
      </GText>
    );
  }
  if (status === "error") {
    return (
      <CustomerRouteState
        action={onRetry ? { label: tc("Try again"), onPress: onRetry } : undefined}
        body={tc("Something went wrong. Please try again.")}
        embedded
        testID="guide-directory-error"
        variant="error"
      />
    );
  }
  return isEmpty ? <GuideDirectoryEmpty body={emptyBody} title={emptyTitle} /> : null;
}

/** Nothing found: the green disc, the page's words, and its second line when it has one. */
export function GuideDirectoryEmpty({ body, title }: { body?: string; title: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <View style={styles.empty}>
      <View style={styles.emptyDisc}>
        <Storefront color={g.green} size={28} />
      </View>
      <GText bold size={16} style={styles.centre}>
        {tc(title)}
      </GText>
      {body ? (
        <GText color={g.ink2} size={14} style={styles.centre}>
          {tc(body)}
        </GText>
      ) : null}
    </View>
  );
}

function FilterButton({ icon: Icon, label, onPress, testID }: { icon: IconComponent; label: string; onPress(): void; testID: string }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  return (
    <MotionPressable
      hoverLift={false}
      accessibilityRole="button"
      onPress={onPress}
      pressedTint={g.surface}
      style={[styles.filter]}
      testID={testID}
    >
      <Icon color={g.ink} size={16} />
      <GText numberOfLines={1} size={14}>
        {label}
      </GText>
      <ChevronDown color={g.ink3} size={16} />
    </MotionPressable>
  );
}

/**
 * One shop: logo (no outline; today's one tag and the heart), name, "Cashback up to"
 * in Ink 3 and the rate (owner's card picks, 2026-10-10).
 */
export function ShopsGuideTile({ side, store }: { side: number; store: ShopsGuideStore }) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  const days = typeof store.expireInDays === "number" && store.expireInDays > 0 ? store.expireInDays : null;
  // Today's card shows one tag: the coupon wins; otherwise the closing date.
  // Icon and words share one tone (owner, 2026-10-15): red coupon, ink date.
  const tag =
    store.showGrabCoupon && store.label
      ? { icon: Ticket, tone: g.red, words: tc(store.label) }
      : days !== null
        ? { icon: Hourglass, tone: g.ink, words: `${tc("Expire in")} ${days} ${tc("days")}` }
        : null;
  const TagIcon = tag?.icon;
  return (
    <View style={{ width: side }} testID={`shops-tile-${store.id}`}>
      <BrandDetailLink href={store.href} sourceSection={store.isXtra ? "xtra" : "explore"}>
        <MotionPressable
          hoverLift={false}
          pressScale={motion.scale.tilePress}
          accessibilityLabel={`${store.brand} ${store.cashback} cashback`}
          accessibilityRole="link"
          testID={`shops-tile-link-${store.id}`}
        >
          <View>
            <Image accessibilityIgnoresInvertColors source={{ uri: store.logoUri }} style={[styles.logo, { height: side, width: side }]} testID="shops-tile-logo" />
            {tag && TagIcon ? (
              <View style={[styles.tag, { maxWidth: side - 12 }]} testID="shops-tile-tag">
                <TagIcon color={tag.tone} size={12} />
                <GText bold color={tag.tone} numberOfLines={1} size={12} style={styles.shrink}>
                  {tag.words}
                </GText>
              </View>
            ) : null}
            {/* #586 — today's "Xtra" badge on boosted shops (flag-gated), top-left where the other tags sit (owner, 2026-10-11). */}
            {store.isXtra ? (
              <View style={styles.xtra} testID="shops-tile-xtra">
                <GText bold color={g.white} size={12} style={guideButtonWords()}>
                  Xtra
                </GText>
              </View>
            ) : null}
          </View>
          {/* The marketplace the shop sells on, above its name, as the product card names its shop (owner, 2026-10-11). */}
          {store.platform ? (
            <GText color={g.ink3} numberOfLines={1} size={12} style={styles.name} testID="shops-tile-platform">
              {store.platform}
            </GText>
          ) : null}
          <GText bold numberOfLines={1} size={12} style={store.platform ? null : styles.name}>
            {store.brand}
          </GText>
          <GText color={g.ink3} numberOfLines={1} size={12} testID="shops-tile-rate">
            {`${tc("Cashback up to")} `}
            <GText bold color={g.greenText} size={12}>
              {store.cashback}
            </GText>
          </GText>
        </MotionPressable>
      </BrandDetailLink>
      {/* A sibling of the link, never inside it (no button in a button), over the logo's corner. */}
      <View style={[styles.heartLayer, { height: side, width: side }]}>
        {/* รายการโปรด: an Xtra shop's heart saves the shop itself; a brand's saves the brand. */}
        {store.isXtra && typeof store.xtraShopId === "number" ? (
          <GuideSavedHeart kind="shop" refId={String(store.xtraShopId)} />
        ) : (
          <GuideHeart
            brand={{
              brand: store.brand,
              cashback: store.cashback,
              href: store.href,
              id: store.id,
              label: store.label ?? "",
              logoUri: store.logoUri,
              showGrabCoupon: store.showGrabCoupon ?? false,
              tint: store.tint,
            }}
          />
        )}
      </View>
    </View>
  );
}

function OptionSheet({
  onClose,
  onPick,
  options,
  picked,
  testID,
  title,
}: {
  onClose(): void;
  onPick(value: string): void;
  options: readonly { label: string; value: string }[];
  picked: string;
  testID: string;
  title: string;
}) {
  const styles = useGuideStyles(createStyles);
  const g = useGuide();
  const tc = useCopy();
  return (
    <GuideSheet gap={8} onClose={onClose} testID={testID} title={title} visible>
      <View>
        {options.map((option) => {
          const on = option.value === picked;
          return (
            <MotionPressable
              hoverLift={false}
              pressScale={motion.scale.subtlePress}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              aria-selected={on}
              key={option.value}
              onPress={() => {
                // The sort sheet of every directory guide (shops, brands,
                // products, category). Only a real change ticks: the sort
                // already on changes nothing (the sheet still closes).
                if (!on) playHaptic("segmentChange");
                onPick(option.value);
              }}
              pressedTint={g.surface}
              style={[styles.option]}
              testID={`shops-option-${option.value}`}
            >
              <GText bold={on} size={16}>
                {tc(option.label)}
              </GText>
              {on ? <Check color={g.greenText} size={20} /> : null}
            </MotionPressable>
          );
        })}
      </View>
    </GuideSheet>
  );
}

const createStyles = (g: GuidePalette) =>
  StyleSheet.create({
    centre: { textAlign: "center" },
    chip: {
      alignItems: "center",
      backgroundColor: g.surface,
      borderRadius: 999,
      height: 36,
      justifyContent: "center",
      paddingHorizontal: 16,
    },
    chipRow: { marginRight: -GUIDE_EDGE, marginTop: 12 },
    chips: { gap: 8, paddingRight: GUIDE_EDGE },
    empty: { alignItems: "center", gap: 8, marginTop: 32 },
    emptyDisc: {
      alignItems: "center",
      backgroundColor: g.tint,
      borderRadius: 999,
      height: 56,
      justifyContent: "center",
      marginBottom: 8,
      width: 56,
    },
    filter: {
      alignItems: "center",
      borderColor: g.line,
      borderRadius: 999,
      borderWidth: 1,
      flexDirection: "row",
      gap: 6,
      height: 36,
      paddingHorizontal: 12,
    },
    filters: { alignItems: "center", flexDirection: "row", gap: 8, marginBottom: 16, marginTop: 12 },
    grid: { columnGap: GAP, flexDirection: "row", flexWrap: "wrap", rowGap: 16 },
    grow: { flex: 1 },
    heartLayer: { left: 0, pointerEvents: "box-none", position: "absolute", top: 0 },
    logo: { backgroundColor: g.surface, borderRadius: 16 },
    name: { marginTop: 8 },
    option: {
      alignItems: "center",
      borderBottomColor: g.line,
      borderBottomWidth: 1,
      flexDirection: "row",
      justifyContent: "space-between",
      minHeight: 52,
    },
    page: { paddingHorizontal: GUIDE_EDGE },
    root: { backgroundColor: g.page, flex: 1 },
    search: {
      alignItems: "center",
      backgroundColor: g.surface,
      borderRadius: 999,
      flexDirection: "row",
      gap: 8,
      height: 44,
      marginTop: 16,
      paddingHorizontal: 16,
    },
    searchInput: { color: g.ink, flex: 1, fontSize: 14, minWidth: 0, paddingVertical: 0 },
    shrink: { flexShrink: 1 },
    spacer: { width: 44 },
    tag: {
      alignItems: "center",
      backgroundColor: g.veil,
      borderRadius: 999,
      flexDirection: "row",
      gap: 2,
      height: 20,
      left: 6,
      paddingHorizontal: 6,
      position: "absolute",
      top: 6,
    },
    toolbar: { marginTop: 12 },
    topBar: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
    xtra: {
      backgroundColor: g.button,
      borderRadius: 999,
      paddingHorizontal: 8,
      paddingVertical: 2,
      left: 6,
      position: "absolute",
      top: 6,
    },
  });
