import { createElement, type ReactElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * Missing orders, the whole page the owner picked (canvas "คำสั่งซื้อที่หายไป",
 * 2026-10-14; photos 3 to a row, 2026-10-15): fill with one rules frame and
 * tabs without a count → check pop-up → claim sent with C-dot steps; the
 * Under review tab's claim rows open a details pop-up with icon copy and the
 * chat button.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 852, scale: 1, width: 393 }),
  };
});

vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: vi.fn(async () => true) }));

// The icon stub drops colour; this one writes it onto the element.
vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const { View } = await vi.importActual<typeof import("react-native")>("react-native");
  const Info = (props: { color?: string }) => createElement(View as never, { dataSet: { color: props.color }, testID: "icon-info" });
  const MessageCircle = (props: { color?: string }) => createElement(View as never, { dataSet: { color: props.color }, testID: "icon-message" });
  const Copy = (props: { color?: string }) => createElement(View as never, { dataSet: { color: props.color }, testID: "icon-copy" });
  return { ...actual, Copy, Info, MessageCircle };
});

import { ToastProvider } from "@mobile/components/Toast";
import type { CustomerMissingOrderClaim } from "@mobile/account/missingOrderResource";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { haptics } from "@mobile/lib/haptics";
import { MissingClaimsGuide, type MissingClaimsGuideProps } from "@mobile/screens/guide/missing/MissingClaimsGuide";
import { MissingFillGuide, type MissingFillGuideProps } from "@mobile/screens/guide/missing/MissingFillGuide";
import { MissingSentGuide, type MissingSentGuideProps } from "@mobile/screens/guide/missing/MissingSentGuide";

function withToast(element: ReactElement) {
  return render(createElement(ToastProvider, null, element));
}

/** Hex → the channel list a computed colour reports (react-native-web writes rgb() or rgba(…, 1.00)). */
const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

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
    photos: {
      enabled: true,
      failed: null,
      items: [
        { id: "p1", name: "receipt-1.png", uri: "" },
        { id: "p2", name: "receipt-2.png", uri: "" },
      ],
      max: 5,
      onAdd: vi.fn(),
      onRemove: vi.fn(),
    },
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
const APPROVED: CustomerMissingOrderClaim = {
  ...PENDING,
  id: "claim-2",
  merchantName: "Lazada",
  orderAmount: 640,
  orderId: "LZ8812230011",
  resolvedAt: "2026-09-10T03:00:00.000Z",
  status: "approved",
};

function claimsProps(overrides: Partial<MissingClaimsGuideProps> = {}): MissingClaimsGuideProps {
  return {
    claims: [PENDING, APPROVED],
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
    total: 2,
    ...overrides,
  };
}

