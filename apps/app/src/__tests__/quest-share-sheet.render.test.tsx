import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * GoGoQuest's share sheet (owner picked C and E, 2026-10-18; design mix
 * `guideShare`). One switch between "Invite a friend" (what each side gets,
 * the /i/<CODE> link, this round's invites) and "Share this quest" (the quest
 * card, the /q/<id> link, an opt-in rank). Header Share opens it on the quest,
 * the invite card's Share link on the invite. Guests still go to sign-in.
 */

const rn = vi.hoisted(() => ({ openURL: vi.fn(async (_url: string) => true), share: vi.fn(async (_content: { message: string }) => ({ action: "sharedAction" })) }));
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    Linking: { ...actual.Linking, openURL: rn.openURL },
    Share: { ...actual.Share, share: rn.share },
    useWindowDimensions: () => ({ fontScale: 1, height: 812, scale: 2, width: 375 }),
  };
});
const shares = vi.hoisted(() => ({ report: vi.fn(), track: vi.fn() }));
vi.mock("@mobile/auth/referralShare", () => ({ reportReferralShare: shares.report }));
vi.mock("@mobile/analytics/events", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@mobile/analytics/events");
  return { ...actual, trackReferralLinkShared: shares.track };
});
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: vi.fn(async () => true) }));
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-constants", () => ({
  default: { expoConfig: { android: { versionCode: 1 }, ios: { buildNumber: "1" }, version: "1.0.0" } },
}));
vi.mock("@mobile/api/questTaskAnalytics", () => ({ recordQuestTaskActivity: vi.fn().mockResolvedValue(true) }));

import { ToastProvider } from "@mobile/components/Toast";
import { getMobileEnv } from "@mobile/config/env";
import { QuestShareSheet } from "@mobile/screens/guide/quest/QuestShareSheet";
import type { QuestRoundFriend } from "@mobile/screens/guide/quest/questShareModel";

const { CustomerQuestScreen } = await import("@mobile/screens/CustomerQuestScreen");

const base = getMobileEnv().frontendUrl.replace(/\/+$/, "");
const shown = (url: string) => url.replace(/^https?:\/\//, "");
const INVITE = "https://app.gogocash.co/?ref=ABC123";
const FRIENDS: QuestRoundFriend[] = [
  { key: "a", name: "A***", step: "shopped" },
  { key: "b", name: "***b2b2", step: "joined" },
];

function renderSheet(props: Partial<Parameters<typeof QuestShareSheet>[0]> = {}) {
  return render(
    createElement(QuestShareSheet, {
      endLabel: "Oct 31",
      friends: FRIENDS,
      initialMode: "invite",
      invitePoints: 50,
      inviteUrl: INVITE,
      onClose: vi.fn(),
      platformOs: "ios",
      questId: "q1",
      rank: "8",
      ...props,
    }),
  );
}

const tab = (name: string) => within(screen.getByTestId("quest-share-sheet")).getByRole("tab", { name });

beforeEach(() => {
  rn.openURL.mockReset().mockResolvedValue(true);
  rn.share.mockReset().mockResolvedValue({ action: "sharedAction" });
  shares.report.mockReset();
  shares.track.mockReset();
});

describe("Quest share sheet · invite a friend (C)", () => {
  it("invite > given the quest pays 50 a friend > both sides, the friend's message and the short /i/ link", () => {
    renderSheet();
    expect(tab("Invite a friend").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("You get +50 points · your friend gets the full cashback")).toBeTruthy();
    expect(screen.getByText("Join me on GoGoCash and get the full cashback when you shop online. Sign up with my link:")).toBeTruthy();
    expect(screen.getByText(shown(`${base}/i/ABC123`))).toBeTruthy();
  });

  it("invite > given a quest that pays nothing for invites > no points promised, only the friend's side", () => {
    renderSheet({ invitePoints: null });
    expect(screen.getByText("Your friend gets the full cashback")).toBeTruthy();
    expect(screen.queryByText(/\+50 points/)).toBeNull();
  });

  it("round > given this round's invites > how many, each friend masked with Joined or Shopped", () => {
    renderSheet();
    const round = screen.getByTestId("quest-share-round");
    expect(within(round).getByText("Invited this round")).toBeTruthy();
    expect(within(round).getByTestId("quest-share-round-count").textContent).toBe("2");
    expect(within(round).getByText("A***")).toBeTruthy();
    expect(within(round).getByText("Shopped")).toBeTruthy();
    expect(within(round).getByText("***b2b2")).toBeTruthy();
    expect(within(round).getByText("Joined")).toBeTruthy();
  });

  it("round > given none yet > says the first invite counts; given no list (loading) > no tracker", () => {
    const { unmount } = renderSheet({ friends: [] });
    expect(screen.getByText("No one yet this round. Your first invite counts.")).toBeTruthy();
    unmount();
    renderSheet({ friends: null });
    expect(screen.queryByTestId("quest-share-round")).toBeNull();
  });

  it("send > given LINE > the invite words and /i/ link go to LINE, recorded as a quest invite", async () => {
    renderSheet();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Share to LINE" }));
    });
    expect(decodeURIComponent(String(rn.openURL.mock.calls[0]?.[0]))).toContain(`${base}/i/ABC123`);
    expect(shares.report).toHaveBeenCalledWith({ channel: "line" });
    expect(shares.track).toHaveBeenCalledWith(null, { shareChannel: "line", sourceSection: "quest_invite" });
  });
});

