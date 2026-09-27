import { CATEGORY_ICON_KEYS } from "@gogocash/contracts";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CategoryDirectoryCard as CategoryDirectoryCardModel } from "@mobile/account/directoryCatalogResource";
import { CategoryArt } from "@mobile/components/v2/categoryArt/CategoryArt";
import { CATEGORY_ART_KEYS_BY_LABEL } from "@mobile/components/v2/categoryArt/categoryArtKey";
import { getCategoryCardArtLayout } from "@mobile/components/v2/categoryArt/categoryArtLayout";
import { CategoryDirectoryCard } from "@mobile/screens/discovery/CategoryDirectoryCard";
import { categoryIcons, categoryIconsByKey } from "@mobile/theme/categoryIcons";
import { ThemePreferenceOverride } from "@mobile/theme/ThemeProvider";

/*
 * Category directory cards draw each category's own illustration on its tinted
 * plate (the fix for every card showing the same pasta photo), or the
 * admin-uploaded image when the category has one. The art is decorative; the
 * card keeps its name, CTA, testID and analytics.
 */

const { imageRenders, trackCategorySelect } = vi.hoisted(() => ({
  imageRenders: [] as Record<string, unknown>[],
  trackCategorySelect: vi.fn(),
}));

// A test double that records what the card hands expo-image and lets a test
// fire the load error the way a broken upload would.
vi.mock("expo-image", async () => {
  const { createElement } = await import("react");
  const { View } = await import("react-native");
  return {
    Image: (props: Record<string, unknown>) => {
      imageRenders.push(props);
      return createElement(View, { testID: props.testID as string });
    },
  };
});

vi.mock("@mobile/analytics/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/events")>()),
  trackCategorySelect,
}));

const MOBILE_CARD_WIDTH = 201.5;
/** customerDiscoveryStyles: 12dp card padding + 1dp border each side; frame aspect 1.08. */
const MOBILE_FRAME_WIDTH = MOBILE_CARD_WIDTH - 2 * (12 + 1);

function Card({ category, index = 0 }: { category: CategoryDirectoryCardModel; index?: number }) {
  return (
    <CategoryDirectoryCard
      cardWidth={MOBILE_CARD_WIDTH}
      category={category}
      index={index}
      isDesktop={false}
    />
  );
}

const TRAVEL: CategoryDirectoryCardModel = {
  href: "/category/Travel",
  iconKey: "travel",
  title: "Travel",
};

const HOME_WITH_UPLOAD: CategoryDirectoryCardModel = {
  href: "/category/Home%20%26%20Living",
  iconKey: "home",
  imageUri: "https://media.gogocash.co/categories/home.webp",
  title: "Home & Living",
};

beforeEach(() => {
  imageRenders.length = 0;
  trackCategorySelect.mockClear();
});

describe("CategoryArt", () => {
  it("given every CATEGORY_ICON_KEY > then each mounts its own art", () => {
    render(
      <>
        {CATEGORY_ICON_KEYS.map((key) => (
          <CategoryArt iconKey={key} key={key} size={48} />
        ))}
      </>,
    );
    for (const key of CATEGORY_ICON_KEYS) {
      expect(screen.getByTestId(`category-art-${key}`)).toBeTruthy();
    }
  });

  it("given an unknown key > then the neutral default art mounts", () => {
    render(<CategoryArt iconKey="not-a-key" size={48} />);
    expect(screen.getByTestId("category-art-default")).toBeTruthy();
  });

  it("given the art > then it is decorative: hidden from assistive tech, no text", () => {
    render(<CategoryArt iconKey="gift" size={48} />);
    const art = screen.getByTestId("category-art-gift");
    expect(art.getAttribute("aria-hidden")).toBe("true");
    expect(art.textContent).toBe("");
  });

  it("given the staging label tables > then the art and the Phosphor glyph agree on every category", () => {
    const withoutKeyedGlyph: Record<string, string> = {};
    for (const [label, glyph] of Object.entries(categoryIcons)) {
      if (label === "All") continue; // a filter chip, never a category card
      const artKey = CATEGORY_ART_KEYS_BY_LABEL[label];
      expect(artKey, label).toBeDefined();
      const keysWithGlyph = CATEGORY_ICON_KEYS.filter((key) => categoryIconsByKey[key] === glyph);
      if (keysWithGlyph.length > 0) {
        expect(keysWithGlyph, label).toContain(artKey);
      } else {
        withoutKeyedGlyph[label] = artKey;
      }
    }
    // Their glyphs (Store, CircleEllipsis) have no icon_key; the art uses the nearest one.
    expect(withoutKeyedGlyph).toEqual({ Marketplace: "shopping", Others: "default" });
  });
});

