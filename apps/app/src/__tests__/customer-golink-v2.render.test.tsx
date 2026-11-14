import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The real CustomerGoLinkScreen behind its one v2 gate.
 *
 * The v2 sheet is presentation only, so these tests drive the REAL screen: the
 * clipboard read, validation, error choice, result state, Shop Now closure,
 * guide and exit animation are the screen's own, and v2 only has to show them.
 * Only the boundaries are faked: the window width (happy-dom has no layout),
 * the clipboard, reduced motion (makes every exit synchronous) and the router.
 * The render config runs in fixtures mode, so the result is the demo product
 * and Shop Now takes the fixtures route, never a live mint.
 */

const windowState = vi.hoisted(() => ({ width: 390 }));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({
      fontScale: 1,
      height: 844,
      scale: 1,
      width: windowState.width,
    }),
  };
});

const clipboardState = vi.hoisted(() => ({
  text: null as string | null,
  denied: false,
  calls: 0,
}));

vi.mock("@mobile/lib/clipboard", () => ({
  readFromClipboard: async () => {
    clipboardState.calls += 1;
    return clipboardState.text;
  },
  readClipboardResult: async () => {
    clipboardState.calls += 1;
    if (clipboardState.denied) {
      return { status: "unavailable" as const, text: null };
    }
    return clipboardState.text
      ? { status: "ok" as const, text: clipboardState.text }
      : { status: "empty" as const, text: null };
  },
  copyToClipboard: async () => true,
}));

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => true,
}));

// #2587 slice 0 — a paste rejected before resolution is still a paste the
// funnel must count, as `invalid_url`.
const { trackGoLinkPasteResolved } = vi.hoisted(() => ({
  trackGoLinkPasteResolved: vi.fn(),
}));

vi.mock("@mobile/analytics/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/analytics/events")>()),
  trackGoLinkPasteResolved,
}));

const routerMock = vi.hoisted(() => ({
  back: vi.fn(),
  canGoBack: () => false,
  navigate: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  setParams: vi.fn(),
}));

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, router: routerMock, useRouter: () => routerMock };
});

/*
 * #3041 — a live, signed-in member whose Shop Now the API refuses for a
 * maintenance window. Inert while `offer` is null, which is every test outside
 * that describe: they keep the real fixtures-mode resolution and the real,
 * signed-out session, and fixtures mode never reaches `openGoLinkTracked`.
 */
const liveMember = vi.hoisted(() => ({
  offer: null as GoLinkOfferLike | null,
  openGoLinkTracked: vi.fn(),
  /*
   * #2587 — a live (backend-mode) GUEST. Inert while false. The resolution
   * hook is faked so the test can see whether the screen ever opened it: an
   * opened resolution is what calls POST /golink/preview.
   */
  guest: false,
  resolutionOpened: false,
  // The guest's session read has settled (native reads it asynchronously).
  authReady: true,
}));

vi.mock("@mobile/features/useGoLinkResolution", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/features/useGoLinkResolution")>();
  return {
    ...actual,
    openGoLinkTracked: liveMember.openGoLinkTracked,
    useGoLinkResolution: (open: boolean, href: string) => {
      if (liveMember.guest) {
        if (open && href) liveMember.resolutionOpened = true;
        return {
          live: true,
          match: { offer: null, status: "loading" as const },
          productPreview: {
            description: null,
            imageUrl: null,
            price: null,
            resolvedUrl: null,
            title: null,
          },
        };
      }
      return liveMember.offer
        ? {
            live: true,
            match: { offer: liveMember.offer, status: "matched" as const },
            productPreview: {
              description: null,
              imageUrl: null,
              price: null,
              resolvedUrl: null,
              title: null,
            },
          }
        : actual.useGoLinkResolution(open, href);
    },
  };
});

vi.mock("@mobile/auth/useAuthGuardSession", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/auth/useAuthGuardSession")>();
  return {
    ...actual,
    useAuthGuardSession: () =>
      liveMember.guest
        ? { isAuthed: false, ready: liveMember.authReady }
        : liveMember.offer
          ? { isAuthed: true, ready: true }
          : actual.useAuthGuardSession(),
  };
});

vi.mock("@mobile/auth/useMobileSessionSnapshot", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/auth/useMobileSessionSnapshot")>();
  return {
    ...actual,
    useMobileSessionSnapshot: () =>
      liveMember.offer
        ? { _id: "660f0000abc", access_token: "backend-token-a" }
        : actual.useMobileSessionSnapshot(),
  };
});