describe("Missing orders guide · fill", () => {
  it("fill > given the page > back, the title and the two tabs without a count", () => {
    const value = fillProps();
    withToast(createElement(MissingFillGuide, value));
    expect(screen.getByRole("heading", { name: "Missing Orders" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(value.onBack).toHaveBeenCalledTimes(1);
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs).toEqual(["Create new", "Under review"]);
    fireEvent.click(screen.getByRole("tab", { name: "Under review" }));
    expect(value.onSection).toHaveBeenCalledWith("review");
  });

  it("rules > given the one rules frame > it opens all four rules and Understood closes them", () => {
    withToast(createElement(MissingFillGuide, fillProps()));
    expect(screen.queryByRole("button", { name: /^Rules$/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Before you submit/ }));
    const sheet = screen.getByTestId("missing-guide-rules");
    for (const rule of [
      "Send within 85 days of purchase",
      "Wait 3 days after purchase to report",
      "Only completed purchases count",
      "Start shopping from GoGoCash",
    ]) {
      expect(within(sheet).getByText(rule)).toBeTruthy();
    }
    fireEvent.click(within(sheet).getByRole("button", { name: "Understood" }));
    expect(screen.queryByTestId("missing-guide-rules")).toBeNull();
  });

  it("rules > given the rules frame's disc > its info icon is the Home menu icon green #00AA80 (owner, 2026-10-15)", () => {
    withToast(createElement(MissingFillGuide, fillProps()));
    const frame = screen.getByTestId("missing-guide-rules-frame");
    expect(within(frame).getByTestId("icon-info").getAttribute("data-color")).toBe("#00AA80");
  });

  it("fields > given a filled form > shows each value in its box", () => {
    withToast(createElement(MissingFillGuide, fillProps()));
    expect(screen.getByText("Shopee")).toBeTruthy();
    expect(screen.getByDisplayValue("240915ABCD1234")).toBeTruthy();
    expect(screen.getByDisplayValue("1250")).toBeTruthy();
    expect(screen.getByText("Sep 15, 2026")).toBeTruthy();
    expect(screen.getByDisplayValue("Bought through GoGoCash but no cashback")).toBeTruthy();
  });

  it("store > given a tap on the store box > the list opens and a pick is passed on", () => {
    const value = fillProps({ shop: "" });
    withToast(createElement(MissingFillGuide, value));
    fireEvent.click(screen.getByRole("button", { name: /Store or marketplace/ }));
    const sheet = screen.getByTestId("missing-guide-stores");
    expect(within(sheet).getByText("No longer live")).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: /Old Shop/ }));
    expect(value.onPickShop).toHaveBeenCalledWith({ label: "Old Shop", live: false, offerId: "o-old" });
    expect(screen.queryByTestId("missing-guide-stores")).toBeNull();
  });

  it("photos > given a 393 phone > 3 tiles to a row, 112 each, then Add images", () => {
    withToast(createElement(MissingFillGuide, fillProps()));
    expect(screen.getByText("2/5")).toBeTruthy();
    const tile = screen.getByTestId("missing-guide-photo-p1");
    expect(tile.style.width).toBe("112px");
    expect(tile.style.height).toBe("112px");
    const add = screen.getByRole("button", { name: "Add images" });
    expect(add.style.width).toBe("112px");
  });

  it("photos > given 5 photos > the add tile goes and the count reads 5/5", () => {
    const items = ["a", "b", "c", "d", "e"].map((id) => ({ id, name: `${id}.png`, uri: "" }));
    withToast(createElement(MissingFillGuide, fillProps({ photos: { ...fillProps().photos, items } })));
    expect(screen.getByText("5/5")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add images" })).toBeNull();
  });

  it("photos > given a tap on a photo's X > that photo is removed", () => {
    const value = fillProps();
    withToast(createElement(MissingFillGuide, value));
    fireEvent.click(screen.getAllByRole("button", { name: "Remove image" })[1]);
    expect(value.photos.onRemove).toHaveBeenCalledWith("p2");
  });

  // Owner pick A, 13 Nov 2026: hidden while uploads are off, no "unavailable" note.
  it("photos > given uploads switched off > the receipt box is hidden", () => {
    withToast(createElement(MissingFillGuide, fillProps({ photos: { ...fillProps().photos, enabled: false, items: [] } })));
    expect(screen.queryByRole("button", { name: "Add images" })).toBeNull();
    expect(screen.queryByText("Screenshots or receipts")).toBeNull();
    expect(screen.queryByText("Secure evidence uploads are temporarily unavailable. Submit this claim without attachments.")).toBeNull();
  });

  it("chat > given the LINE row > it reads Chat with us on LINE", () => {
    withToast(createElement(MissingFillGuide, fillProps()));
    expect(screen.getByRole("link", { name: /Chat with us on LINE/ })).toBeTruthy();
  });

  it("next > given a refused form > the check pop-up stays shut and the message shows", () => {
    withToast(createElement(MissingFillGuide, fillProps({ errors: ["Fill in the store, order ID, amount and purchase date"], onNext: vi.fn(() => false) })));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.queryByTestId("missing-guide-check")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("Fill in the store");
  });

  it("check > given Next accepted > the pop-up lists the claim; Submit claim sends, Edit closes", () => {
    const value = fillProps();
    withToast(createElement(MissingFillGuide, value));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const sheet = screen.getByTestId("missing-guide-check");
    expect(within(sheet).getByRole("heading", { name: "Check before sending" })).toBeTruthy();
    expect(within(sheet).getByText("Shopee")).toBeTruthy();
    expect(within(sheet).getByText("240915ABCD1234")).toBeTruthy();
    expect(within(sheet).getByText("1,250.00 THB")).toBeTruthy();
    expect(within(sheet).getByText("Sep 15, 2026")).toBeTruthy();
    expect(within(sheet).getByText("2 images")).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Submit claim" }));
    expect(value.onSubmit).toHaveBeenCalledTimes(1);
    fireEvent.click(within(sheet).getByRole("button", { name: "Edit" }));
    expect(screen.queryByTestId("missing-guide-check")).toBeNull();
  });
});

