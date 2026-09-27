import { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  registerAnalyticsAdapter,
  resetAnalyticsSessionId,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import {
  _resetConsentCacheForTesting,
  writeGranularConsent,
} from "@mobile/pdpa/cookieConsentStorage";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import {
  ShopRowV2,
  ShopShelfCard,
  shopRowV2Height,
  shopRowV2HeightFor,
} from "@mobile/components/v2/shops/BrandCardV2";
import { BackToTopPill } from "@mobile/components/v2/shops/BackToTopPill";
import {
  CategoryCircle,
  CategoryCircleGrid,
} from "@mobile/components/v2/shops/CategoryCircle";
import {
  FilterChip,
  FilterChipRail,
  RemovableFilterChip,
  SortChip,
} from "@mobile/components/v2/shops/FilterChip";
import {
  SearchPillV2,
  ShopsV2PinnedHeader,
  V2HeaderCircleButton,
} from "@mobile/components/v2/shops/SearchPillV2";
import {
  ShopListEmpty,
  ShopListLoadingState,
} from "@mobile/components/v2/shops/ShopListStates";
import { SortSheet } from "@mobile/components/v2/shops/SortSheet";
import { useSkeletonGate } from "@mobile/components/v2/shops/useSkeletonGate";
import {
  SHOP_SORT_OPTIONS,
  type ShopListStore,
  type ShopSortValue,
} from "@mobile/components/v2/shops/shopListV2Model";
import { ChevronLeft } from "@mobile/theme/icons";

const haptic = vi.hoisted(() => vi.fn());
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic: haptic }));

const capture = vi.fn();

function journeyStore(overrides: Partial<ShopListStore> = {}): ShopListStore {
  return {
    id: "offer-journey",
    brand: "Journey Shop",
    cashback: "5%",
    category: "Fashion",
    href: "/shop/offer-journey",
    logoUri: "https://cdn.test/journey.png",
    tint: "#1D4ED8",
    ...overrides,
  };
}

beforeEach(async () => {
  resetSessionEntrances();
  haptic.mockReset();
  capture.mockReset();
  _resetConsentCacheForTesting();
  resetAnalyticsSessionId();
  unregisterAnalyticsAdapter("PH");
  await writeGranularConsent({ product_analytics: true });
  registerAnalyticsAdapter({ name: "PH", track: (event, props) => capture(event, props) });
});

afterEach(() => {
  unregisterAnalyticsAdapter("PH");
});

