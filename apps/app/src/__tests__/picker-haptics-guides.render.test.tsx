import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #6058 task 4: the guide pickers. A pick that really changes ticks
 * `segmentChange`; the option already on is silent; opening a sheet is silent.
 * Only the policy MOMENT is observed. (Settings is pinned in
 * design-guide-settings.render.test.tsx, next to its switch haptics.)
 */
const playHaptic = vi.hoisted(() => vi.fn());
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn() }) };
});

vi.mock("@mobile/account/useSavedItems", () => ({
  useSavedItems: () => ({ isSaved: () => false, refs: [], retry: vi.fn(), status: "ready", stores: [], toggle: vi.fn() }),
}));

import type { CustomerMissingOrderClaim } from "@mobile/account/missingOrderResource";
import { ToastProvider } from "@mobile/components/Toast";
import { webShopDirectory } from "@mobile/design/webDesignParity";
import type { ShopDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";
import { InviteFriendsTab } from "@mobile/screens/guide/invite/InviteFriendsTab";
import { MissingClaimsGuide, type MissingClaimsGuideProps } from "@mobile/screens/guide/missing/MissingClaimsGuide";
import { MissingFillGuide, type MissingFillGuideProps } from "@mobile/screens/guide/missing/MissingFillGuide";
import { MISSING_GUIDE_STATUS_FILTERS } from "@mobile/screens/guide/missing/missingGuideModel";
import { ChoiceSheet } from "@mobile/screens/guide/profileInfo/ProfileInfoGuideParts";
import { ShopsGuide, type ShopsGuideProps } from "@mobile/screens/guide/shops/ShopsGuide";

beforeEach(() => {
  playHaptic.mockClear();
});

describe("profile choice sheet (gender, country, province, district)", () => {
  const OPTIONS = [
    { label: "Female", value: "female" },
    { label: "Male", value: "male" },
  ];

  it("row > given another choice > then one segmentChange, and the choice is held until Save", () => {
    const onPick = vi.fn();
    render(createElement(ChoiceSheet, { onClose: vi.fn(), onPick, options: OPTIONS, title: "Gender", value: "female" }));

    fireEvent.click(screen.getByRole("radio", { name: "Male" }));

    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
    expect(onPick).not.toHaveBeenCalled();
  });

  it("row > given the choice already on > then nothing is felt", () => {
    render(createElement(ChoiceSheet, { onClose: vi.fn(), onPick: vi.fn(), options: OPTIONS, title: "Gender", value: "female" }));

    fireEvent.click(screen.getByRole("radio", { name: "Female" }));

    expect(playHaptic).not.toHaveBeenCalled();
  });
});

describe("invite: friends filter chips", () => {
  it("chip > given another chip > then one segmentChange, and the chip already on is silent", () => {
    render(createElement(InviteFriendsTab, { friends: [], friendsState: null }));

    fireEvent.click(screen.getByRole("button", { name: "All Invitations" }));
    expect(playHaptic).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Shopped with Us" }));
    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);

    fireEvent.click(screen.getByRole("button", { name: "Shopped with Us" }));
    expect(playHaptic).toHaveBeenCalledTimes(1);
  });
});

describe("shops directory guides: the sort sheet", () => {
  function store(overrides: Partial<ShopDirectoryStore>): ShopDirectoryStore {
    return {
      addedAt: "2026-01-01",
      brand: "CapCut",
      cashback: "29.4%",
      category: "Digital Services",
      href: "/shop/capcut",
      id: "capcut",
      label: "",
      logoUri: "https://media.example/capcut.png",
      popularity: 1,
      position: 1,
      shopType: "normal",
      showGrabCoupon: false,
      tint: "#000",
      ...overrides,
    };
  }

  function renderGuide() {
    const value: ShopsGuideProps = {
      categories: ["All", "Digital Services"],
      category: "All",
      count: "1 shop",
      onBack: vi.fn(),
      onCategory: vi.fn(),
      onPage: vi.fn(),
      onQuery: vi.fn(),
      onRefresh: vi.fn(),
      onSort: vi.fn(),
      page: 1,
      query: "",
      refreshing: false,
      sort: "highest_cashback",
      stores: [store({})],
      totalPages: 1,
      words: webShopDirectory,
    };
    render(createElement(ShopsGuide, value));
    return value;
  }

  it("sort > given another sort > then one segmentChange and it is reported", () => {
    const value = renderGuide();
    fireEvent.click(screen.getByTestId("shops-sort-button"));
    // Opening the sheet is silent.
    expect(playHaptic).not.toHaveBeenCalled();
    const sheet = screen.getAllByRole("button").filter((node) => node.getAttribute("data-testid")?.startsWith("shops-option-"));
    const other = sheet.find((node) => node.getAttribute("aria-selected") !== "true") as HTMLElement;

    fireEvent.click(other);

    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
    expect(value.onSort).toHaveBeenCalledTimes(1);
  });

  it("sort > given the sort already on > then nothing is felt, and the sheet still closes", () => {
    const value = renderGuide();
    fireEvent.click(screen.getByTestId("shops-sort-button"));
    const picked = screen
      .getAllByRole("button")
      .find((node) => node.getAttribute("data-testid")?.startsWith("shops-option-") && node.getAttribute("aria-selected") === "true") as HTMLElement;

    fireEvent.click(picked);

    expect(playHaptic).not.toHaveBeenCalled();
    expect(value.onSort).toHaveBeenCalledTimes(1);
  });
});

