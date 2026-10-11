import { useRef, useState, type ReactNode } from "react";
import {
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BrandDetailLink } from "@mobile/components/BrandDetailLink";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { GuideRoundButton } from "@mobile/design/guide/GuideControls";
import { GuideSheet } from "@mobile/design/guide/GuideSheet";
import { GuideHeart } from "@mobile/design/guide/GuideShops";
import { GText } from "@mobile/design/guide/GuideText";
import { GUIDE, GUIDE_EDGE } from "@mobile/design/guide/guideTokens";
import { webShopDirectory, type WebShopType } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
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

/** The frame's words and sorts (today's webShopDirectory, webBrandDirectory or webProductDiscovery). */
export type GuideDirectoryWords = {
  title: string;
  searchLabel: string;
  searchPlaceholder: string;
  sortLabel: string;
  sortPills: readonly { label: string; value: string }[];
};

/** The page's own words and sorts (today's webShopDirectory or webBrandDirectory). */
export type ShopsGuideWords = GuideDirectoryWords & {
  emptyTitle: string;
  emptyBody: string;
};

/** What a tile shows: an All shops row, or a category page's shop. */
export type ShopsGuideStore = Pick<ShopDirectoryStore, "brand" | "cashback" | "href" | "id" | "logoUri" | "tint"> &
  Partial<Pick<ShopDirectoryStore, "expireInDays" | "isXtra" | "label" | "showGrabCoupon">>;

/** The page around the tiles: back, title, search, categories, filters and their sheets. */
export type GuideDirectoryFrameProps = {
  testID: string;
  words: GuideDirectoryWords;
  /** "26 shops", already translated. */
  count: string;
  query: string;
  onQuery(value: string): void;
  categories: readonly string[];
  category: string;
  onCategory(value: string): void;
  /** All shops only; without it there is no shop-type button. */
  shopType?: WebShopType;
  onShopType?(value: WebShopType): void;
  sort: string;
  onSort(value: string): void;
  /** Pull to refresh, where the page has it today (a category page has none). */
  refreshing?: boolean;
  onRefresh?(): void;
  onBack(): void;
  /** The admin's page banner, when one is set (not drawn; kept above the search). */
  banner?: ReactNode;
  /** The tiles, cards or states under the filters. */
  children: ReactNode;
};

export type ShopsGuideProps = Omit<GuideDirectoryFrameProps, "children" | "testID" | "words"> & {
  words: ShopsGuideWords;
  /** This page's shops (already searched, filtered, sorted and paged by the screen). */
  stores: readonly ShopsGuideStore[];
  page: number;
  totalPages: number;
  onPage(page: number): void;
};

export type GuideDirectoryStatus = "error" | "loading" | "ready";

type Sheet = "type" | "sort" | null;

const COLUMNS = 3;
const GAP = 12;

/**
 * All shops, design C (owner picked 2026-10-10; canvas "ร้านค้าทั้งหมด" C1 +
 * the sort sheet and nothing-found): three small logo tiles a row under
 * today's search, categories, shop type, sort and count. Explore Brands uses
 * the same page with its own words and no shop type (owner, 2026-10-10).
 * Presentation only: the search, filters, sort and pages stay in the screens.
 */
export function ShopsGuide({ onPage, page, stores, totalPages, ...frame }: ShopsGuideProps) {
  const { width } = useWindowDimensions();
  const side = Math.floor((width - GUIDE_EDGE * 2 - GAP * (COLUMNS - 1)) / COLUMNS);
  return (
    <GuideDirectoryFrame {...frame} testID="shops-guide-screen">
      {stores.length > 0 ? (
        <View style={styles.grid}>
          {stores.map((store) => (
            <ShopsGuideTile key={store.id} side={side} store={store} />
          ))}
        </View>
      ) : (
        <GuideDirectoryEmpty body={frame.words.emptyBody} title={frame.words.emptyTitle} />
      )}
      {totalPages > 1 ? <ShopDirectoryPagination activePage={page} onChangePage={onPage} totalPages={totalPages} /> : null}
    </GuideDirectoryFrame>
  );
}