describe("ShopRowV2", () => {
  it("labels the link '{brand} – Up to {rate} cashback' (the e2e journey match)", () => {
    render(<ShopRowV2 sourceSection="explore" store={journeyStore()} />);

    const link = screen.getByRole("link", { name: /^Journey Shop .* cashback$/ });
    expect(link.getAttribute("aria-label")).toBe("Journey Shop – Up to 5% cashback");
    expect(within(link).getByTestId("shop-row-v2-rate").textContent).toBe(
      "Cashback up to 5%",
    );
    expect(within(link).getByText("Fashion")).toBeTruthy();
  });

  it("draws no rate line and no rate claim when the rate is not real", () => {
    render(<ShopRowV2 sourceSection="explore" store={journeyStore({ cashback: "0%" })} />);

    const link = screen.getByRole("link", { name: "Journey Shop" });
    expect(within(link).queryByTestId("shop-row-v2-rate")).toBeNull();
    expect(link.textContent).not.toContain("0%");
  });

  it("caps chips at two, draws Xtra as the tile band, and names every fact", () => {
    render(
      <ShopRowV2
        couponCount={3}
        sourceSection="xtra"
        store={journeyStore({ expireInDays: 2, isXtra: true, showGrabCoupon: true })}
      />,
    );

    const link = screen.getByRole("link", { name: /^Journey Shop/ });
    expect(link.getAttribute("aria-label")).toBe(
      "Journey Shop – 3 coupons, Expire in 2 days, Xtra, Up to 5% cashback",
    );
    expect(within(link).getByTestId("shop-row-v2-tag-coupons").textContent).toContain(
      "3 coupons",
    );
    expect(within(link).getByTestId("shop-row-v2-tag-expiry").textContent).toContain(
      "Expire in 2 days",
    );
    expect(within(link).queryByTestId("shop-row-v2-tag-grabCoupon")).toBeNull();
    expect(within(link).queryByTestId("shop-row-v2-tag-xtra")).toBeNull();
    expect(within(link).getByTestId("shop-row-v2-xtra-band").textContent).toBe("Xtra");
  });

  it("keeps the heart a sibling of the link, with the existing save labels", async () => {
    render(<ShopRowV2 showFavoriteHeart sourceSection="favorites" store={journeyStore()} />);

    const link = screen.getByRole("link", { name: /^Journey Shop/ });
    const heart = screen.getByRole("button", { name: "Save brand: Journey Shop" });
    expect(link.contains(heart)).toBe(false);
    expect(heart.contains(link)).toBe(false);

    expect(heart.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(heart);
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Remove from saved brands: Journey Shop" }),
      ).toBeTruthy(),
    );
  });

  it("draws no heart unless the screen asks for it (guests get none)", () => {
    render(<ShopRowV2 sourceSection="explore" store={journeyStore()} />);
    expect(screen.queryByRole("button", { name: /Save brand/ })).toBeNull();
  });

  it("emits brand_detail_opened once, with the section and no destination URL", () => {
    render(<ShopRowV2 sourceSection="explore" store={journeyStore()} />);

    fireEvent.click(screen.getByRole("link", { name: /^Journey Shop/ }));

    const opened = capture.mock.calls.filter(([event]) => event === "brand_detail_opened");
    expect(opened).toHaveLength(1);
    expect(opened[0]?.[1]).toMatchObject({ source_section: "explore" });
    expect(JSON.stringify(opened[0]?.[1])).not.toMatch(/https?:|\/shop\//);
  });

  it("compact rows skip category, divider and chips", () => {
    render(
      <ShopRowV2
        couponCount={2}
        sourceSection="search"
        store={journeyStore({ expireInDays: 3 })}
        variant="compact"
      />,
    );
    const link = screen.getByRole("link", { name: /^Journey Shop/ });
    expect(within(link).queryByText("Fashion")).toBeNull();
    expect(within(link).queryByTestId("shop-row-v2-tag-coupons")).toBeNull();
    expect(link.getAttribute("aria-label")).toBe("Journey Shop – Up to 5% cashback");
  });

  it("works its height out from the data for getItemLayout", () => {
    expect(shopRowV2Height({ hasCategory: true, hasRate: true, hasTags: false })).toBe(117);
    expect(shopRowV2Height({ hasCategory: true, hasRate: true, hasTags: true })).toBe(149);
    expect(
      shopRowV2Height({ hasCategory: false, hasRate: true, hasTags: false, variant: "compact" }),
    ).toBe(72);
    expect(shopRowV2HeightFor(journeyStore(), 2)).toBe(149);
    expect(shopRowV2HeightFor(journeyStore({ isXtra: true }), 0)).toBe(117);
  });
});

describe("ShopShelfCard", () => {
  it("labels '{brand}, Up to {rate}' so it never doubles the row match", () => {
    render(<ShopShelfCard couponCount={2} sourceSection="explore" store={journeyStore()} />);

    const link = screen.getByRole("link", { name: /^Journey Shop/ });
    expect(link.getAttribute("aria-label")).toBe("Journey Shop, 2 coupons, Up to 5%");
    expect(link.getAttribute("aria-label")).not.toMatch(/cashback$/);
    expect(screen.queryByRole("link", { name: /^Journey Shop .* cashback$/ })).toBeNull();
  });
});

