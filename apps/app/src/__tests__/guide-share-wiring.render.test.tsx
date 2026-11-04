import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Pressable, Text } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Share option A wired in (owner, 2026-10-18; design mix `guideShare`):
 *   - the shop page's Share opens the sheet with the shop's words and the shop
 *     link carrying the member's code;
 *   - the Invite page's sheet trades its lone "Share to" for LINE ·
 *     Messenger · Facebook · More;
 *   - every send of an invite link is recorded under its channel.
 * With the piece off, the shop's Share now really copies the link (it only
 * showed "Copied" before).
 */

const rn = vi.hoisted(() => ({ openURL: vi.fn(async (_url: string) => true), share: vi.fn(async () => ({ action: "sharedAction" })), width: 390 }));
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    Linking: { ...actual.Linking, openURL: rn.openURL },
    Share: { ...actual.Share, share: rn.share },
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: rn.width }),
  };
});
const shares = vi.hoisted(() => ({ report: vi.fn(), track: vi.fn() }));
vi.mock("@mobile/auth/referralShare", () => ({ reportReferralShare: shares.report }));
vi.mock("@mobile/analytics/events", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@mobile/analytics/events");
  return { ...actual, trackReferralLinkShared: shares.track };
});
const clip = vi.hoisted(() => ({ copy: vi.fn(async () => true) }));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: clip.copy }));
const invite = vi.hoisted(() => ({ code: "ABC123" }));
vi.mock("@mobile/auth/useReferralInviteLink", () => ({
  useReferralInviteLink: () => ({
    displayLink: invite.code ? `app.gogocash.co/?ref=${invite.code}` : "",
    inviteUrl: invite.code ? `https://app.gogocash.co/?ref=${invite.code}` : "",
    referralCode: invite.code,
  }),
}));
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }) };
});

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { getMobileEnv } from "@mobile/config/env";
import { useGuideShareSheet } from "@mobile/design/guide/GuideShareSheet";
import { webShopDetailGroceryGalaxy } from "@mobile/design/webDesignParity";
import { CustomerReferralScreen } from "@mobile/screens/CustomerReferralScreen";
import type { ShopDetail } from "@mobile/screens/customerShopDetail/shopDetailModel";
import { useShopShare } from "@mobile/screens/customerShopDetail/useShopShare";

const shop = webShopDetailGroceryGalaxy as unknown as ShopDetail;
const base = getMobileEnv().frontendUrl.replace(/\/+$/, "");

function providers(child: ReturnType<typeof createElement>) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return createElement(QueryClientProvider, { client: queryClient }, createElement(FavoriteBrandsProvider, {}, createElement(ToastProvider, {}, child)));
}

function ShopShareHarness() {
  const share = useShopShare(shop);
  return createElement(
    Text,
    {},
    createElement(Pressable, { accessibilityLabel: "Shop share", accessibilityRole: "button", onPress: share.onShare }),
    share.sheet,
  );
}

function SheetHarness() {
  const sheet = useGuideShareSheet();
  return createElement(
    Text,
    {},
    createElement(Pressable, {
      accessibilityLabel: "Open",
      accessibilityRole: "button",
      onPress: () => sheet.open({ message: "GoGoSpend October", title: "Share this month's summary", url: null }),
    }),
    sheet.sheet,
  );
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideShare";
  invite.code = "ABC123";
  rn.width = 390;
  rn.openURL.mockReset().mockResolvedValue(true);
  rn.share.mockReset().mockResolvedValue({ action: "sharedAction" });
  clip.copy.mockReset().mockResolvedValue(true);
  shares.report.mockReset();
  shares.track.mockReset();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("share sheet from any screen", () => {
  it("open > given a screen that opens it > the sheet shows with its title, and Close puts it away", async () => {
    render(providers(createElement(SheetHarness)));
    expect(screen.queryByTestId("guide-share-sheet")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.getByTestId("guide-share-sheet")).toBeTruthy();
    expect(screen.getByText("Share this month's summary")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByTestId("guide-share-sheet")).toBeNull());
  });
});

