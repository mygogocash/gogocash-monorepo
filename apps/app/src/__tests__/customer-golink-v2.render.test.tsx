import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

import { ToastProvider } from "@mobile/components/Toast";
import { webGoLinkFeature } from "@mobile/design/webDesignParity";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { CustomerGoLinkScreen } from "@mobile/screens/CustomerGoLinkScreen";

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
