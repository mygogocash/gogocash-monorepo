import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * FAQs across the desktop line (1024): slice 1.4, item 20. Below the line, with the
 * guideFaqs design mix on, /faqs is the drawn guide; from 1024 up it is today's page. The
 * screen returns one or the other, so a crossing unmounts the layout it leaves. Each
 * layout's place (the guide's search, open questions and topic, today's open questions)
 * is the screen's now, so a fold, an unfold or a rotation keeps it. A kept topic whose group
 * the market has hidden since falls back, so the guide never selects a button it does not draw.
 */
const state = vi.hoisted(() => ({
  params: {} as Record<string, string | undefined>,
  referral: "live" as "hidden" | "live",
  width: 390,
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({
      fontScale: 1,
      height: 852,
      scale: 1,
      width: state.width,
    }),
  };
});

vi.mock("expo-router", () => ({
  Link: ({ children }: { children?: ReactNode }) =>
    createElement("a", {}, children),
  useLocalSearchParams: () => state.params,
  usePathname: () => "/faqs",
  useRouter: () => ({
    back: vi.fn(),
    canGoBack: () => true,
    navigate: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    setParams: vi.fn(),
  }),
}));

vi.mock("@mobile/components/openExternalUrl", () => ({
  openExternalUrl: vi.fn(),
}));

// The market's referral switch, so a case can hide the Invite friends group.
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  return {
    ...actual,
    useSessionAppChrome: () => {
      const chrome = actual.useSessionAppChrome();
      return {
        ...chrome,
        features: { ...chrome.features, referral: state.referral },
      };
    },
  };
});

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerFaqsScreen } from "@mobile/screens/CustomerFaqsScreen";

/** Redraws the screen after each width change, as a fold or a rotation does. */
function drawFaqs(width: number) {
  state.width = width;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const tree = () =>
    createElement(
      QueryClientProvider,
      { client },
      createElement(ToastProvider, null, createElement(CustomerFaqsScreen)),
    );
  const view = render(tree());
  const redraw = () => act(() => view.rerender(tree()));
  return {
    redraw,
    resizeTo(next: number) {
      state.width = next;
      redraw();
    },
  };
}

const searchBox = () =>
  screen.getByPlaceholderText("Search questions") as HTMLInputElement;
const expanded = (element: HTMLElement) =>
  element.getAttribute("aria-expanded");
const selected = (topic: string) =>
  screen.getByRole("button", { name: topic }).getAttribute("aria-selected");
const todaysQuestion = (group: string, index: number) =>
  within(screen.getByTestId(`faq-group-${group}`)).getByTestId(
    `faq-question-${index}`,
  );

beforeEach(() => {
  state.params = {};
  state.referral = "live";
  state.width = 390;
  vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "guideFaqs");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("FAQs across the desktop line (1024)", () => {
  it("guide > words typed and a question opened at 390, then 1280 wide and back > both are still there", () => {
    const page = drawFaqs(390);
    fireEvent.change(searchBox(), { target: { value: "What is GoGoCash" } });
    fireEvent.click(screen.getByRole("button", { name: "What is GoGoCash?" }));
    expect(
      expanded(screen.getByRole("button", { name: "What is GoGoCash?" })),
    ).toBe("true");

    page.resizeTo(1280);
    expect(screen.queryByTestId("faqs-guide")).toBeNull();

    page.resizeTo(390);
    expect(searchBox().value).toBe("What is GoGoCash");
    expect(
      expanded(screen.getByRole("button", { name: "What is GoGoCash?" })),
    ).toBe("true");
  });

  it("guide > a topic picked at 390, then 1280 wide and back > the topic is still picked", () => {
    const page = drawFaqs(390);
    fireEvent.click(screen.getByRole("button", { name: "GoGoPass" }));

    page.resizeTo(1280);
    page.resizeTo(390);
    expect(
      screen
        .getByRole("button", { name: "GoGoPass" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      screen.getByRole("heading", { name: "GoGoPass membership" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Earning cashback" }),
    ).toBeNull();
  });

  it("guide > a link to one group (?section=) after the pick > the guide opens on that group's topic, as today", () => {
    const page = drawFaqs(390);
    fireEvent.click(screen.getByRole("button", { name: "GoGoPass" }));

    page.resizeTo(1280);
    state.params = { section: "referral" };
    page.resizeTo(1280);
    page.resizeTo(390);
    expect(
      screen.getByRole("heading", { name: "Invite friends" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "GoGoPass membership" }),
    ).toBeNull();
  });

  it("today's page > a question opened at 1280, then 390 wide and back > the same questions are open", () => {
    const page = drawFaqs(1280);
    fireEvent.click(todaysQuestion("cashback", 1));
    expect(expanded(todaysQuestion("cashback", 1))).toBe("true");
    expect(expanded(todaysQuestion("cashback", 0))).toBe("false");

    page.resizeTo(390);
    expect(screen.getByTestId("faqs-guide")).toBeTruthy();

    page.resizeTo(1280);
    expect(expanded(todaysQuestion("cashback", 1))).toBe("true");
    expect(expanded(todaysQuestion("cashback", 0))).toBe("false");
    expect(expanded(todaysQuestion("referral", 0))).toBe("true");
  });

  it("guide > Invite friends picked after a link to GoGoPass, 1280 wide, referral hidden there, then 390 > the guide opens on GoGoPass, the topic it opened on", () => {
    state.params = { section: "membership" };
    const page = drawFaqs(390);
    fireEvent.click(screen.getByRole("button", { name: "Invite friends" }));
    expect(selected("Invite friends")).toBe("true");

    page.resizeTo(1280);
    state.referral = "hidden";
    page.resizeTo(1280);
    page.resizeTo(390);
    expect(screen.queryByRole("button", { name: "Invite friends" })).toBeNull();
    expect(selected("GoGoPass")).toBe("true");
    expect(
      screen.getByRole("heading", { name: "GoGoPass membership" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("heading", { name: "Earning cashback" }),
    ).toBeNull();
  });

  it("guide > a link to Invite friends, then referral hidden while the page is open > the guide falls back to All", () => {
    state.params = { section: "referral" };
    const page = drawFaqs(390);
    expect(selected("Invite friends")).toBe("true");

    state.referral = "hidden";
    page.redraw();
    expect(screen.queryByRole("button", { name: "Invite friends" })).toBeNull();
    expect(selected("All")).toBe("true");
    expect(
      screen.getByRole("heading", { name: "Earning cashback" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "GoGoPass membership" }),
    ).toBeTruthy();
  });
});