describe("Missing orders guide · claim sent", () => {
  function sentProps(overrides: Partial<MissingSentGuideProps> = {}): MissingSentGuideProps {
    return {
      onShop: vi.fn(),
      onViewStatus: vi.fn(),
      receipt: {
        amount: "1250",
        at: new Date(2026, 9, 14, 16, 40).getTime(),
        claimId: "MO-1042",
        orderId: "240915ABCD1234",
        purchaseDate: "15-09-2026",
        shop: "Shopee",
      },
      ...overrides,
    };
  }

  it("sent > given a sent claim > the title, shop · order and the three steps with the time", () => {
    withToast(createElement(MissingSentGuide, sentProps()));
    expect(screen.getByRole("heading", { name: "Claim sent" })).toBeTruthy();
    expect(screen.getByText("Shopee · 240915ABCD1234")).toBeTruthy();
    expect(screen.getByText("Oct 14, 2026 · 16:40")).toBeTruthy();
    expect(screen.getByText("Partner is checking")).toBeTruthy();
    expect(screen.getByText("You are here")).toBeTruthy();
    expect(screen.getByText("Result")).toBeTruthy();
  });

  it("sent > given the reference > one tap copies it (icon only) and says Copied", async () => {
    withToast(createElement(MissingSentGuide, sentProps()));
    fireEvent.click(screen.getByRole("button", { name: "Copy MO-1042" }));
    expect(copyToClipboard).toHaveBeenCalledWith("MO-1042");
    expect(await screen.findByText("Copied to clipboard")).toBeTruthy();
  });

  it("sent > given the reference copied > the valueCopied tick plays with the toast (it was silent; haptic language, 2026-10-24)", async () => {
    const moment = vi.spyOn(haptics, "moment").mockResolvedValue();
    try {
      withToast(createElement(MissingSentGuide, sentProps()));
      fireEvent.click(screen.getByRole("button", { name: "Copy MO-1042" }));
      expect(await screen.findByText("Copied to clipboard")).toBeTruthy();
      expect(moment.mock.calls).toEqual([["valueChanged"]]);
    } finally {
      moment.mockRestore();
    }
  });

  it("sent > given the reference's copy icon > then the icon is ink like the value (owner: icon and label one colour, 2026-10-15)", () => {
    withToast(createElement(MissingSentGuide, sentProps()));
    const copy = screen.getByRole("button", { name: "Copy MO-1042" });
    expect(within(copy).getByTestId("icon-copy").getAttribute("data-color")).toBe("#1F2421");
  });

  it("sent > given no reference from the server > the reference line is left out", () => {
    withToast(createElement(MissingSentGuide, sentProps({ receipt: { ...sentProps().receipt, claimId: null } })));
    expect(screen.queryByText("Reference number")).toBeNull();
  });

  it("sent > given the two buttons > View claim status and Continue Shopping", () => {
    const value = sentProps();
    withToast(createElement(MissingSentGuide, value));
    fireEvent.click(screen.getByRole("button", { name: "View claim status" }));
    expect(value.onViewStatus).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Continue Shopping" }));
    expect(value.onShop).toHaveBeenCalledTimes(1);
  });
});