// Review of #6300, M1: Go back on the 428 screen asks the legal gate for the
// Terms prompt. Spy on the channel and keep the rest of the module real.
const legalPrompt = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@mobile/legal/legalAcceptanceRecheck", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/legal/legalAcceptanceRecheck")>()),
  requestLegalAcceptancePrompt: legalPrompt.request,
}));

import { mapMerchantOfferToShopDetail } from "@mobile/api/merchantMapper";
import { ToastProvider } from "@mobile/components/Toast";
import type { GoLinkOfferLike } from "@mobile/features/golinkResolve";
import { webGoLinkFeature } from "@mobile/design/webDesignParity";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { CustomerGoLinkScreen } from "@mobile/screens/CustomerGoLinkScreen";
import { resolveShopV2HeadlineRate } from "@mobile/screens/v2/shop/shopDetailV2Model";

const LEGACY_PLACEHOLDER = "Paste your product or shop link here";
const SHOPEE_LINK = "https://shopee.co.th/product/123456/7890123";
const FIXTURE_SHOP_NOW_ROUTE = "/shop/brand-orbit-airways-1003?golinkContinue=1";

function renderScreen(variant: "legacy" | "v2" | null = "v2") {
  const screenElement = createElement(CustomerGoLinkScreen, {});
  const tree =
    variant === null
      ? screenElement
      : createElement(CustomerShellContext.Provider, { value: variant }, screenElement);
  return render(createElement(ToastProvider, null, tree));
}

async function pasteAndGo(text: string | null) {
  clipboardState.text = text;
  const before = clipboardState.calls;
  fireEvent.click(screen.getByTestId("golink-v2-paste-and-go"));
  await waitFor(() => expect(clipboardState.calls).toBeGreaterThan(before));
}

beforeEach(() => {
  windowState.width = 390;
  clipboardState.text = null;
  clipboardState.denied = false;
  clipboardState.calls = 0;
  routerMock.push.mockClear();
  routerMock.replace.mockClear();
  trackGoLinkPasteResolved.mockClear();
});

afterEach(() => vi.unstubAllEnvs());

describe("CustomerGoLinkScreen > presentation gate", () => {
  it("given the v2 shell on a phone > then the v2 sheet renders instead of the legacy text box", () => {
    renderScreen("v2");

    expect(screen.getByTestId("golink-v2-sheet")).toBeTruthy();
    expect(screen.getByTestId("golink-v2-title").textContent).toBe("GoGoLink");
    expect(screen.queryByPlaceholderText(LEGACY_PLACEHOLDER)).toBeNull();
  });

  it("given no shell provider > then the legacy sheet renders", () => {
    renderScreen(null);

    expect(screen.getAllByPlaceholderText(LEGACY_PLACEHOLDER).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("golink-v2-sheet")).toBeNull();
  });

  it("given the legacy shell > then the legacy sheet renders", () => {
    renderScreen("legacy");

    expect(screen.getAllByPlaceholderText(LEGACY_PLACEHOLDER).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("golink-v2-sheet")).toBeNull();
  });

  it("given the v2 shell on a desktop width > then the legacy sheet renders", () => {
    windowState.width = 1280;
    renderScreen("v2");

    expect(screen.getAllByPlaceholderText(LEGACY_PLACEHOLDER).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("golink-v2-sheet")).toBeNull();
  });
});

describe("CustomerGoLinkScreen v2 > the screen's own paste handler and errors", () => {
  it("given an empty clipboard > when Paste and Go is tapped > then it asks for a link first", async () => {
    renderScreen("v2");
    await pasteAndGo(null);

    await waitFor(() => expect(screen.getByText(webGoLinkFeature.emptyError)).toBeTruthy());
    expect(screen.getByTestId("golink-v2-error")).toBeTruthy();
    expect(screen.queryByTestId("golink-v2-result")).toBeNull();
  });

  it("given a blocked clipboard > when Paste and Go is tapped > then it says the clipboard is blocked", async () => {
    clipboardState.denied = true;
    renderScreen("v2");
    await pasteAndGo(null);

    await waitFor(() =>
      expect(screen.getByText(webGoLinkFeature.clipboardBlockedError)).toBeTruthy(),
    );
    expect(screen.queryByText(webGoLinkFeature.emptyError)).toBeNull();
  });

  it("given a brand name on the clipboard > when the field is tapped > then it shows the text and the brand-name error", async () => {
    clipboardState.text = "agoda";
    renderScreen("v2");

    fireEvent.click(screen.getByTestId("golink-v2-paste-field"));

    await waitFor(() => expect(screen.getByText(webGoLinkFeature.brandNameError)).toBeTruthy());
    expect(screen.getByTestId("golink-v2-paste-value").textContent).toBe("agoda");
    expect(screen.queryByTestId("golink-v2-result")).toBeNull();
    expect(clipboardState.calls).toBe(1);
  });

  it("given a value that is not a link > when Paste and Go is tapped > then the paste is counted as invalid_url", async () => {
    renderScreen("v2");
    await pasteAndGo("agoda");

    await waitFor(() => expect(screen.getByText(webGoLinkFeature.brandNameError)).toBeTruthy());
    expect(trackGoLinkPasteResolved).toHaveBeenCalledTimes(1);
    expect(trackGoLinkPasteResolved).toHaveBeenCalledWith({ status: "invalid_url" });
  });

  it("given an empty clipboard > when Paste and Go is tapped > then nothing is counted as a paste", async () => {
    renderScreen("v2");
    await pasteAndGo(null);

    await waitFor(() => expect(screen.getByText(webGoLinkFeature.emptyError)).toBeTruthy());
    expect(trackGoLinkPasteResolved).not.toHaveBeenCalled();
  });
});

