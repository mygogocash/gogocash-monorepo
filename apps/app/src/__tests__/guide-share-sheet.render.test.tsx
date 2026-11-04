import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Share option A (owner, 2026-10-18): our own sheet opens before the phone's.
 * It shows the words the friend gets, an optional reward line, then LINE ·
 * Messenger · Facebook · Copy link · More. A channel that cannot open falls
 * back to the phone's own sheet, so a share never dead-ends.
 */

const rn = vi.hoisted(() => ({ openURL: vi.fn(async () => true), share: vi.fn(async () => ({ action: "sharedAction" })) }));
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, Linking: { ...actual.Linking, openURL: rn.openURL }, Share: { ...actual.Share, share: rn.share } };
});
const clip = vi.hoisted(() => ({ copy: vi.fn(async () => true) }));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: clip.copy }));
// playHaptic drives the wrapper's `moment(kind)`; the kind is what the member feels.
const haptic = vi.hoisted(() => ({ moment: vi.fn(async (_kind: string) => {}) }));
vi.mock("@mobile/lib/haptics", () => ({
  haptics: { moment: haptic.moment },
}));
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { GuideShareSheet } from "@mobile/design/guide/GuideShareSheet";

const URL = "https://app.gogocash.co/shop/42?ref=ABC123";
const MESSAGE = "Grocery Galaxy: up to 5% cashback with GoGoCash.";

function renderSheet(props: Partial<Parameters<typeof GuideShareSheet>[0]> = {}) {
  const onShared = vi.fn();
  render(
    createElement(GuideShareSheet, {
      message: MESSAGE,
      onClose: vi.fn(),
      onShared,
      platformOs: "ios",
      title: "Share this shop",
      url: URL,
      ...props,
    }),
  );
  return onShared;
}

beforeEach(() => {
  rn.openURL.mockReset().mockResolvedValue(true);
  rn.share.mockReset().mockResolvedValue({ action: "sharedAction" });
  clip.copy.mockReset().mockResolvedValue(true);
  haptic.moment.mockClear();
});

describe("guide share sheet (option A)", () => {
  it("preview > given words and a link > then the friend's message shows both, the link without https://", () => {
    renderSheet();
    expect(screen.getByText("Your friend gets this message")).toBeTruthy();
    expect(screen.getByText(MESSAGE)).toBeTruthy();
    expect(screen.getByText("app.gogocash.co/shop/42?ref=ABC123")).toBeTruthy();
  });

  it("reward > given a reward line > then it shows; without one > nothing is promised", () => {
    renderSheet({ rewardLine: "Invite 1 friend = 50 points" });
    expect(screen.getByText("Invite 1 friend = 50 points")).toBeTruthy();
  });

  it("reward > given none > then no reward line", () => {
    renderSheet();
    expect(screen.queryByTestId("guide-share-reward")).toBeNull();
  });

  it("channels > given a phone and a link > then LINE first, then Messenger, Facebook, Copy link and More", () => {
    renderSheet();
    const labels = screen.getAllByRole("button").map((button) => button.getAttribute("aria-label"));
    const channels = labels.filter((label) => label && /Share to|Copy link|More apps/.test(label));
    expect(channels).toEqual(["Share to LINE", "Share to Messenger", "Share to Facebook", "Copy link", "More apps"]);
  });

  it("LINE > given a tap > then LINE's share page opens with the words and the link, and the send is reported as line", async () => {
    const onShared = renderSheet();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Share to LINE" }));
    });
    expect(rn.openURL).toHaveBeenCalledWith(`https://line.me/R/share?text=${encodeURIComponent(`${MESSAGE}\n${URL}`)}`);
    expect(onShared).toHaveBeenCalledWith("line");
  });

  it("LINE > given it cannot open > then the phone's own sheet opens with the same words", async () => {
    rn.openURL.mockRejectedValueOnce(new Error("no handler"));
    renderSheet();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Share to LINE" }));
    });
    expect(rn.share).toHaveBeenCalledWith({ message: `${MESSAGE}\n${URL}` });
  });

  it("Messenger and Facebook > given a tap > then each opens with the link", async () => {
    const onShared = renderSheet();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Share to Messenger" }));
    });
    expect(rn.openURL).toHaveBeenLastCalledWith(`fb-messenger://share?link=${encodeURIComponent(URL)}`);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Share to Facebook" }));
    });
    expect(rn.openURL).toHaveBeenLastCalledWith(`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(URL)}`);
    expect(onShared.mock.calls.map(([channel]) => channel)).toEqual(["messenger", "facebook"]);
  });

  it("Copy link > given a tap > then the link is copied, one tick, Copied shows, reported as copy", async () => {
    const onShared = renderSheet();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    });
    expect(clip.copy).toHaveBeenCalledWith(URL);
    expect(haptic.moment.mock.calls).toEqual([["valueChanged"]]);
    expect(await screen.findByText("Copied")).toBeTruthy();
    expect(onShared).toHaveBeenCalledWith("copy");
  });

  it("More > given a tap > then the phone's own sheet opens with the words and the link, reported as more", async () => {
    const onShared = renderSheet();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "More apps" }));
    });
    expect(rn.share).toHaveBeenCalledWith({ message: `${MESSAGE}\n${URL}` });
    expect(onShared).toHaveBeenCalledWith("more");
  });

  it("no link > given words only (a month summary) > then LINE, Copy and More; Copy takes the words", async () => {
    renderSheet({ message: "GoGoSpend October\nExpenses ฿1,200", url: null });
    expect(screen.queryByRole("button", { name: "Share to Messenger" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Share to Facebook" })).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    });
    expect(clip.copy).toHaveBeenCalledWith("GoGoSpend October\nExpenses ฿1,200");
  });

  it("web > given a browser > then no Messenger button", () => {
    renderSheet({ platformOs: "web" });
    expect(screen.queryByRole("button", { name: "Share to Messenger" })).toBeNull();
    expect(screen.getByRole("button", { name: "Share to LINE" })).toBeTruthy();
  });
});