describe("Missing orders guide · under review", () => {
  it("rows > given claims > shop, order · date · amount, the status word and an arrow", () => {
    withToast(createElement(MissingClaimsGuide, claimsProps()));
    expect(screen.getByRole("tab", { name: "Under review" }).getAttribute("aria-selected")).toBe("true");
    const pending = screen.getByTestId("missing-guide-claim-claim-1042");
    expect(within(pending).getByText("Shopee")).toBeTruthy();
    expect(within(pending).getByText("240915ABCD1234 · Sep 15, 2026 · 1,250.00 THB")).toBeTruthy();
    expect(within(pending).getByText("Submitted")).toBeTruthy();
    const approved = screen.getByTestId("missing-guide-claim-claim-2");
    expect(within(approved).getByText("LZ8812230011 · Sep 15, 2026 · 640.00 THB")).toBeTruthy();
    expect(within(approved).getByText("Confirmed")).toBeTruthy();
  });

  it("filters > given the search and the status chips > they are passed on", () => {
    const value = claimsProps();
    withToast(createElement(MissingClaimsGuide, value));
    fireEvent.change(screen.getByPlaceholderText("Search store or order ID"), { target: { value: "Lazada" } });
    expect(value.onSearch).toHaveBeenCalledWith("Lazada");
    fireEvent.click(screen.getByRole("button", { name: "Rejected" }));
    expect(value.onFilter).toHaveBeenCalledWith("rejected");
  });

  it("filters > given the picked status chip on its mint fill > its words are the Home menu icon green #00AA80 (owner, 2026-10-15)", () => {
    withToast(createElement(MissingClaimsGuide, claimsProps()));
    const picked = within(screen.getByRole("button", { name: "All" })).getByText("All");
    expect(channels(getComputedStyle(picked).color)).toBe(rgb("#00AA80"));
  });

  it("empty > given no claims at all > only the empty state, no search", () => {
    withToast(createElement(MissingClaimsGuide, claimsProps({ claims: [], total: 0 })));
    expect(screen.getByText("No missing conversions yet")).toBeTruthy();
    expect(screen.getByText("Claims you submit will appear here with their review status.")).toBeTruthy();
    expect(screen.queryByPlaceholderText("Search store or order ID")).toBeNull();
  });

  it("empty > given a filter that matches nothing > says so and offers Clear filters", () => {
    const value = claimsProps({ claims: [], filter: "rejected", filtered: true, total: 0 });
    withToast(createElement(MissingClaimsGuide, value));
    expect(screen.getByText("No claims match")).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "Clear filters" }));
    expect(value.onClearFilters).toHaveBeenCalledTimes(1);
  });

  it("details > given a tap on a row > the pop-up shows the steps, icon copy and the chat button", async () => {
    const value = claimsProps();
    withToast(createElement(MissingClaimsGuide, value));
    fireEvent.click(screen.getByRole("button", { name: /Shopee/ }));
    const sheet = screen.getByTestId("missing-guide-details");
    expect(within(sheet).getByRole("heading", { name: "Claim details" })).toBeTruthy();
    expect(within(sheet).getByText("1,250.00 THB")).toBeTruthy();
    expect(within(sheet).getByText("Sep 20, 2026")).toBeTruthy();
    expect(within(sheet).getByText("Partner is checking")).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Copy 240915ABCD1234" }));
    expect(copyToClipboard).toHaveBeenCalledWith("240915ABCD1234");
    expect(within(sheet).getByRole("button", { name: "Copy claim-1042" })).toBeTruthy();
    fireEvent.click(within(sheet).getByRole("button", { name: "Chat with us about this claim" }));
    expect(value.onChat).toHaveBeenCalledWith("claim-1042");
  });

  it("details > given the chat button > then its icon is ink like its words (owner: icon and label one colour, 2026-10-15)", () => {
    withToast(createElement(MissingClaimsGuide, claimsProps()));
    fireEvent.click(screen.getByRole("button", { name: /Shopee/ }));
    const chat = within(screen.getByTestId("missing-guide-details")).getByRole("button", { name: "Chat with us about this claim" });
    expect(within(chat).getByTestId("icon-message").getAttribute("data-color")).toBe("#1F2421");
  });

  it("details > given an approved claim > the last step names the result and its day", () => {
    withToast(createElement(MissingClaimsGuide, claimsProps()));
    fireEvent.click(screen.getByRole("button", { name: /Lazada/ }));
    const sheet = screen.getByTestId("missing-guide-details");
    expect(within(sheet).getByText("Partner has checked")).toBeTruthy();
    expect(within(sheet).getAllByText("Confirmed").length).toBeGreaterThan(0);
    expect(within(sheet).getByText("Sep 10, 2026")).toBeTruthy();
  });

  it("details > given a claim the partner rejected with a reason > the last step says why, naming the shop (owner, 13 Nov 2026)", () => {
    const rejected: CustomerMissingOrderClaim = {
      ...APPROVED,
      id: "claim-3",
      merchantName: "Shopee",
      orderId: "SP9911",
      rejectionReasonType: "cancelled_or_returned",
      status: "rejected",
    };
    withToast(
      createElement(MissingClaimsGuide, claimsProps({ claims: [rejected] })),
    );
    fireEvent.click(screen.getByRole("button", { name: /Shopee/ }));
    const sheet = screen.getByTestId("missing-guide-details");
    expect(
      within(sheet).getByText(
        "Shopee informed us that your order was cancelled or returned",
      ),
    ).toBeTruthy();
  });

  it("pages > given more than one page > the next page button moves on", () => {
    const value = claimsProps({ page: 1, pageCount: 3, total: 25 });
    withToast(createElement(MissingClaimsGuide, value));
    expect(screen.getByText("Page 1 of 3 · 25 claims")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(value.onPage).toHaveBeenCalledWith(2);
  });
});