describe("Quest share sheet · share this quest (E)", () => {
  it("switch > given Share this quest > the quest card with its end date, the /q/ link with my invite, no tracker", () => {
    renderSheet();
    fireEvent.click(tab("Share this quest"));
    expect(tab("Share this quest").getAttribute("aria-selected")).toBe("true");
    const card = screen.getByTestId("quest-share-card");
    expect(within(card).getByText("Shop & Get Bonus")).toBeTruthy();
    expect(within(card).getByText("Round ends Oct 31")).toBeTruthy();
    expect(screen.getByText(shown(`${base}/q/q1?ref=ABC123`))).toBeTruthy();
    expect(screen.queryByTestId("quest-share-round")).toBeNull();
  });

  it("rank > given the chip untouched > the rank stays out; turned on > the card and the words carry it", () => {
    renderSheet({ initialMode: "quest" });
    const chip = screen.getByRole("checkbox", { name: "Add my rank" });
    expect(chip.getAttribute("aria-checked")).toBe("false");
    expect(screen.queryByText(/I'm #8/)).toBeNull();
    expect(within(screen.getByTestId("quest-share-card")).queryByText("#8")).toBeNull();
    fireEvent.click(chip);
    expect(screen.getByRole("checkbox", { name: "Add my rank" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(/Round ends Oct 31\. I'm #8 right now\.$/)).toBeTruthy();
    expect(within(screen.getByTestId("quest-share-card")).getByText("#8")).toBeTruthy();
  });

  it("rank > given no rank of my own > no chip offered", () => {
    renderSheet({ initialMode: "quest", rank: null });
    expect(screen.queryByRole("checkbox", { name: "Add my rank" })).toBeNull();
  });

  it("send > given More with my rank on > the phone's sheet gets the words, the rank and the /q/ link, recorded as a quest share", async () => {
    renderSheet({ initialMode: "quest" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Add my rank" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "More apps" }));
    });
    const message = String(rn.share.mock.calls[0]?.[0]?.message);
    expect(message).toContain("I'm #8 right now.");
    expect(message).toContain(`${base}/q/q1?ref=ABC123`);
    expect(shares.report).toHaveBeenCalledWith({ channel: "more" });
    expect(shares.track).toHaveBeenCalledWith(null, { shareChannel: "more", sourceSection: "quest_share" });
  });
});

describe("Quest page · where the sheet opens (preview build)", () => {
  function renderQuest() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, {}, createElement(CustomerQuestScreen, { history: false }))));
  }

  afterEach(() => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
  });

  it("header Share > given the piece on > the sheet opens on Share this quest, with my rank to add", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideQuest,guideShare";
    renderQuest();
    fireEvent.click(await screen.findByRole("button", { name: "Share" }));
    expect(tab("Share this quest").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("checkbox", { name: "Add my rank" })).toBeTruthy();
    expect(rn.share).not.toHaveBeenCalled();
  });

  it("invite card > given Share link with the piece on > the sheet opens on Invite a friend, with this round's invites", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideQuest,guideShare";
    renderQuest();
    fireEvent.click(await screen.findByRole("tab", { name: "Tasks" }));
    fireEvent.click(await screen.findByRole("button", { name: "Share link" }));
    expect(tab("Invite a friend").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("You get +50 points · your friend gets the full cashback")).toBeTruthy();
    expect(within(screen.getByTestId("quest-share-round")).getByText("A***")).toBeTruthy();
  });

  it("header Share > given the piece off > the phone's sheet gets the invite link, as today", async () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideQuest";
    renderQuest();
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Share" }));
    });
    expect(screen.queryByTestId("quest-share-sheet")).toBeNull();
    expect(rn.share).toHaveBeenCalledTimes(1);
  });
});
