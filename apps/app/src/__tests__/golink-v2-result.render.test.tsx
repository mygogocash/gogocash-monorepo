import { createElement } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Pressable, Text, View } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";

// happy-dom reports no layout, so the window is a 390 x 844 phone here.
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: 390 }),
  };
});

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: vi.fn(() => false),
}));

import type { GoLinkProductPreview } from "@mobile/api/golinkPreview";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { getMobileEnv } from "@mobile/config/env";
import { webGoLinkFeature } from "@mobile/design/webDesignParity";
import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";
import type { GoLinkResolutionState } from "@mobile/features/useGoLinkResolution";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
// Test-only: the legacy dialog is the parity reference for the honest copy.
import { GoLinkResultDialog } from "@mobile/screens/CustomerGoLinkScreen";
import {
  GoLinkResultSheetV2,
  type GoLinkResultSheetV2Props,
} from "@mobile/screens/v2/golink/GoLinkResultSheetV2";

/*
 * v2 GoGoLink link preview (Gojek pattern). Presentation only: these tests
 * hand it the same props the screen would, assert each outcome's accessible
 * surface and copy, prove the exit guard (one Shop Now per sheet), and hold
 * its honest copy to the legacy dialog's, case by case.
 */

const PASTED = "https://s.shopee.co.th/3LPkLZg1iP";
const RESOLVED = "https://shopee.co.th/opaanlp/33910323/46611519741";

const OFFER: GoLinkOfferLike = {
  _id: "offer-1",
  commission_store: "8",
  logo_circle: "https://cdn.example.test/logos/shopee.png",
  offer_name: "shopee-th",
  offer_name_display: "Shopee",
};

/** What the legacy dialog shows for commission_store "8" (the shared goLinkCashbackLabel, #3129). */
const LEGACY_RATE_FOR_OFFER = "8%";

const EMPTY_PREVIEW: GoLinkProductPreview = {
  description: null,
  imageUrl: null,
  price: null,
  resolvedUrl: null,
  title: null,
};

const FULL_PREVIEW: GoLinkProductPreview = {
  description: null,
  imageUrl: "https://cdn.example.test/p/pad.jpg",
  price: "290 THB",
  resolvedUrl: RESOLVED,
  title: "Toner Pads 160ml",
};

const MATCHED_DISCLAIMER =
  "Cashback rate shown is the store's current maximum. Final approval depends on the store and offer terms.";
const DEMO_DISCLAIMER =
  "Product image, price, and cashback shown here are examples only. Actual rewards depend on the shop and offer terms.";

const NOTICE_COPY = {
  unmatched: { title: "This store isn't supported by GoGoLink yet.", body: null },
  product_not_covered: {
    title: "Cashback isn't available for this shop's products yet.",
    body: "You can still buy it — you just won't earn cashback on this link.",
  },
  coverage_check_failed: {
    title: "We couldn't check cashback for this link.",
    body: "Please close this and try again in a moment.",
  },
  link_unresolved: {
    title: "We couldn't check where this link leads.",
    body: "Copy the link again and retry. Cashback can't be tracked without the destination.",
  },
} as const;

type NoticeStatus = keyof typeof NOTICE_COPY;
const NOTICE_STATUSES = Object.keys(NOTICE_COPY) as NoticeStatus[];

/** Every honest-copy line either dialog can show; parity compares which appear. */
const HONEST_COPY: readonly string[] = [
  "Checking store…",
  ...NOTICE_STATUSES.flatMap((status) => {
    const { body, title } = NOTICE_COPY[status];
    return body ? [title, body] : [title];
  }),
  MATCHED_DISCLAIMER,
  DEMO_DISCLAIMER,
  "Earn cashback",
  "up to",
  "Link pasted successfully!",
  "Check exclusions and T&Cs",
  "Shop Now",
];

function StubTermsPanel({ onBack }: { onBack: () => void }) {
  return createElement(
    View,
    { testID: "stub-terms-panel" },
    createElement(Text, null, "Terms and Exclusions"),
    createElement(
      Pressable,
      { accessibilityLabel: "Back to link preview", accessibilityRole: "button", onPress: onBack },
      createElement(Text, null, "Back"),
    ),
  );
}

type SharedProps = {
  href: string;
  live: boolean;
  match: GoLinkResolutionState;
  productPreview: GoLinkProductPreview;
};

function makeProps(overrides: Partial<GoLinkResultSheetV2Props> = {}): GoLinkResultSheetV2Props {
  return {
    apiUrl: getMobileEnv().apiUrl,
    formatCashbackLabel: () => LEGACY_RATE_FOR_OFFER,
    href: PASTED,
    live: true,
    match: { offer: OFFER, status: "matched" },
    onClose: vi.fn(),
    onShopNow: vi.fn(),
    productPreview: EMPTY_PREVIEW,
    TermsPanel: StubTermsPanel,
    ...overrides,
  };
}