describe("shop page share", () => {
  it("sheet > given the piece on > the shop's words and the shop link with the member's code", () => {
    render(providers(createElement(ShopShareHarness)));
    fireEvent.click(screen.getByRole("button", { name: "Shop share" }));
    const sheet = screen.getByTestId("guide-share-sheet");
    expect(within(sheet).getByText("Share this shop")).toBeTruthy();
    expect(within(sheet).getByText("Grocery Galaxy: up to 26.5% cashback with GoGoCash. Shop through my link and get cashback too.")).toBeTruthy();
    expect(within(sheet).getByText(`${base.replace(/^https?:\/\//, "")}/shop/brand-grocery-galaxy-1001?ref=ABC123`)).toBeTruthy();
  });

  it("send > given LINE > LINE opens with the shop link, recorded as a line send from the shop", async () => {
    render(providers(createElement(ShopShareHarness)));
    fireEvent.click(screen.getByRole("button", { name: "Shop share" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Share to LINE" }));
    });
    expect(rn.openURL.mock.calls[0]?.[0]).toContain(encodeURIComponent(`${base}/shop/brand-grocery-galaxy-1001?ref=ABC123`));
    expect(shares.report).toHaveBeenCalledWith({ channel: "line" });
    expect(shares.track).toHaveBeenCalledWith(null, { shareChannel: "line", sourceSection: "shop" });
  });

  it("guest > given no code > the plain shop link, and nothing recorded as a referral send", async () => {
    invite.code = "";
    render(providers(createElement(ShopShareHarness)));
    fireEvent.click(screen.getByRole("button", { name: "Shop share" }));
    expect(screen.getByText(`${base.replace(/^https?:\/\//, "")}/shop/brand-grocery-galaxy-1001`)).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Share to LINE" }));
    });
    expect(shares.report).not.toHaveBeenCalled();
  });

  it("piece off > given Share > the link is really copied now, then Copied to clipboard", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    render(providers(createElement(ShopShareHarness)));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Shop share" }));
    });
    expect(clip.copy).toHaveBeenCalledWith(`${base}/shop/brand-grocery-galaxy-1001?ref=ABC123`);
    expect(await screen.findByText("Copied to clipboard")).toBeTruthy();
    expect(screen.queryByTestId("guide-share-sheet")).toBeNull();
  });
});

describe("Invite page share", () => {
  it("channels > given the piece on > the invite sheet offers LINE, Facebook and More instead of a lone Share to", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "guideInvite,guideShare";
    render(providers(createElement(CustomerReferralScreen)));
    fireEvent.click(screen.getByRole("button", { name: "Invite friends" }));
    const sheet = screen.getByTestId("invite-guide-share");
    expect(within(sheet).queryByRole("button", { name: "Share to" })).toBeNull();
    expect(within(sheet).getByRole("button", { name: "Share to LINE" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "Share to Facebook" })).toBeTruthy();
    expect(within(sheet).getByRole("button", { name: "More apps" })).toBeTruthy();
    // The sheet already copies the code and the link; no second Copy button.
    expect(within(sheet).queryByRole("button", { name: "Copy link" })).toBeNull();
  });

  it("send > given LINE > the invite words and link go to LINE, recorded as a line send from the referral page", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "guideInvite,guideShare";
    render(providers(createElement(CustomerReferralScreen)));
    fireEvent.click(screen.getByRole("button", { name: "Invite friends" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Share to LINE" }));
    });
    const opened = String(rn.openURL.mock.calls[0]?.[0] ?? "");
    expect(opened.startsWith("https://line.me/R/share?text=")).toBe(true);
    expect(decodeURIComponent(opened)).toContain("Join me on GoGoCash");
    expect(shares.report).toHaveBeenCalledWith({ channel: "line" });
    expect(shares.track).toHaveBeenCalledWith(null, { shareChannel: "line", sourceSection: "referral" });
  });

  it("piece off > given the invite sheet > today's Share to stays", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "guideInvite";
    render(providers(createElement(CustomerReferralScreen)));
    fireEvent.click(screen.getByRole("button", { name: "Invite friends" }));
    expect(screen.getByRole("button", { name: "Share to" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Share to LINE" })).toBeNull();
  });
});

describe("GoGoSpend summary share", () => {
  // The pie share only unlocks after 20 imports, so the screen is pinned at its
  // source: with the piece on, the month's words go through the sheet with no
  // link (LINE, Copy, More), and the sheet is mounted on the screen.
  const spendSource = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../screens/CustomerSpendScreen.tsx"), "utf8");

  it("piece on > the month's words open the share sheet, words only", () => {
    expect(spendSource).toContain('isDesignMixOn("guideShare")');
    expect(spendSource).toContain("openSummaryShare({ message: messageText, title: tc(GUIDE_SHARE_COPY.spendTitle), url: null })");
    expect(spendSource).toContain("{summaryShare.sheet}");
  });

  it("piece off > the phone's sheet opens as today, LINE if it fails", () => {
    expect(spendSource).toContain("await Share.share({ message: messageText })");
    expect(spendSource).toContain("https://line.me/R/share?text=");
  });
});