describe("CategoryDirectoryCard", () => {
  it("given a category without an upload > then it draws its own art in the frame, sized by the card layout, and no image", () => {
    render(<Card category={TRAVEL} />);
    const card = screen.getByTestId("category-directory-card-0");
    const art = within(card).getByTestId("category-art-travel");
    const { size } = getCategoryCardArtLayout(MOBILE_FRAME_WIDTH, 1.08);

    expect(art.getAttribute("aria-hidden")).toBe("true");
    expect(art.style.width).toBe(`${size}px`);
    expect(within(card).queryByTestId("category-directory-image-0")).toBeNull();
    expect(imageRenders).toHaveLength(0);
  });

  it("given two categories > then each card shows its own art, never one shared picture", () => {
    render(
      <>
        <Card category={TRAVEL} index={0} />
        <Card
          category={{ href: "/category/Fashion", iconKey: "fashion", title: "Fashion" }}
          index={1}
        />
      </>,
    );
    expect(
      within(screen.getByTestId("category-directory-card-0")).getByTestId("category-art-travel"),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId("category-directory-card-1")).getByTestId("category-art-fashion"),
    ).toBeTruthy();
  });

  it("given a custom uploaded image > then the frame shows that image (decorative, cached, cover) instead of the art", () => {
    render(<Card category={HOME_WITH_UPLOAD} />);
    const card = screen.getByTestId("category-directory-card-0");

    expect(within(card).getByTestId("category-directory-image-0")).toBeTruthy();
    expect(within(card).queryByTestId("category-art-home")).toBeNull();
    expect(imageRenders.at(-1)).toMatchObject({
      accessible: false,
      "aria-hidden": true,
      cachePolicy: "memory-disk",
      contentFit: "cover",
      source: { uri: HOME_WITH_UPLOAD.imageUri },
    });
  });

  it("given the upload fails to load > then the card falls back to the category art", () => {
    render(<Card category={HOME_WITH_UPLOAD} />);
    const onError = imageRenders.at(-1)?.onError as () => void;

    act(() => onError());

    const card = screen.getByTestId("category-directory-card-0");
    expect(within(card).getByTestId("category-art-home")).toBeTruthy();
    expect(within(card).queryByTestId("category-directory-image-0")).toBeNull();
  });

  it("given the card > then it keeps its name, badge, CTA link label and category_select analytics", () => {
    render(<Card category={TRAVEL} />);
    const link = screen.getByRole("link", { name: "Travel Browse this collection" });

    expect(within(link).getByText("Category")).toBeTruthy();
    expect(within(link).getByText("Travel")).toBeTruthy();
    fireEvent.click(link);
    expect(trackCategorySelect).toHaveBeenCalledWith(null, {
      categoryName: "Travel",
      source: "category_directory",
    });
  });

  it("given dark mode > then the same art mounts (only the plate re-tints)", () => {
    render(
      <ThemePreferenceOverride preference="dark">
        <Card category={TRAVEL} />
      </ThemePreferenceOverride>,
    );
    expect(screen.getByTestId("category-art-travel")).toBeTruthy();
  });
});
