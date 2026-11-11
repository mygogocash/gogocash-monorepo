import { createElement } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * Invite friends, from the owner's own draft (canvas "GGC ชวนเพื่อน", boards
 * InvMy1–5, approved 2026-10-14): a green band into a white sheet, two tabs,
 * the reward card whose button opens the QR pop-up, four rows that open the
 * how-to and FAQ pop-ups, the missing-friend claim and the invite-code entry;
 * the friends tab keeps today's chips and rows.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// #6058: the moment each pick plays (pinned at the end of the file).
const playHaptic = vi.hoisted(() => vi.fn());
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic }));

// The icon stub drops colour and size; these write them onto the element.
vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const { View } = await import("react-native");
  const probe = (name: string) => (props: { color?: string; size?: number }) =>
    createElement(View as never, { dataSet: { color: props.color, size: String(props.size) }, testID: `icon-${name}` });
  return { ...actual, DotsThree: probe("dots"), DownloadSimple: probe("download"), Gift: probe("gift"), HelpCircle: probe("help") };
});

// Status-bar inset (default 0, the render stub's value); the top-inset case sets a
// 59pt Dynamic Island. Design-mix pages draw edge to edge, so the page top owns it.
const topInset = vi.hoisted(() => ({ top: 0 }));
vi.mock("react-native-safe-area-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-safe-area-context")>();
  return { ...actual, useSafeAreaInsets: () => ({ bottom: 0, left: 0, right: 0, top: topInset.top }) };
});

import type { ReferralInviteRow } from "@mobile/api/referralMapper";
import { GUIDE } from "@mobile/design/guide/guideTokens";
import { InviteGuide, type InviteCodeEntry, type InviteGuideProps } from "@mobile/screens/guide/invite/InviteGuide";
import { holdAnimationCallbacks } from "@mobile/test-support/reanimatedStub";

