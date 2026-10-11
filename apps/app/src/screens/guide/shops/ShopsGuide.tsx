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

/** The page's own words and sorts (today's webShopDirectory or webBrandDirectory). */
export type ShopsGuideWords = {
  title: string;
  searchLabel: string;
  searchPlaceholder: string;
  sortLabel: string;
  sortPills: readonly { label: string; value: string }[];
  emptyTitle: string;
  emptyBody: string;
};

/** What a tile shows: an All shops row, or a category page's shop. */
export type ShopsGuideStore = Pick<ShopDirectoryStore, "brand" | "cashback" | "href" | "id" | "logoUri" | "tint"> &
  Partial<Pick<ShopDirectoryStore, "expireInDays" | "isXtra" | "label" | "showGrabCoupon">>;

export type ShopsGuideProps = {
  words: ShopsGuideWords;
  /** This page's shops (already searched, filtered, sorted and paged by the screen). */
  stores: readonly ShopsGuideStore[];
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
  page: number;
  totalPages: number;
  onPage(page: number): void;
  /** Pull to refresh, where the page has it today (a category page has none). */
  refreshing?: boolean;
  onRefresh?(): void;
  onBack(): void;
  /** The admin's page banner, when one is set (not drawn; kept above the search). */
  banner?: ReactNode;
};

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
export function ShopsGuide(props: ShopsGuideProps) {
  const tc = useCopy();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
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
  const side = Math.floor((width - GUIDE_EDGE * 2 - GAP * (COLUMNS - 1)) / COLUMNS);
  const { onShopType, words } = props;
  const typeLabel = webShopDirectory.shopTypePills.find((pill) => pill.value === props.shopType)?.label;
  // As drawn: the sort title without today's trailing colon ("Sort by:" on Explore Brands).
  const sortTitle = words.sortLabel.replace(/:$/, "");
  // "All" would repeat the "All" category, so the button reads the sort title until one is picked.
  const sortLabel = props.sort === "all" ? sortTitle : words.sortPills.find((pill) => pill.value === props.sort)?.label;

  return (
    <View style={styles.root} testID="shops-guide-screen">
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
        {props.stores.length > 0 ? (
          <View style={styles.grid}>
            {props.stores.map((store) => (
              <ShopsGuideTile key={store.id} side={side} store={store} />
            ))}
          </View>
        ) : (
          <View style={styles.empty}>
            <View style={styles.emptyDisc}>
              <Storefront color={GUIDE.greenText} size={28} />
            </View>
            <GText bold size={16} style={styles.centre}>
              {tc(words.emptyTitle)}
            </GText>
            <GText color={GUIDE.ink2} size={14} style={styles.centre}>
              {tc(words.emptyBody)}
            </GText>
          </View>
        )}
        {props.totalPages > 1 ? (
          <ShopDirectoryPagination activePage={props.page} onChangePage={props.onPage} totalPages={props.totalPages} />
        ) : null}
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
