import { describe, expect, it } from "vitest";

import {
  facebookShareUrl,
  guideShareChannels,
  guideShareText,
  lineShareUrl,
  messengerShareUrl,
  shopShareLink,
} from "@mobile/design/guide/guideShareModel";

/*
 * Share option A (owner picked A for every share outside GoGoQuest,
 * 2026-10-18): one branded sheet, LINE first, with the words that go with the
 * link. These are the links each channel opens.
 */
describe("guide share sheet: links", () => {
  it("text > given words and a link > then the link follows the words once, on its own line", () => {
    expect(guideShareText("Join me on GoGoCash", "https://app.gogocash.co/?ref=ABC123")).toBe(
      "Join me on GoGoCash\nhttps://app.gogocash.co/?ref=ABC123",
    );
    expect(guideShareText("GoGoSpend October", null)).toBe("GoGoSpend October");
  });

  it("LINE > given the text > then line.me's share page carries the words and the link", () => {
    expect(lineShareUrl("สวัสดี\nhttps://app.gogocash.co/?ref=ABC123")).toBe(
      `https://line.me/R/share?text=${encodeURIComponent("สวัสดี\nhttps://app.gogocash.co/?ref=ABC123")}`,
    );
  });

  it("Messenger and Facebook > given the link > then they share the link (they cannot carry our words)", () => {
    const url = "https://app.gogocash.co/shop/42?ref=ABC123";
    expect(messengerShareUrl(url)).toBe(`fb-messenger://share?link=${encodeURIComponent(url)}`);
    expect(facebookShareUrl(url)).toBe(`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`);
  });

  it("channels > given a phone and a link > then LINE first, then Messenger, Facebook, Copy and More", () => {
    expect(guideShareChannels({ hasUrl: true, platformOs: "ios" })).toEqual(["line", "messenger", "facebook", "copy", "more"]);
    expect(guideShareChannels({ hasUrl: true, platformOs: "android" })).toEqual(["line", "messenger", "facebook", "copy", "more"]);
  });

  it("channels > given words with no link > then only the ones that can carry words: LINE, Copy, More", () => {
    expect(guideShareChannels({ hasUrl: false, platformOs: "ios" })).toEqual(["line", "copy", "more"]);
  });

  it("channels > given the web > then no Messenger: its app link only works on a phone", () => {
    expect(guideShareChannels({ hasUrl: true, platformOs: "web" })).toEqual(["line", "facebook", "copy", "more"]);
  });

  it("shop link > given the member's code link > then the shop page with ?ref, so the friend lands on that shop", () => {
    expect(shopShareLink({ base: "https://app.gogocash.co/", inviteUrl: "https://app.gogocash.co/?ref=ABC123", shopId: "64f0c0ffee" })).toBe(
      "https://app.gogocash.co/shop/64f0c0ffee?ref=ABC123",
    );
  });

  it("shop link > given a member before their code (legacy id link) > then the same referral_id the invite link credits", () => {
    expect(
      shopShareLink({ base: "https://app.gogocash.co", inviteUrl: "https://app.gogocash.co/?referral_id=64f0c0ffee0000000000abcd", shopId: "42" }),
    ).toBe("https://app.gogocash.co/shop/42?referral_id=64f0c0ffee0000000000abcd");
  });

  it("shop link > given no link (a guest) or the demo link > then the plain shop page, never a made-up code", () => {
    expect(shopShareLink({ base: "https://app.gogocash.co", inviteUrl: "", shopId: "64f0c0ffee" })).toBe("https://app.gogocash.co/shop/64f0c0ffee");
    expect(shopShareLink({ base: "https://app.gogocash.co", inviteUrl: "https://gogocash.co/ref/mock-user-001", shopId: "42" })).toBe(
      "https://app.gogocash.co/shop/42",
    );
  });

  it("shop link > given an id with odd characters > then it is encoded, never spliced raw into the path", () => {
    expect(shopShareLink({ base: "https://app.gogocash.co", inviteUrl: "https://app.gogocash.co/?ref=ABC123", shopId: "a/b?c" })).toBe(
      "https://app.gogocash.co/shop/a%2Fb%3Fc?ref=ABC123",
    );
  });
});