/** The All shops page without its tiles (Discover fills it with product cards). */
export function GuideDirectoryFrame(props: GuideDirectoryFrameProps) {
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const [sheet, setSheet] = useState<Sheet>(null);
  // #1416 — a chip far along the row (Travel) opens in view, or the row reads as
  // if "All" were picked. Offsets exist only after layout, so the picked chip's
  // onLayout scrolls it in (again on any re-layout) until the member taps a chip,
  // so a tap never jumps the row.
  const chipRow = useRef<ScrollView>(null);
  const chipTapped = useRef(false);
  const showPickedChip = (x: number) => {
    if (chipTapped.current) return;
    chipRow.current?.scrollTo({ animated: false, x });
  };
  const { onShopType, words } = props;
  const typeLabel = webShopDirectory.shopTypePills.find((pill) => pill.value === props.shopType)?.label;
  // As drawn: the sort title without today's trailing colon ("Sort by:" on Explore Brands).
  const sortTitle = words.sortLabel.replace(/:$/, "");
  // "All" would repeat the "All" category, so the button reads the sort title until one is picked.
  const sortLabel = props.sort === "all" ? sortTitle : words.sortPills.find((pill) => pill.value === props.sort)?.label;

  return (
    <View style={styles.root} testID={props.testID}>
      <ScrollView
        contentContainerStyle={[styles.page, { paddingBottom: insets.bottom + 40, paddingTop: insets.top + 16 }]}
        refreshControl={
          props.onRefresh ? (
            <RefreshControl onRefresh={props.onRefresh} refreshing={props.refreshing ?? false} tintColor={GUIDE.greenText} />
          ) : undefined
        }
        showsVerticalScrollIndicator={false}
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
          <Search color={GUIDE.ink3} size={18} />
          <TextInput
            accessibilityLabel={tc(words.searchLabel)}
            autoCapitalize="none"
            autoCorrect={false}
            inputMode="search"
            onChangeText={props.onQuery}
            placeholder={tc(words.searchPlaceholder)}
            placeholderTextColor={GUIDE.ink3}
            returnKeyType="search"
            // The browser's focus ring stays off (as GuideSearch).
            style={[styles.searchInput, { outlineStyle: "none" } as never]}
            value={props.query}
          />
          {props.query ? (
            <Pressable accessibilityLabel={tc("Clear search")} accessibilityRole="button" hitSlop={12} onPress={() => props.onQuery("")}>
              <XCircle color={GUIDE.ink3} size={20} />
            </Pressable>
          ) : null}
        </View>
        <ScrollView contentContainerStyle={styles.chips} horizontal ref={chipRow} showsHorizontalScrollIndicator={false} style={styles.chipRow}>
          {props.categories.map((category) => {
            const on = category === props.category;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                // RN Web does not turn accessibilityState into aria-selected (as GuideSegmented).
                aria-selected={on}
                key={category}
                onLayout={on ? (event: LayoutChangeEvent) => showPickedChip(event.nativeEvent.layout.x) : undefined}
                onPress={() => {
                  chipTapped.current = true;
                  props.onCategory(category);
                }}
                style={[styles.chip, on ? styles.chipOn : null]}
                testID={`shops-category-${category}`}
              >
                <GText bold={on} color={on ? GUIDE.white : GUIDE.ink} numberOfLines={1} size={14}>
                  {tc(category)}
                </GText>
              </Pressable>
            );
          })}
        </ScrollView>
        <View style={styles.filters}>
          {onShopType ? (
            <FilterButton icon={Storefront} label={tc(typeLabel ?? "")} onPress={() => setSheet("type")} testID="shops-type-button" />
          ) : null}
          <FilterButton icon={ArrowsDownUp} label={tc(sortLabel ?? "")} onPress={() => setSheet("sort")} testID="shops-sort-button" />
          <View style={styles.grow} />
          <GText color={GUIDE.ink3} size={12}>
            {props.count}
          </GText>
        </View>
        {props.children}
      </ScrollView>
      {sheet === "sort" ? (
        <OptionSheet
          onClose={() => setSheet(null)}
          onPick={(value) => {
            props.onSort(value);
            setSheet(null);
          }}
          options={words.sortPills}
          picked={props.sort}
          testID="shops-sort-sheet"
          title={tc(sortTitle)}
        />
      ) : null}
      {sheet === "type" && onShopType ? (
        <OptionSheet
          onClose={() => setSheet(null)}
          onPick={(value) => {
            onShopType(value as WebShopType);
            setSheet(null);
          }}
          options={webShopDirectory.shopTypePills}
          picked={props.shopType ?? "all"}
          testID="shops-type-sheet"
          title={tc("Shop type")}
        />
      ) : null}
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
  const tc = useCopy();
  if (status === "loading") {
    return (
      <GText color={GUIDE.ink3} size={12}>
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
  const tc = useCopy();
  return (
    <View style={styles.empty}>
      <View style={styles.emptyDisc}>
        <Storefront color={GUIDE.greenText} size={28} />
      </View>
      <GText bold size={16} style={styles.centre}>
        {tc(title)}
      </GText>
      {body ? (
        <GText color={GUIDE.ink2} size={14} style={styles.centre}>
          {tc(body)}
        </GText>
      ) : null}
    </View>
  );
}

function FilterButton({ icon: Icon, label, onPress, testID }: { icon: IconComponent; label: string; onPress(): void; testID: string }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.filter, pressed ? styles.pressed : null]}
      testID={testID}
    >
      <Icon color={GUIDE.ink2} size={16} />
      <GText numberOfLines={1} size={14}>
        {label}
      </GText>
      <ChevronDown color={GUIDE.ink3} size={16} />
    </Pressable>
  );
}

/**
 * One shop: logo (no outline; today's one tag and the heart), name, "Cashback up to"
 * in Ink 3 and the rate (owner's card picks, 2026-10-10).
 */