describe("missing orders guide", () => {
  const PENDING: CustomerMissingOrderClaim = {
    currency: "THB",
    id: "claim-1042",
    merchantName: "Shopee",
    orderAmount: 1250,
    orderId: "240915ABCD1234",
    purchaseDate: "2026-09-15",
    remarks: "",
    resolvedAt: null,
    status: "pending",
    submittedDate: "2026-09-20T09:40:00.000Z",
  };

  function claimsProps(overrides: Partial<MissingClaimsGuideProps> = {}): MissingClaimsGuideProps {
    return {
      claims: [PENDING],
      errorMessage: "",
      filter: "all",
      filtered: false,
      onBack: vi.fn(),
      onChat: vi.fn(),
      onClearFilters: vi.fn(),
      onFilter: vi.fn(),
      onPage: vi.fn(),
      onRetry: vi.fn(),
      onSearch: vi.fn(),
      onSection: vi.fn(),
      page: 1,
      pageCount: 1,
      search: "",
      status: "ready",
      total: 1,
      ...overrides,
    };
  }

  function fillProps(overrides: Partial<MissingFillGuideProps> = {}): MissingFillGuideProps {
    return {
      amount: "1250",
      errors: [],
      note: "Bought through GoGoCash but no cashback",
      onBack: vi.fn(),
      onCancelUpload: vi.fn(),
      onChangeAmount: vi.fn(),
      onChangeNote: vi.fn(),
      onChangeOrderId: vi.fn(),
      onChangePurchaseDate: vi.fn(),
      onNext: vi.fn(() => true),
      onPickShop: vi.fn(),
      onRetryShops: vi.fn(),
      onSection: vi.fn(),
      onSubmit: vi.fn(),
      orderId: "240915ABCD1234",
      photos: { enabled: true, failed: null, items: [], max: 5, onAdd: vi.fn(), onRemove: vi.fn() },
      purchaseDate: "15-09-2026",
      ready: true,
      shop: "Shopee",
      shopOptions: [
        { label: "Shopee", live: true, offerId: "o-shopee" },
        { label: "Old Shop", live: false, offerId: "o-old" },
      ],
      shopsStatus: "ready",
      submitting: false,
      uploading: false,
      ...overrides,
    };
  }

  it("claim status filter > given another status > then one segmentChange and it is reported", () => {
    const value = claimsProps();
    render(createElement(ToastProvider, null, createElement(MissingClaimsGuide, value)));

    // The labels come from the list the page renders, not from a copy of it here.
    const [, another] = MISSING_GUIDE_STATUS_FILTERS;
    fireEvent.click(screen.getByRole("button", { name: another?.label }));

    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
    expect(value.onFilter).toHaveBeenCalledWith(another?.value);
  });

  it("claim status filter > given the status already on > then nothing is felt", () => {
    render(createElement(ToastProvider, null, createElement(MissingClaimsGuide, claimsProps())));

    const [all] = MISSING_GUIDE_STATUS_FILTERS;
    fireEvent.click(screen.getByRole("button", { name: all?.label }));

    expect(playHaptic).not.toHaveBeenCalled();
  });

  it("store sheet > given the store already chosen then another > then only the other ticks", () => {
    const value = fillProps();
    render(createElement(ToastProvider, null, createElement(MissingFillGuide, value)));
    fireEvent.click(screen.getByRole("button", { name: /Store or marketplace/ }));
    // Opening the sheet is silent.
    expect(playHaptic).not.toHaveBeenCalled();

    fireEvent.click(within(screen.getByTestId("missing-guide-stores")).getByRole("button", { name: "Shopee" }));
    expect(playHaptic).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Store or marketplace/ }));
    fireEvent.click(within(screen.getByTestId("missing-guide-stores")).getByRole("button", { name: /Old Shop/ }));
    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
    expect(value.onPickShop).toHaveBeenLastCalledWith(expect.objectContaining({ label: "Old Shop" }));
  });
});
