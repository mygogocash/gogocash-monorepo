import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * FAQs, design A wired to the real /faqs screen (owner, 2026-10-15: "A > apply
 * without showing me"). Today's questions, links and chat destinations are reused
 * as they are; only the page changes. The mix off, or a wide screen, keeps today's
 * page.
 */
const state = vi.hoisted(() => ({
  back: vi.fn(),
  canGoBack: true,
  params: {} as Record<string, string | undefined>,
  push: vi.fn(),
  replace: vi.fn(),
  supportChat: "hidden" as "live" | "hidden",
  variant: "legacy" as "v2" | "legacy",
  width: 393,
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 852, scale: 1, width: state.width }),
  };
});

vi.mock("expo-router", () => ({
  Link: ({ children }: { children?: ReactNode }) => createElement("a", {}, children),
  useLocalSearchParams: () => state.params,
  usePathname: () => "/faqs",
  useRouter: () => ({
    back: state.back,
    canGoBack: () => state.canGoBack,
    navigate: state.push,
    push: state.push,
    replace: state.replace,
    setParams: vi.fn(),
  }),
}));

vi.mock("@mobile/navigation/CustomerShellProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/navigation/CustomerShellProvider")>()),
  useCustomerShellVariant: () => state.variant,
}));

vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  return {
    ...actual,
    useSessionAppChrome: () => {
      const chrome = actual.useSessionAppChrome();
      return { ...chrome, features: { ...chrome.features, support_chat: state.supportChat } };
    },
  };
});

vi.mock("@mobile/components/openExternalUrl", () => ({ openExternalUrl: vi.fn() }));

vi.mock("@mobile/components/LearnCenterViewer", () => ({
  LearnCenterViewer: ({ url }: { url: string }) => createElement("div", { "data-testid": "learn-center", "data-url": url }),
}));

import { ToastProvider } from "@mobile/components/Toast";
import { openExternalUrl } from "@mobile/components/openExternalUrl";
import { learnCenterGuideLinks } from "@mobile/design/webDesignParity";
import { ORDER_ID_CLAIM_ROUTE } from "@mobile/features/orderIdClaim";
import { CustomerFaqsScreen } from "@mobile/screens/CustomerFaqsScreen";

function renderScreen() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(createElement(QueryClientProvider, { client }, createElement(ToastProvider, null, createElement(CustomerFaqsScreen))));
}

beforeEach(() => {
  state.back.mockReset();
  state.push.mockReset();
  state.replace.mockReset();
  state.canGoBack = true;
  state.params = {};
  state.supportChat = "hidden";
  state.variant = "legacy";
  state.width = 393;
  vi.mocked(openExternalUrl).mockReset();
  vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "guideFaqs");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("FAQs · the picked page on the real screen", () => {
  it("page > given the mix on a phone > shows the new page instead of today's", () => {
    renderScreen();
    expect(screen.getByTestId("faqs-guide")).toBeTruthy();
    expect(screen.queryByTestId("faq-group-cashback")).toBeNull();
  });

  it("page > given the mix off > keeps today's page", () => {
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "");
    renderScreen();
    expect(screen.queryByTestId("faqs-guide")).toBeNull();
    expect(screen.getByTestId("faq-group-cashback")).toBeTruthy();
  });

  it("page > given a wide screen > keeps today's page", () => {
    state.width = 1280;
    renderScreen();
    expect(screen.queryByTestId("faqs-guide")).toBeNull();
  });

  it("topics > given a link to one group (?section=) > the page opens on that topic", () => {
    state.params = { section: "referral" };
    renderScreen();
    expect(screen.getByRole("heading", { name: "Invite friends" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "GoGoPass membership" })).toBeNull();
  });

  it("back > given a page behind it > returns there, as today's page does", () => {
    renderScreen();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(state.back).toHaveBeenCalledTimes(1);
  });

  it("back > given nothing behind it > Profile, as today's page does", () => {
    state.canGoBack = false;
    renderScreen();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(state.replace).toHaveBeenCalledWith("/profile");
  });

  it("other pages > each row opens what today's picture card opens", () => {
    renderScreen();
    fireEvent.click(screen.getByRole("button", { name: "Report a missing order" }));
    expect(state.push).toHaveBeenLastCalledWith(ORDER_ID_CLAIM_ROUTE);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    expect(state.push).toHaveBeenLastCalledWith("/withdraw");
    fireEvent.click(screen.getByRole("button", { name: "Terms of Service" }));
    expect(state.push).toHaveBeenLastCalledWith("/terms-of-service");
  });

  it("other pages > How to get cashback opens the Learn Center article inside the app", () => {
    renderScreen();
    fireEvent.click(screen.getByRole("button", { name: "How to get cashback" }));
    expect(screen.getByTestId("learn-center").getAttribute("data-url")).toBe(learnCenterGuideLinks.shopping);
    expect(state.push).not.toHaveBeenCalled();
  });

  it("chat > given in-app chat off > LINE OA", () => {
    renderScreen();
    fireEvent.click(screen.getByRole("link", { name: "Chat with us on LINE" }));
    expect(openExternalUrl).toHaveBeenCalledWith("https://lin.ee/7om5sAr");
  });

  it("chat > given in-app chat on (v2 shell, the flag, the market) > the chat in the app, as today's footer", () => {
    state.variant = "v2";
    state.supportChat = "live";
    vi.stubEnv("EXPO_PUBLIC_ENABLE_SUPPORT_CHAT", "1");
    renderScreen();
    fireEvent.click(screen.getByRole("button", { name: "Chat with us" }));
    expect(state.push).toHaveBeenCalledWith("/wallet/support?src=faqs_footer");
    expect(openExternalUrl).not.toHaveBeenCalled();
  });
});