describe("FilterChip", () => {
  it("exposes the selected state and fires the segmentChange haptic", () => {
    const onPress = vi.fn();
    render(
      <FilterChipRail>
        <SortChip label="Recommended" onPress={vi.fn()} />
        <FilterChip label="Coupons available" onPress={onPress} selected />
        <FilterChip label="Expiring soon" onPress={vi.fn()} />
      </FilterChipRail>,
    );

    const selected = screen.getByRole("button", { name: "Coupons available" });
    expect(selected.getAttribute("aria-pressed")).toBe("true");
    expect(
      screen.getByRole("button", { name: "Expiring soon" }).getAttribute("aria-pressed"),
    ).toBe("false");
    expect(screen.getByRole("button", { name: "Sort by: Recommended" })).toBeTruthy();

    fireEvent.click(selected);
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(haptic).toHaveBeenCalledWith("segmentChange");
  });

  it("gives every chip a 44dp press box inside the rail's scroll content", () => {
    render(
      <FilterChipRail>
        <FilterChip label="Coupons available" onPress={vi.fn()} />
      </FilterChipRail>,
    );
    // 2 + 40dp pill + 2: the target itself meets the floor (web ignores hitSlop).
    const chip = screen.getByRole("button", { name: "Coupons available" });
    expect(getComputedStyle(chip).paddingTop).toBe("2px");
    expect(getComputedStyle(chip).paddingBottom).toBe("2px");
    // The rail box holds no vertical padding: it lives inside the ScrollView,
    // whose bounds would otherwise clip the chips' touch area.
    const rail = screen.getByTestId("shops-v2-filter-rail");
    expect(getComputedStyle(rail).paddingTop).toBe("0px");
  });

  it("the removable category chip says how to remove it", () => {
    const onRemove = vi.fn();
    render(<RemovableFilterChip label="Category: Fashion" onRemove={onRemove} />);
    fireEvent.click(screen.getByRole("button", { name: "Category: Fashion, Remove filter" }));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });
});

describe("SortSheet", () => {
  function Harness({ onSelect }: { onSelect: (value: ShopSortValue) => void }) {
    const [visible, setVisible] = useState(true);
    const [value, setValue] = useState<ShopSortValue>("all");
    return (
      <SortSheet
        onClose={() => setVisible(false)}
        onSelect={(next) => {
          setValue(next);
          onSelect(next);
        }}
        options={SHOP_SORT_OPTIONS.map((option) => ({
          value: option.value,
          label: option.label,
        }))}
        value={value}
        visible={visible}
      />
    );
  }

  it("shows the current choice, applies a new one immediately and closes", async () => {
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);

    expect(screen.getByText("Sort by")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Recommended" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(
      screen.getByRole("radio", { name: "Highest cashback" }).getAttribute("aria-checked"),
    ).toBe("false");

    // The unchecked ring is muted (#7F7F7F, 3.9:1 on the card), never the 1.27:1 border.
    expect(
      getComputedStyle(screen.getByTestId("shops-v2-sort-sheet-radio-cashback_desc")).borderTopColor,
    ).toMatch(/^rgba?\(127, 127, 127(, 1(\.0+)?)?\)$/);

    fireEvent.click(screen.getByRole("radio", { name: "Highest cashback" }));
    expect(onSelect).toHaveBeenCalledWith("cashback_desc");
    await waitFor(() => expect(screen.queryByText("Sort by")).toBeNull());
  });
});