describe("CustomerGoLinkScreen v2 > result, guide and exit through the shared overlays", () => {
  it("given a valid link > then the v2 result shows the fixtures demo and Shop Now takes the fixtures route", async () => {
    renderScreen("v2");
    await pasteAndGo(SHOPEE_LINK);

    await waitFor(() => expect(screen.getByTestId("golink-v2-result")).toBeTruthy());
    expect(screen.getByTestId("golink-v2-result-demo")).toBeTruthy();
    // One result overlay only: the legacy dialog is not mounted alongside it.
    expect(screen.getAllByLabelText("GoGoLink link preview")).toHaveLength(1);
    expect(screen.getByTestId("golink-v2-paste-value").textContent).toBe(SHOPEE_LINK);

    fireEvent.click(screen.getByTestId("golink-v2-result-shop-now"));

    await waitFor(() => expect(routerMock.push).toHaveBeenCalledWith(FIXTURE_SHOP_NOW_ROUTE));
    expect(routerMock.push).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByTestId("golink-v2-result")).toBeNull());
  });

  it("given the result is open > when it is closed > then it unmounts, keeps the link and navigates nowhere", async () => {
    renderScreen("v2");
    await pasteAndGo(SHOPEE_LINK);
    await waitFor(() => expect(screen.getByTestId("golink-v2-result")).toBeTruthy());

    fireEvent.click(screen.getByTestId("golink-v2-result-close"));

    await waitFor(() => expect(screen.queryByTestId("golink-v2-result")).toBeNull());
    expect(screen.getByTestId("golink-v2-paste-value").textContent).toBe(SHOPEE_LINK);
    expect(routerMock.push).not.toHaveBeenCalled();
    expect(routerMock.replace).not.toHaveBeenCalled();
  });

  it("given the info button > when tapped > then the screen's guide dialog opens", async () => {
    renderScreen("v2");

    fireEvent.click(screen.getByTestId("golink-v2-info"));

    await waitFor(() =>
      expect(screen.getAllByText("Easy to earn cashback by GoGoLink").length).toBeGreaterThan(0),
    );
  });

  it("given the close button > when tapped > then the screen's exit dismisses to Home", async () => {
    renderScreen("v2");

    fireEvent.click(screen.getByTestId("golink-v2-close"));

    await waitFor(() => expect(routerMock.replace).toHaveBeenCalledWith("/"));
    expect(routerMock.replace).toHaveBeenCalledTimes(1);
  });
});

/*
 * #2587 — founder decision 2026-10-03: paste-to-resolve requires sign-in. A
 * live guest's valid paste goes to sign-in, returning to GoGoLink, and the
 * resolution (which calls POST /golink/preview) never opens. Local checks
 * that need no API still answer the guest in place. A member's paste still
 * opens the result (the fixtures-mode describes above).
 */