/** Icons on a mint disc take the Home menu icons' green (owner, 2026-10-15). */
const HOME_ICON_GREEN = "#00AA80";
/** Hex → the channel list a computed colour reports (react-native-web writes rgb() or rgba(…, 1.00)). */
const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`;
};
const channels = (css: string) => (css.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => String(Math.round(Number(v)))).join(",");

function friend(user: string, category: "account" | "shop", bonusConversionCount = 0, bonusEarned = 0): ReferralInviteRow {
  return { bonusConversionCount, bonusCurrency: "", bonusEarned, category, date: "7/12/2026", point: "", status: "Success", user };
}

const FAQS = [
  { answer: "Your cash bonus arrives after your friend's cashback is approved.", question: "When do I get paid?" },
  { answer: "The cash bonus has no deadline.", question: "How long does my friend have to shop?" },
];

function codeEntry(overrides: Partial<InviteCodeEntry> = {}): InviteCodeEntry {
  return {
    canConfirm: false,
    confirm: vi.fn(),
    done: false,
    feedback: null,
    hidden: false,
    hydrated: true,
    inviterName: null,
    lookup: "idle",
    onChangeText: vi.fn(),
    skip: vi.fn(),
    submitting: false,
    typed: "",
    ...overrides,
  };
}

function baseProps(): InviteGuideProps {
  return {
    adminLine: null,
    code: "K7M2QX",
    faqItems: FAQS,
    friends: [friend("***????", "account")],
    friendsState: null,
    inviteCode: codeEntry(),
    inviteUrl: "https://app.gogocash.co/?ref=K7M2QX",
    onBack: vi.fn(),
    onCopyCode: vi.fn().mockResolvedValue(true),
    onCopyLink: vi.fn().mockResolvedValue(true),
    onMissingFriend: vi.fn(),
    onSaveQr: vi.fn(),
    onShare: vi.fn().mockResolvedValue("shared"),
    percent: 15,
  };
}

function renderInvite(overrides: Partial<InviteGuideProps> = {}) {
  const value: InviteGuideProps = { ...baseProps(), ...overrides };
  render(createElement(InviteGuide, value));
  return value;
}

describe("Invite friends · your draft · invite tab", () => {
  it("page > given the invite tab > shows the band, the tabs, the bonus row, the invite card and the four rows as drawn", () => {
    const value = renderInvite();
    expect(screen.getByRole("heading", { name: "Invite your Friends" })).toBeTruthy();
    expect(screen.getByText("Invite friends, earn a bonus")).toBeTruthy();
    expect(screen.getByText("Every invite is a win-win")).toBeTruthy();
    expect(screen.getByText("Friends shop and get cashback, you get a bonus")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Invite friends", selected: true })).toBeTruthy();
    // The tab carries no count (owner, 2026-10-15); the bonus row and the invite card as re-briefed.
    expect(screen.getByRole("tab", { name: "My friends", selected: false })).toBeTruthy();
    expect(screen.getByText("Friends shop, you get a 15% bonus")).toBeTruthy();
    expect(screen.getByText("from your friend's cashback, on their first 10 approved orders")).toBeTruthy();
    expect(screen.getByText("Invite friends, get a bonus")).toBeTruthy();
    expect(screen.getByText("Your friend gets the full cashback, GGC pays the bonus")).toBeTruthy();
    expect(screen.queryByText(/Friends invited/)).toBeNull();
    expect(screen.getByRole("button", { name: "Invite friends" })).toBeTruthy();
    for (const row of ["Easy ways to invite", "FAQs", "Report a missing friend", "Have an invite code?"]) {
      expect(screen.getByRole("button", { name: new RegExp(row.replace("?", "\\?")) })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(value.onBack).toHaveBeenCalledTimes(1);
  });

  it("bonus > given the % badge > it sits on the Tint disc like the gift row (owner, 2026-10-18)", () => {
    renderInvite();
    const hex = GUIDE.tint.replace("#", "");
    const [r, gr, b] = [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16));
    expect(getComputedStyle(screen.getByTestId("invite-bonus-badge")).backgroundColor).toBe(`rgba(${r}, ${gr}, ${b}, 1.00)`);
  });

  it("bonus > given the admin's own line > it replaces the line that explains the percent", () => {
    renderInvite({ adminLine: "of every friend's cashback, always" });
    expect(screen.getByText("of every friend's cashback, always")).toBeTruthy();
    expect(screen.queryByText("from your friend's cashback, on their first 10 approved orders")).toBeNull();
  });

  it("bonus > given no payable percent > no bonus row and no bonus card, the button stays", () => {
    renderInvite({ percent: null });
    expect(screen.queryByText(/Friends shop, you get/)).toBeNull();
    expect(screen.queryByText("Invite friends, get a bonus")).toBeNull();
    expect(screen.getByRole("button", { name: "Invite friends" })).toBeTruthy();
  });

  it("bonus > given no friends yet > the bonus row still shows, and the tab carries no count", () => {
    renderInvite({ friends: [] });
    expect(screen.getByText("Friends shop, you get a 15% bonus")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "My friends" })).toBeTruthy();
  });

  it("tab > given friends > the tab still carries no count", () => {
    renderInvite({ friends: [friend("Ann", "account"), friend("Bo", "shop")] });
    expect(screen.getByRole("tab", { name: "My friends" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /·/ })).toBeNull();
  });

  it("missing friend > given a tap on its row > opens today's claim", () => {
    const value = renderInvite();
    fireEvent.click(screen.getByRole("button", { name: /Report a missing friend/ }));
    expect(value.onMissingFriend).toHaveBeenCalledTimes(1);
  });

  it("invite code > given the question is closed > the row is gone", () => {
    renderInvite({ inviteCode: null });
    expect(screen.queryByRole("button", { name: /Have an invite code\?/ })).toBeNull();
  });

  it("gift disc > given the bonus card > its gift on the mint disc is the Home menu icon green (owner, 2026-10-15)", () => {
    renderInvite();
    const gift = screen.getAllByTestId("icon-gift").find((icon) => icon.getAttribute("data-size") === "24");
    expect(gift?.getAttribute("data-color")).toBe(HOME_ICON_GREEN);
  });

  it("rows > given the FAQs row's marker > then the icon is ink like its words (owner: icon and label one colour, 2026-10-15)", () => {
    renderInvite();
    const row = screen.getByRole("button", { name: /FAQs/ });
    expect(within(row).getByTestId("icon-help").getAttribute("data-color")).toBe("#1F2421");
  });
});

describe("Invite friends · your draft · QR pop-up", () => {
  it("share > given a tap on Invite friends > opens the QR with the code, the link and two actions", () => {
    renderInvite();
    fireEvent.click(screen.getByRole("button", { name: "Invite friends" }));
    const sheet = within(screen.getByTestId("invite-guide-share"));
    expect(sheet.getByRole("heading", { name: "Invite friends" })).toBeTruthy();
    expect(sheet.getByRole("img", { name: "QR code for your invite link" })).toBeTruthy();
    expect(sheet.getByText("Your invite code")).toBeTruthy();
    expect(sheet.getByText("K7M2QX")).toBeTruthy();
    expect(sheet.getByText("Your invite link")).toBeTruthy();
    expect(sheet.getByText("app.gogocash.co/?ref=K7M2QX")).toBeTruthy();
    expect(sheet.getByRole("button", { name: "Save QR" })).toBeTruthy();
    expect(sheet.getByRole("button", { name: "Share to" })).toBeTruthy();
  });

  it("round actions > given the pop-up > Save QR and Share to sit on mint discs in the Home menu icon green (owner, 2026-10-15)", () => {
    renderInvite();
    fireEvent.click(screen.getByRole("button", { name: "Invite friends" }));
    const sheet = within(screen.getByTestId("invite-guide-share"));
    expect(within(sheet.getByRole("button", { name: "Save QR" })).getByTestId("icon-download").getAttribute("data-color")).toBe(HOME_ICON_GREEN);
    expect(within(sheet.getByRole("button", { name: "Share to" })).getByTestId("icon-dots").getAttribute("data-color")).toBe(HOME_ICON_GREEN);
  });

  it("copy > given a tap on either copy button > copies it and says Copied", async () => {
    const value = renderInvite();
    fireEvent.click(screen.getByRole("button", { name: "Invite friends" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy your invite code" }));
    expect(value.onCopyCode).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Copied to clipboard")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy your invite link" }));
    expect(value.onCopyLink).toHaveBeenCalledTimes(1);
  });

  it("save > given a phone without the saving parts > shows only Share to", () => {
    renderInvite({ onSaveQr: undefined });
    fireEvent.click(screen.getByRole("button", { name: "Invite friends" }));
    expect(screen.queryByRole("button", { name: "Save QR" })).toBeNull();
    expect(screen.getByRole("button", { name: "Share to" })).toBeTruthy();
  });

  it("save > given the web > saves the picture", () => {
    const value = renderInvite();
    fireEvent.click(screen.getByRole("button", { name: "Invite friends" }));
    fireEvent.click(screen.getByRole("button", { name: "Save QR" }));
    expect(value.onSaveQr).toHaveBeenCalledTimes(1);
  });

  it("share to > given a browser with no share menu > the link is copied and it says so", async () => {
    const value = renderInvite({ onShare: vi.fn().mockResolvedValue("copied") });
    fireEvent.click(screen.getByRole("button", { name: "Invite friends" }));
    fireEvent.click(screen.getByRole("button", { name: "Share to" }));
    expect(value.onShare).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("Copied to clipboard")).toBeTruthy();
  });

  it("close > given the close button > the pop-up goes", () => {
    renderInvite();
    fireEvent.click(screen.getByRole("button", { name: "Invite friends" }));
    fireEvent.click(within(screen.getByTestId("invite-guide-share")).getByRole("button", { name: "Close" }));
    expect(screen.queryByTestId("invite-guide-share")).toBeNull();
  });
});

describe("Invite friends · your draft · how-to and FAQ pop-ups", () => {
  it("how-to > given a tap on its row > opens the three steps with the live percent, Understood closes it", () => {
    renderInvite();
    fireEvent.click(screen.getByRole("button", { name: /Easy ways to invite/ }));
    const sheet = within(screen.getByTestId("invite-guide-steps"));
    expect(sheet.getByRole("heading", { name: "Easy ways to invite" })).toBeTruthy();
    expect(sheet.getByText("Share your link or code with friends")).toBeTruthy();
    expect(sheet.getByText("Your friend signs up and shops through GoGoCash")).toBeTruthy();
    expect(sheet.getByText("You get 15% of your friend's cashback")).toBeTruthy();
    expect(sheet.getByText("Counts each friend's first 10 approved orders, paid to your wallet once the shop confirms")).toBeTruthy();
    fireEvent.click(sheet.getByRole("button", { name: "Understood" }));
    expect(screen.queryByTestId("invite-guide-steps")).toBeNull();
  });

  it("faq > given a tap on its row > opens today's questions with the first one open", () => {
    renderInvite();
    fireEvent.click(screen.getByRole("button", { name: /FAQs/ }));
    const sheet = within(screen.getByTestId("invite-guide-faq"));
    expect(sheet.getByRole("heading", { name: "FAQs" })).toBeTruthy();
    expect(sheet.getByText(FAQS[0].answer)).toBeTruthy();
    expect(sheet.queryByText(FAQS[1].answer)).toBeNull();
    fireEvent.click(sheet.getByRole("button", { name: FAQS[1].question }));
    expect(sheet.getByText(FAQS[1].answer)).toBeTruthy();
  });

  it("faq > given another question is tapped > the open answer folds away while the new one opens (founder option B, 2026-10-23)", () => {
    renderInvite();
    fireEvent.click(screen.getByRole("button", { name: /FAQs/ }));
    const sheet = within(screen.getByTestId("invite-guide-faq"));
    expect(sheet.getByText(FAQS[0].answer)).toBeTruthy();
    const flush = holdAnimationCallbacks();
    fireEvent.click(sheet.getByRole("button", { name: FAQS[1].question }));
    expect(sheet.getByText(FAQS[1].answer)).toBeTruthy();
    expect(sheet.getByRole("button", { name: FAQS[0].question }).getAttribute("aria-expanded")).toBe("false");
    // Still folding: the old answer stays until its fold ends.
    expect(sheet.getByText(FAQS[0].answer)).toBeTruthy();
    act(() => flush());
    expect(sheet.queryByText(FAQS[0].answer)).toBeNull();
    expect(sheet.getByText(FAQS[1].answer)).toBeTruthy();
  });

  it("faq > given a question row's help marker > then the icon is ink like its words (owner: icon and label one colour, 2026-10-15)", () => {
    renderInvite();
    fireEvent.click(screen.getByRole("button", { name: /FAQs/ }));
    const question = within(screen.getByTestId("invite-guide-faq")).getByRole("button", { name: FAQS[0].question });
    expect(within(question).getByTestId("icon-help").getAttribute("data-color")).toBe("#1F2421");
  });
});

describe("Invite friends · your draft · invite code", () => {
  it("invite code > given a tap on its row > opens the entry, and Confirm sends the code", () => {
    const entry = codeEntry({ canConfirm: true, inviterName: "Ann", lookup: "found", typed: "ANN123" });
    renderInvite({ inviteCode: entry });
    fireEvent.click(screen.getByRole("button", { name: /Have an invite code\?/ }));
    const sheet = within(screen.getByTestId("invite-guide-code"));
    expect(sheet.getByText("Enter their invite code so they get credit for inviting you.")).toBeTruthy();
    expect(sheet.getByText("Invited by Ann")).toBeTruthy();
    fireEvent.change(sheet.getByLabelText("Your friend's invite code"), { target: { value: "ann124" } });
    expect(entry.onChangeText).toHaveBeenCalledWith("ann124");
    fireEvent.click(sheet.getByRole("button", { name: "Confirm" }));
    expect(entry.confirm).toHaveBeenCalledTimes(1);
  });

  it("invite code > given the answer arrives with the sheet open > shows it in place of the entry", () => {
    const { rerender } = render(createElement(InviteGuide, { ...baseProps(), inviteCode: codeEntry({ canConfirm: true }) }));
    fireEvent.click(screen.getByRole("button", { name: /Have an invite code\?/ }));
    rerender(createElement(InviteGuide, { ...baseProps(), inviteCode: codeEntry({ done: true, feedback: { inviterName: "Ann", kind: "success" } }) }));
    const sheet = within(screen.getByTestId("invite-guide-code"));
    expect(sheet.getByText("Ann will get a bonus when you shop.")).toBeTruthy();
    expect(sheet.queryByLabelText("Your friend's invite code")).toBeNull();
    fireEvent.click(sheet.getByRole("button", { name: "Understood" }));
    expect(screen.queryByRole("button", { name: /Have an invite code\?/ })).toBeNull();
  });
});

describe("Invite friends · your draft · friends tab", () => {
  const friends = [friend("Ann", "account"), friend("Bo", "shop", 3, 120), friend("Cy", "shop", 10, 380)];

  it("friends > given the tab > shows today's chips and one row per friend", () => {
    renderInvite({ friends });
    fireEvent.click(screen.getByRole("tab", { name: "My friends" }));
    expect(screen.getByRole("button", { name: "All Invitations", pressed: true })).toBeTruthy();
    expect(screen.getByText("Ann")).toBeTruthy();
    expect(screen.getAllByText("Joined 7/12/2026")).toHaveLength(3);
    expect(screen.getByText("Not shopped")).toBeTruthy();
    expect(screen.getByText("3 of 10")).toBeTruthy();
    expect(screen.getByText("Completed")).toBeTruthy();
    expect(screen.getByText("120.00")).toBeTruthy();
    expect(screen.getAllByText("earned")).toHaveLength(3);
    // The invite tab's pieces are not on this tab.
    expect(screen.queryByText("Friends shop, you get a 15% bonus")).toBeNull();
  });

  it("chips > given Shopped with Us > lists only friends who shopped", () => {
    renderInvite({ friends });
    fireEvent.click(screen.getByRole("tab", { name: "My friends" }));
    fireEvent.click(screen.getByRole("button", { name: "Shopped with Us" }));
    expect(screen.queryByText("Ann")).toBeNull();
    expect(screen.getByText("Bo")).toBeTruthy();
    expect(screen.getByText("Cy")).toBeTruthy();
  });

  it("chips > given the picked chip on its mint fill > its words are the Home menu icon green #00AA80 (owner, 2026-10-15)", () => {
    renderInvite({ friends });
    fireEvent.click(screen.getByRole("tab", { name: "My friends" }));
    const picked = within(screen.getByRole("button", { name: "All Invitations", pressed: true })).getByText("All Invitations");
    expect(channels(getComputedStyle(picked).color)).toBe(rgb(HOME_ICON_GREEN));
  });

  it("friends > given the list cannot load > shows its own card in place of the rows", () => {
    renderInvite({ friends: null, friendsState: createElement("span", null, "Couldn't load your invites") });
    fireEvent.click(screen.getByRole("tab", { name: "My friends" }));
    expect(screen.getByText("Couldn't load your invites")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "All Invitations" })).toBeNull();
  });

  it("friends > given nobody invited yet > shows today's empty words", () => {
    renderInvite({ friends: [] });
    fireEvent.click(screen.getByRole("tab", { name: "My friends" }));
    expect(screen.getByText("It's been a while since your last invite.")).toBeTruthy();
  });

  it("friends > given a friend whose paid bonus was taken back > only that row says Taken back, under its earned amount (18B, #4812)", () => {
    renderInvite({ friends: [...friends, { ...friend("Dee", "shop", 1, 50), bonusTakenBackCount: 1 }] });
    fireEvent.click(screen.getByRole("tab", { name: "My friends" }));
    expect(screen.getAllByTestId("invite-friend-taken-back")).toHaveLength(1);
    expect(screen.getAllByText("Taken back")).toHaveLength(1);
    // Earned stays gross (R119): the amount still shows.
    expect(screen.getByText("50.00")).toBeTruthy();
  });

  it("friends > given no bonus taken back > no row says Taken back (18B, #4812)", () => {
    renderInvite({ friends });
    fireEvent.click(screen.getByRole("tab", { name: "My friends" }));
    expect(screen.queryByTestId("invite-friend-taken-back")).toBeNull();
    expect(screen.queryByText("Taken back")).toBeNull();
  });
});

describe("Invite friends · your draft · status bar", () => {
  it("given a 59pt Dynamic Island > the green band starts its back button below it", () => {
    topInset.top = 59;
    try {
      renderInvite();
      expect(Number.parseFloat(screen.getByTestId("guide-invite-band").style.paddingTop)).toBe(59 + 16);
    } finally {
      topInset.top = 0;
    }
  });
});

/*
 * #6058 task 4: the two tabs are a segmented control. Switching ticks
 * `segmentChange`; the tab already on is silent.
 */
describe("Invite friends · tabs tick segmentChange", () => {
  it("tabs > given the other tab > one tick, and the tab already on is silent", () => {
    playHaptic.mockClear();
    renderInvite();

    fireEvent.click(screen.getByRole("tab", { name: "Invite friends" }));
    expect(playHaptic).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("tab", { name: "My friends" }));
    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
  });
});