export function ShopsGuideTile({ side, store }: { side: number; store: ShopsGuideStore }) {
  const tc = useCopy();
  const days = typeof store.expireInDays === "number" && store.expireInDays > 0 ? store.expireInDays : null;
  // Today's card shows one tag: the coupon wins; otherwise the closing date.
  const tag =
    store.showGrabCoupon && store.label
      ? { icon: Ticket, tone: GUIDE.red, words: tc(store.label) }
      : days !== null
        ? { icon: Hourglass, tone: GUIDE.ink2, words: `${tc("Expire in")} ${days} ${tc("days")}` }
        : null;
  const TagIcon = tag?.icon;
  return (
    <View style={{ width: side }} testID={`shops-tile-${store.id}`}>
      <BrandDetailLink href={store.href} sourceSection={store.isXtra ? "xtra" : "explore"}>
        <Pressable
          accessibilityLabel={`${store.brand} ${store.cashback} cashback`}
          accessibilityRole="link"
          testID={`shops-tile-link-${store.id}`}
        >
          <View>
            <Image accessibilityIgnoresInvertColors source={{ uri: store.logoUri }} style={[styles.logo, { height: side, width: side }]} testID="shops-tile-logo" />
            {tag && TagIcon ? (
              <View style={[styles.tag, { maxWidth: side - 12 }]} testID="shops-tile-tag">
                <TagIcon color={tag.tone} size={12} />
                <GText bold numberOfLines={1} size={12} style={styles.shrink}>
                  {tag.words}
                </GText>
              </View>
            ) : null}
            {/* #586 — today's "Xtra" badge on boosted shops (flag-gated). */}
            {store.isXtra ? (
              <View style={styles.xtra}>
                <GText bold color={GUIDE.white} size={12}>
                  Xtra
                </GText>
              </View>
            ) : null}
          </View>
          <GText bold numberOfLines={1} size={12} style={styles.name}>
            {store.brand}
          </GText>
          <GText color={GUIDE.ink3} numberOfLines={1} size={12} testID="shops-tile-rate">
            {`${tc("Cashback up to")} `}
            <GText bold color={GUIDE.greenText} size={12}>
              {store.cashback}
            </GText>
          </GText>
        </Pressable>
      </BrandDetailLink>
      {/* A sibling of the link, never inside it (no button in a button), over the logo's corner. */}
      <View style={[styles.heartLayer, { height: side, width: side }]}>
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
  const tc = useCopy();
  return (
    <GuideSheet gap={8} onClose={onClose} testID={testID} title={title} visible>
      <View>
        {options.map((option) => {
          const on = option.value === picked;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              aria-selected={on}
              key={option.value}
              onPress={() => onPick(option.value)}
              style={({ pressed }) => [styles.option, pressed ? styles.pressed : null]}
              testID={`shops-option-${option.value}`}
            >
              <GText bold={on} size={16}>
                {tc(option.label)}
              </GText>
              {on ? <Check color={GUIDE.greenText} size={20} /> : null}
            </Pressable>
          );
        })}
      </View>
    </GuideSheet>
  );
}

const styles = StyleSheet.create({
  centre: { textAlign: "center" },
  chip: {
    alignItems: "center",
    backgroundColor: GUIDE.surface,
    borderRadius: 999,
    height: 36,
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  chipOn: { backgroundColor: GUIDE.greenText },
  chipRow: { marginRight: -GUIDE_EDGE, marginTop: 12 },
  chips: { gap: 8, paddingRight: GUIDE_EDGE },
  empty: { alignItems: "center", gap: 8, marginTop: 32 },
  emptyDisc: {
    alignItems: "center",
    backgroundColor: GUIDE.tint,
    borderRadius: 999,
    height: 56,
    justifyContent: "center",
    marginBottom: 8,
    width: 56,
  },
  filter: {
    alignItems: "center",
    borderColor: GUIDE.line,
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
  logo: { backgroundColor: GUIDE.surface, borderRadius: 16 },
  name: { marginTop: 8 },
  option: {
    alignItems: "center",
    borderBottomColor: GUIDE.line,
    borderBottomWidth: 1,
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 52,
  },
  page: { paddingHorizontal: GUIDE_EDGE },
  pressed: { backgroundColor: GUIDE.surface },
  root: { backgroundColor: GUIDE.white, flex: 1 },
  search: {
    alignItems: "center",
    backgroundColor: GUIDE.surface,
    borderRadius: 999,
    flexDirection: "row",
    gap: 8,
    height: 44,
    marginTop: 16,
    paddingHorizontal: 16,
  },
  searchInput: { color: GUIDE.ink, flex: 1, fontSize: 14, minWidth: 0, paddingVertical: 0 },
  shrink: { flexShrink: 1 },
  spacer: { width: 44 },
  tag: {
    alignItems: "center",
    backgroundColor: "rgba(255, 255, 255, 0.92)",
    borderRadius: 999,
    flexDirection: "row",
    gap: 2,
    height: 20,
    left: 6,
    paddingHorizontal: 6,
    position: "absolute",
    top: 6,
  },
  topBar: { alignItems: "center", flexDirection: "row", justifyContent: "space-between" },
  xtra: {
    backgroundColor: GUIDE.greenText,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
    position: "absolute",
    right: 6,
    top: 6,
  },
});