describe("CustomerGoLinkScreen > a guest paste asks for sign-in first (#2587)", () => {
  const SIGN_IN_ROUTE = "/login?callbackUrl=%2Fgolink";
  const SIGN_IN_PROMPT = "Sign in to check this link for cashback.";

  beforeEach(() => {
    liveMember.guest = true;
    liveMember.resolutionOpened = false;
    liveMember.authReady = true;
  });

  afterEach(() => {
    cleanup();
    liveMember.guest = false;
    liveMember.authReady = true;
  });

  async function expectSignInInsteadOfResolution() {
    await waitFor(() => expect(routerMock.push).toHaveBeenCalledWith(SIGN_IN_ROUTE));
    expect(routerMock.push).toHaveBeenCalledTimes(1);
    expect(screen.getByText(SIGN_IN_PROMPT)).toBeTruthy();
    expect(screen.queryByTestId("golink-v2-result")).toBeNull();
    expect(screen.queryAllByLabelText("GoGoLink link preview")).toHaveLength(0);
    expect(liveMember.resolutionOpened).toBe(false);
    // The funnel counts a valid paste stopped at the gate as its own status.
    expect(trackGoLinkPasteResolved).toHaveBeenCalledTimes(1);
    expect(trackGoLinkPasteResolved).toHaveBeenCalledWith({ status: "sign_in_required" });
  }

  it("given the v2 sheet > when a guest pastes a valid link > then they are sent to sign-in and nothing resolves", async () => {
    renderScreen("v2");
    await pasteAndGo(SHOPEE_LINK);

    await expectSignInInsteadOfResolution();
  });

  it("given the legacy sheet > when a guest pastes a valid link > then they are sent to sign-in and nothing resolves", async () => {
    clipboardState.text = SHOPEE_LINK;
    renderScreen(null);

    fireEvent.click(screen.getAllByRole("button", { name: "Paste and Go" })[0]);

    await expectSignInInsteadOfResolution();
  });

  /*
   * On native `isAuthed` is false until the async session read settles. A
   * member who pastes in that moment must not be sent to sign-in, so only a
   * settled read redirects; before it, the paste resolves as it does today.
   */
  it("given the session read has not settled > when a valid link is pasted > then it resolves instead of redirecting", async () => {
    liveMember.authReady = false;
    renderScreen("v2");
    await pasteAndGo(SHOPEE_LINK);

    await waitFor(() => expect(liveMember.resolutionOpened).toBe(true));
    expect(routerMock.push).not.toHaveBeenCalled();
    expect(screen.queryByText(SIGN_IN_PROMPT)).toBeNull();
    expect(trackGoLinkPasteResolved).not.toHaveBeenCalledWith({ status: "sign_in_required" });
  });

  it("given a guest > when the clipboard holds a brand name > then the local error answers in place", async () => {
    renderScreen("v2");
    await pasteAndGo("agoda");

    await waitFor(() => expect(screen.getByText(webGoLinkFeature.brandNameError)).toBeTruthy());
    expect(routerMock.push).not.toHaveBeenCalled();
    expect(liveMember.resolutionOpened).toBe(false);
  });
});

/*
 * #3129 — the GoGoLink result shows the member rate the shop page shows for
 * the same offer, never a rate of its own. Each offer is a GET /offer list row
 * (what GoGoLink's catalog search returns). The expected rate is what the
 * shop page's own mapper makes of the same commission_store and product_type,
 * through the v2 shop page's headline rule: a real rate, or nothing.
 */