function renderSheet(overrides: Partial<GoLinkResultSheetV2Props> = {}) {
  const props = makeProps(overrides);
  const view = render(createElement(GoLinkResultSheetV2, props));
  return { props, view };
}

/** Renders the legacy dialog and the v2 sheet side by side with identical inputs. */
function renderBoth(shared: SharedProps) {
  const legacy = render(
    createElement(GoLinkResultDialog, { ...shared, onClose: vi.fn(), onShopNow: vi.fn() }),
  );
  const v2 = render(createElement(GoLinkResultSheetV2, makeProps(shared)));
  return {
    legacyText: legacy.container.textContent ?? "",
    v2Text: v2.container.textContent ?? "",
  };
}

function honestCopyIn(text: string): string[] {
  return HONEST_COPY.filter((line) => text.includes(line));
}

beforeEach(() => {
  resetSessionEntrances();
  vi.mocked(useReducedMotion).mockReturnValue(false);
});

describe("GoLinkResultSheetV2 — one layout per outcome", () => {
  it("is a modal layer with the preserved labels for its close and backdrop", () => {
    renderSheet();

    const root = screen.getByTestId("golink-v2-result");
    expect(root.getAttribute("aria-label")).toBe("GoGoLink link preview");
    expect(screen.getByRole("button", { name: "Close link preview" })).toBe(
      screen.getByTestId("golink-v2-result-close"),
    );
    expect(screen.getByRole("button", { name: "Close link preview backdrop" })).toBe(
      screen.getByTestId("golink-v2-result-backdrop"),
    );
    expect(getComputedStyle(root).pointerEvents).toBe("auto");
  });

  it("shows a skeleton exposed as one progress bar while the link resolves", () => {
    renderSheet({ match: { offer: null, status: "loading" } });

    const loading = screen.getByTestId("golink-v2-result-loading");
    expect(screen.getByRole("progressbar", { name: "Checking store…" })).toBe(loading);
    expect(loading.textContent).toContain("Checking store…");
    expect(screen.queryByTestId("golink-v2-result-shop-now")).toBeNull();
    expect(screen.queryByTestId("golink-v2-result-rate")).toBeNull();
  });

  it.each(NOTICE_STATUSES)("shows the honest %s notice with the host, a Close pill and no rate", (status) => {
    renderSheet({ match: { offer: null, status } });

    const notice = screen.getByTestId(`golink-v2-result-notice-${status}`);
    const { body, title } = NOTICE_COPY[status];
    expect(within(notice).getByText(title)).toBeTruthy();
    if (body) expect(within(notice).getByText(body)).toBeTruthy();
    expect(within(notice).getByText("Link from s.shopee.co.th")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close" })).toBe(
      screen.getByTestId("golink-v2-result-close-action"),
    );

    const text = screen.getByTestId("golink-v2-result").textContent ?? "";
    expect(text).not.toContain("%");
    expect(text).not.toContain("Earn cashback");
    for (const id of ["shop-now", "rate", "terms", "success", "disclaimer", "identity"]) {
      expect(screen.queryByTestId(`golink-v2-result-${id}`)).toBeNull();
    }
  });

  it("shows a match with its product, merchant badge, rate in the card, terms and Shop Now", () => {
    renderSheet({ productPreview: FULL_PREVIEW });

    expect(screen.getByTestId("golink-v2-result-success").textContent).toContain(
      "Link pasted successfully!",
    );
    const identity = screen.getByTestId("golink-v2-result-identity");
    expect(within(identity).getByText("Toner Pads 160ml")).toBeTruthy();
    expect(within(identity).getByText("Link from shopee.co.th")).toBeTruthy();
    expect(within(identity).getByText(PASTED)).toBeTruthy();
    expect(within(identity).getByText("290 THB")).toBeTruthy();
    expect(within(identity).getByLabelText("Toner Pads 160ml")).toBeTruthy();
    expect(within(identity).getByLabelText("Shopee")).toBeTruthy();

    const rate = screen.getByTestId("golink-v2-result-rate");
    expect(rate.getAttribute("aria-label")).toBe("Earn cashback up to 8%");
    expect(rate.textContent).toBe("up to8%");
    expect(screen.getByRole("button", { name: "Check exclusions and T&Cs" })).toBe(
      screen.getByTestId("golink-v2-result-terms"),
    );
    expect(screen.getByTestId("golink-v2-result-disclaimer").textContent).toBe(MATCHED_DISCLAIMER);
    expect(screen.getByRole("button", { name: "Shop Now" })).toBe(
      screen.getByTestId("golink-v2-result-shop-now"),
    );
    expect(screen.queryByTestId("golink-v2-result-demo")).toBeNull();
  });

  it("shows the merchant logo when there is no product image, and a storefront without a logo", () => {
    renderSheet();
    const identity = screen.getByTestId("golink-v2-result-identity");
    expect(within(identity).getByText("Shopee")).toBeTruthy();
    expect(within(identity).getByLabelText("Shopee")).toBeTruthy();
  });

  it("shows only the offer name and the storefront glyph for a match with no logo", () => {
    renderSheet({ match: { offer: { commission_store: 4, offer_name: "lazada-th" }, status: "matched" } });
    const identity = screen.getByTestId("golink-v2-result-identity");
    expect(within(identity).getByText("lazada-th")).toBeTruthy();
    expect(within(identity).queryByLabelText("lazada-th")).toBeNull();
  });

  it("shows the fixtures demo with the legacy example content, never in live mode", () => {
    renderSheet({ live: false });

    const demo = screen.getByTestId("golink-v2-result-demo");
    expect(
      within(demo).getByText(
        "LA GLACE Pads ลากลาส โทนเนอร์แพด 160ml (Acne Care/Moisturizing/Skin Barrier/Vit C)",
      ),
    ).toBeTruthy();
    expect(within(demo).getByText("290")).toBeTruthy();
    expect(within(demo).getByLabelText("Example product image for illustration")).toBeTruthy();
    expect(within(demo).getByLabelText("Example marketplace badge")).toBeTruthy();

    const rate = screen.getByTestId("golink-v2-result-rate");
    expect(within(rate).getByText(webGoLinkFeature.demoCashbackAmount)).toBeTruthy();
    expect(within(rate).getByText("5.80")).toBeTruthy();
    expect(within(rate).getByText("(2%)")).toBeTruthy();
    expect(screen.getByTestId("golink-v2-result-disclaimer").textContent).toBe(DEMO_DISCLAIMER);
    expect(screen.getByTestId("golink-v2-result-shop-now")).toBeTruthy();
  });

  it("does not show the demo for a live match", () => {
    renderSheet({ productPreview: FULL_PREVIEW });
    expect(screen.queryByText("5.80")).toBeNull();
    expect(screen.queryByText(DEMO_DISCLAIMER)).toBeNull();
  });

  it("shows only the floating close for a live match without an offer (legacy parity)", () => {
    renderSheet({ match: { offer: null, status: "matched" } });

    expect(screen.getByTestId("golink-v2-result-close")).toBeTruthy();
    for (const id of ["shop-now", "rate", "success", "identity", "loading", "demo"]) {
      expect(screen.queryByTestId(`golink-v2-result-${id}`)).toBeNull();
    }
  });
});