describe("CategoryCircle", () => {
  it("is a link named by the category, with no upload drawn", () => {
    render(
      <CategoryCircle
        href="/category/Fashion"
        iconKey="fashion"
        id="Fashion"
        label="Fashion"
      />,
    );
    const link = screen.getByRole("link", { name: "Fashion" });
    expect(link.getAttribute("href")).toBe("/category/Fashion");
    expect(within(link).queryByRole("img")).toBeNull();
  });

  it("without an href it is a button, and the switcher marks the current one", () => {
    const onPress = vi.fn();
    render(
      <CategoryCircleGrid
        columns={3}
        items={[
          { id: "Fashion", label: "Fashion", iconKey: "fashion", onPress, selected: true },
          { id: "Beauty", label: "Beauty", iconKey: "beauty", onPress },
        ]}
      />,
    );
    const current = screen.getByRole("button", { name: "Fashion" });
    expect(current.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Beauty" }).getAttribute("aria-pressed")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Beauty" }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

describe("SearchPillV2", () => {
  function PillHarness() {
    const [value, setValue] = useState("");
    return (
      <ShopsV2PinnedHeader
        leading={
          <V2HeaderCircleButton
            accessibilityLabel="Back"
            icon={ChevronLeft}
            onPress={vi.fn()}
          />
        }
      >
        <SearchPillV2
          accessibilityLabel="Search brands"
          onChangeText={setValue}
          onClear={() => setValue("")}
          placeholder="Search brands"
          testID="shops-search"
          value={value}
        />
      </ShopsV2PinnedHeader>
    );
  }

  it("shows ✕ only with a value, and clearing empties the field", () => {
    render(<PillHarness />);

    const field = screen.getByRole("textbox", { name: "Search brands" }) as HTMLInputElement;
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();

    fireEvent.change(field, { target: { value: "nike" } });
    expect(field.value).toBe("nike");

    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(field.value).toBe("");
    expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
  });

  it("header circles: a link when they open a page, and a fading fill always under the glyph", () => {
    const onPress = vi.fn();
    render(
      <>
        <V2HeaderCircleButton
          accessibilityLabel="Favorite Brands"
          accessibilityRole="link"
          icon={ChevronLeft}
          onPress={onPress}
          testID="saved"
        />
        <V2HeaderCircleButton
          accessibilityLabel="Back"
          fillStyle={{ opacity: 0.4 }}
          icon={ChevronLeft}
          onPress={vi.fn()}
          testID="fading"
        />
      </>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Favorite Brands" }));
    expect(onPress).toHaveBeenCalledTimes(1);
    // A fixed circle has no separate fill layer.
    expect(screen.queryByTestId("saved-fill")).toBeNull();

    const fill = screen.getByTestId("fading-fill");
    const glyph = screen.getByTestId("fading-glyph");
    expect(getComputedStyle(fill).opacity).toBe("0.4");
    expect(getComputedStyle(fill).position).toBe("absolute");
    expect(fill.compareDocumentPosition(glyph) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(getComputedStyle(glyph).zIndex).toBe("1");
  });
});

describe("states and back-to-top", () => {
  it("one labelled progressbar for the whole skeleton", () => {
    render(<ShopListLoadingState />);
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    expect(screen.getByRole("progressbar", { name: "Loading shops" })).toBeTruthy();
  });

  it("empty state offers real recovery actions", () => {
    const onClear = vi.fn();
    render(
      <ShopListEmpty
        actions={[{ label: "Clear filters", onPress: onClear, variant: "primary" }]}
        body="Try another filter."
        title="No shops match"
      />,
    );
    expect(screen.getByRole("heading", { name: "No shops match" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("back-to-top scrolls up (animated unless Reduce Motion) only when shown", () => {
    const onScrollToTop = vi.fn();
    const { rerender } = render(<BackToTopPill onScrollToTop={onScrollToTop} visible={false} />);
    rerender(<BackToTopPill onScrollToTop={onScrollToTop} visible />);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Back to top" }));
    });
    expect(onScrollToTop).toHaveBeenCalledWith({ animated: true });
  });
});

describe("useSkeletonGate", () => {
  function Gate({ loading }: { loading: boolean }) {
    const shown = useSkeletonGate(loading);
    return <>{shown ? "skeleton" : "idle"}</>;
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("never flashes for a fast load, and a shown skeleton stays its minimum", () => {
    vi.useFakeTimers();
    const { container, rerender } = render(<Gate loading />);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    rerender(<Gate loading={false} />);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(container.textContent).toBe("idle");

    rerender(<Gate loading />);
    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(container.textContent).toBe("skeleton");
    rerender(<Gate loading={false} />);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(container.textContent).toBe("skeleton");
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(container.textContent).toBe("idle");
  });
});