describe("CustomerGoLinkScreen > the result shows the shop page's member rate (#3129)", () => {
  const SHOP_PAGE_FIXTURE = {
    id: "fixture-shop",
    brand: "Fixture brand",
    category: "Others",
    cashback: "26.5%",
    trackingPeriod: [],
  };

  function shopPageRate(offer: GoLinkOfferLike): string | null {
    const shop = mapMerchantOfferToShopDetail(
      {
        _id: offer._id ?? "offer",
        offer_name: offer.offer_name,
        commission_store: offer.commission_store,
        product_type: offer.product_type ? [...offer.product_type] : undefined,
      },
      SHOP_PAGE_FIXTURE,
    );
    return resolveShopV2HeadlineRate(shop.cashback);
  }

  const CASES: ReadonlyArray<{ name: string; offer: GoLinkOfferLike; rate: string | null }> = [
    {
      name: "a percent headline",
      offer: { _id: "offer-agoda", offer_name: "Agoda", commission_store: 2.947 },
      // Cut to 2 decimals, never rounded (#3106), exactly as the shop page.
      rate: "2.94%",
    },
    {
      name: "percent product-type rows under a 0 headline",
      offer: {
        _id: "offer-agoda-rows",
        offer_name: "Agoda",
        commission_store: 0,
        product_type: [
          { name: "Hotels & home", commission_info: "2.94" },
          { name: "Activities", commission_info: "2.45" },
        ],
      },
      rate: "2.94%",
    },
    {
      name: "fixed-amount rows",
      offer: {
        _id: "offer-expressvpn",
        offer_name: "Express VPN",
        commission_store: 0,
        product_type: [
          { name: "1-month plan", pay_in: "cash", amount: 6.37, currency: "USD" },
          { name: "12-month plan", pay_in: "cash", amount: 17.64, currency: "USD" },
        ],
      },
      rate: "USD 17.64",
    },
    {
      name: "no member rate",
      // Partner terms on the row must never stand in for the member rate.
      offer: {
        _id: "offer-no-member-rate",
        offer_name: "Legacy shop",
        commission_store: 0,
        commissions: [{ Commission: "4.2%" }],
      } as GoLinkOfferLike,
      rate: null,
    },
  ];

  afterEach(() => {
    cleanup();
    liveMember.offer = null;
  });

  it.each(CASES)("given $name > then the v2 result shows the shop page's rate", async ({ offer, rate }) => {
    expect(shopPageRate(offer)).toBe(rate);
    liveMember.offer = offer;
    renderScreen("v2");
    await pasteAndGo(SHOPEE_LINK);

    const result = await screen.findByTestId("golink-v2-result-matched");
    const text = result.textContent ?? "";
    expect(text).toContain("Earn cashback");
    if (rate) {
      const figure = within(result).getByTestId("golink-v2-result-rate");
      expect(figure.getAttribute("aria-label")).toBe(`Earn cashback up to ${rate}`);
      expect(figure.textContent).toBe(`up to${rate}`);
    } else {
      expect(within(result).queryByTestId("golink-v2-result-rate")).toBeNull();
      expect(text).not.toContain("up to");
      expect(text).not.toContain("%");
    }
  });

  it.each(CASES)("given $name > then the legacy result shows the shop page's rate", async ({ offer, rate }) => {
    expect(shopPageRate(offer)).toBe(rate);
    liveMember.offer = offer;
    clipboardState.text = SHOPEE_LINK;
    renderScreen(null);
    fireEvent.click(screen.getAllByRole("button", { name: "Paste and Go" })[0]);

    const dialog = await screen.findByLabelText("GoGoLink link preview");
    await waitFor(() => expect(dialog.textContent).toContain("Earn cashback"));
    const text = dialog.textContent ?? "";
    if (rate) {
      expect(text).toContain(`Earn cashbackup to${rate}`);
    } else {
      expect(text).not.toContain("up to");
      expect(text).not.toContain("%");
    }
  });
});

// Review of #6300, M1: Go back on the 428 screen asks the gate for the Terms.
// Any other failure shows a toast and raises no screen, so no Go back, no prompt.
describe("CustomerGoLinkScreen > Go back on a Terms-blocked failed link (#3115)", () => {
  const OFFER: GoLinkOfferLike = { _id: "offer-agoda", offer_name: "Agoda", commission_store: 2.947 };
  const GO_BACK = { name: "Go back" };

  async function shopNowWith(outcome: { attributed: false; reason: string }) {
    liveMember.offer = OFFER;
    liveMember.openGoLinkTracked.mockResolvedValue(outcome);
    renderScreen("v2");
    await pasteAndGo(SHOPEE_LINK);
    fireEvent.click(await screen.findByTestId("golink-v2-result-shop-now"));
  }

  beforeEach(() => {
    legalPrompt.request.mockReset().mockReturnValue(1);
    liveMember.openGoLinkTracked.mockReset();
  });

  afterEach(() => {
    cleanup();
    liveMember.offer = null;
  });

  it("given a 428 > when Go back is tapped > then the gate is asked for the Terms once and the wall closes", async () => {
    await shopNowWith({ attributed: false, reason: "terms_required" });
    const goBack = await screen.findByRole("button", GO_BACK);
    expect(legalPrompt.request).not.toHaveBeenCalled(); // the wall never asks by itself
    fireEvent.click(goBack);

    expect(legalPrompt.request).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("button", GO_BACK)).toBeNull());
  });

  it("given a 428 and no gate to answer > when Go back is tapped > then the wall still closes and the existing line says why", async () => {
    legalPrompt.request.mockReturnValue(0);
    await shopNowWith({ attributed: false, reason: "terms_required" });
    fireEvent.click(await screen.findByRole("button", GO_BACK));

    expect(legalPrompt.request).toHaveBeenCalledTimes(1);
    await screen.findByText("We could not open the Terms right now. Please try again in a moment.");
    expect(screen.queryByRole("button", GO_BACK)).toBeNull();
  });

  it("given a 500 > then the existing toast shows, there is no Go back and the gate is never asked", async () => {
    await shopNowWith({ attributed: false, reason: "server_error" });

    await screen.findByText("Cashback tracking could not be activated. Please try again.");
    expect(screen.queryByRole("button", GO_BACK)).toBeNull();
    expect(legalPrompt.request).not.toHaveBeenCalled();
  });
});

/*
 * gogocash-v2's "a maintenance refusal at Shop Now (#3041)" block is left out:
 * it covers a GoLink feature production does not have, not the v2 sheet.
 */