describe("GoLinkResultSheetV2 — presses report through the screen's handlers", () => {
  beforeEach(() => {
    vi.mocked(useReducedMotion).mockReturnValue(true);
  });

  it("hands off to Shop Now once on a double press and never also closes", () => {
    const { props } = renderSheet();

    const shopNow = screen.getByTestId("golink-v2-result-shop-now");
    fireEvent.click(shopNow);
    fireEvent.click(shopNow);

    expect(props.onShopNow).toHaveBeenCalledTimes(1);
    expect(props.onClose).not.toHaveBeenCalled();
    expect(getComputedStyle(screen.getByTestId("golink-v2-result")).pointerEvents).toBe("none");
  });

  it("does not close after Shop Now has started the exit", () => {
    const { props } = renderSheet();

    fireEvent.click(screen.getByTestId("golink-v2-result-shop-now"));
    fireEvent.click(screen.getByTestId("golink-v2-result-close"));
    fireEvent.click(screen.getByTestId("golink-v2-result-backdrop"));

    expect(props.onShopNow).toHaveBeenCalledTimes(1);
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it.each([
    ["the floating close", "golink-v2-result-close"],
    ["the backdrop", "golink-v2-result-backdrop"],
  ])("closes once from %s", (_label, testID) => {
    const { props } = renderSheet();

    fireEvent.click(screen.getByTestId(testID));
    fireEvent.click(screen.getByTestId(testID));

    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.onShopNow).not.toHaveBeenCalled();
  });

  it("closes once from a notice's Close pill", () => {
    const { props } = renderSheet({ match: { offer: null, status: "coverage_check_failed" } });

    fireEvent.click(screen.getByTestId("golink-v2-result-close-action"));
    fireEvent.click(screen.getByTestId("golink-v2-result-close-action"));

    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(props.onShopNow).not.toHaveBeenCalled();
  });

  it("hides the success chip when it is dismissed", () => {
    const { props } = renderSheet();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss success message" }));

    expect(screen.queryByTestId("golink-v2-result-success")).toBeNull();
    expect(screen.queryByText("Link pasted successfully!")).toBeNull();
    expect(screen.getByTestId("golink-v2-result-identity")).toBeTruthy();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it("opens the screen's terms panel inside the sheet and comes back from it", () => {
    const { props } = renderSheet();

    fireEvent.click(screen.getByTestId("golink-v2-result-terms"));
    expect(screen.getByTestId("stub-terms-panel")).toBeTruthy();
    expect(screen.queryByTestId("golink-v2-result-identity")).toBeNull();
    // The floating close stays while the panel is open.
    expect(screen.getByTestId("golink-v2-result-close")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Back to link preview" }));
    expect(screen.queryByTestId("stub-terms-panel")).toBeNull();
    expect(screen.getByTestId("golink-v2-result-identity")).toBeTruthy();
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onShopNow).not.toHaveBeenCalled();
  });
});

describe("GoLinkResultSheetV2 — exit motion", () => {
  it("plays the exit, then calls onClose once it has finished", async () => {
    const { props } = renderSheet();

    fireEvent.click(screen.getByTestId("golink-v2-result-close"));
    expect(getComputedStyle(screen.getByTestId("golink-v2-result")).pointerEvents).toBe("none");
    await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1), { timeout: 3000 });
    expect(props.onShopNow).not.toHaveBeenCalled();
  });
});

describe("GoLinkResultSheetV2 — honest-copy parity with the legacy dialog", () => {
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly shared: SharedProps;
    readonly expected: readonly string[];
  }> = [
    {
      name: "loading",
      shared: { href: PASTED, live: true, match: { offer: null, status: "loading" }, productPreview: EMPTY_PREVIEW },
      expected: ["Checking store…"],
    },
    ...NOTICE_STATUSES.map((status) => {
      const { body, title } = NOTICE_COPY[status];
      return {
        name: status,
        shared: {
          href: PASTED,
          live: true,
          match: { offer: null, status },
          productPreview: { ...EMPTY_PREVIEW, resolvedUrl: RESOLVED },
        } satisfies SharedProps,
        expected: [title, ...(body ? [body] : []), "Link from shopee.co.th"],
      };
    }),
    {
      name: "matched with a product preview",
      shared: { href: PASTED, live: true, match: { offer: OFFER, status: "matched" }, productPreview: FULL_PREVIEW },
      expected: [
        "Toner Pads 160ml",
        "Link from shopee.co.th",
        PASTED,
        "290 THB",
        LEGACY_RATE_FOR_OFFER,
        MATCHED_DISCLAIMER,
      ],
    },
    {
      name: "matched without a preview",
      shared: { href: PASTED, live: true, match: { offer: OFFER, status: "matched" }, productPreview: EMPTY_PREVIEW },
      expected: ["Shopee", "Link from s.shopee.co.th", PASTED, LEGACY_RATE_FOR_OFFER, MATCHED_DISCLAIMER],
    },
    {
      name: "fixtures demo",
      shared: { href: PASTED, live: false, match: { offer: null, status: "loading" }, productPreview: EMPTY_PREVIEW },
      expected: [
        "LA GLACE Pads ลากลาส โทนเนอร์แพด 160ml (Acne Care/Moisturizing/Skin Barrier/Vit C)",
        "Link from s.shopee.co.th",
        "290",
        "THB",
        webGoLinkFeature.demoCashbackAmount,
        webGoLinkFeature.demoCashbackPercent,
        DEMO_DISCLAIMER,
      ],
    },
    {
      name: "live match without an offer",
      shared: { href: PASTED, live: true, match: { offer: null, status: "matched" }, productPreview: EMPTY_PREVIEW },
      expected: [],
    },
  ];

  it.each(cases)("shows the same honest copy as legacy: $name", ({ expected, shared }) => {
    const { legacyText, v2Text } = renderBoth(shared);

    expect(honestCopyIn(v2Text)).toEqual(honestCopyIn(legacyText));
    for (const line of expected) {
      expect(legacyText, `legacy shows "${line}"`).toContain(line);
      expect(v2Text, `v2 shows "${line}"`).toContain(line);
    }
    const legacyShowsRate = legacyText.includes("%");
    expect(v2Text.includes("%")).toBe(legacyShowsRate);
  });

  it("never shows a rate in any notice, in either dialog", () => {
    for (const status of NOTICE_STATUSES) {
      const { legacyText, v2Text } = renderBoth({
        href: PASTED,
        live: true,
        match: { offer: null, status },
        productPreview: EMPTY_PREVIEW,
      });
      expect(legacyText).not.toContain("%");
      expect(v2Text).not.toContain("%");
    }
  });
});
