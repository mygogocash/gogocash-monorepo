import { describe, expect, it } from "vitest";

import { customerFaqGroups } from "@mobile/design/faqCatalog";
import {
  FAQS_GUIDE_GROUP_WORDS,
  faqsGuideFilterFor,
  faqsGuideFilters,
  faqsGuideMatches,
  faqsGuideVisibleGroups,
} from "@mobile/screens/guide/faqs/faqsGuideModel";

/*
 * FAQs, design A as picked (canvas "คำถามที่พบบ่อย", owner 2026-10-15): one page,
 * a search box and topic buttons over plain question rows. The questions stay the
 * catalogue's own objects; this file only decides which of them show.
 */
// Fixture adapted for production: its catalogue takes no `os` option (gogocash-v2's
// per-platform GoGoPass answers); none of the cases below reads that one answer.
const groups = customerFaqGroups();
const english = (text: string) => text;

describe("FAQs guide · model", () => {
  it("filters > given every group > All first, then one button per group in page order", () => {
    expect(faqsGuideFilters(groups)).toEqual(["all", "cashback", "referral", "membership"]);
  });

  it("filters > given a market with referral hidden > its button is gone too", () => {
    const noReferral = customerFaqGroups({ referralLive: false });
    expect(faqsGuideFilters(noReferral)).toEqual(["all", "cashback", "membership"]);
  });

  it("words > each group has the drawn button word and section title", () => {
    expect(FAQS_GUIDE_GROUP_WORDS.cashback).toEqual({ chip: "Earning cashback", title: "Earning cashback" });
    expect(FAQS_GUIDE_GROUP_WORDS.referral).toEqual({ chip: "Invite friends", title: "Invite friends" });
    expect(FAQS_GUIDE_GROUP_WORDS.membership).toEqual({ chip: "GoGoPass", title: "GoGoPass membership" });
  });

  it("visible > given All > every group, in order", () => {
    expect(faqsGuideVisibleGroups(groups, "all").map((group) => group.id)).toEqual(["cashback", "referral", "membership"]);
  });

  it("visible > given one group > only that group", () => {
    expect(faqsGuideVisibleGroups(groups, "membership").map((group) => group.id)).toEqual(["membership"]);
  });

  it("section > given a deep link to a group on this page > that group's button starts selected", () => {
    expect(faqsGuideFilterFor("referral", groups)).toBe("referral");
  });

  it("section > given no deep link, or a group this market hides > All", () => {
    expect(faqsGuideFilterFor(null, groups)).toBe("all");
    expect(faqsGuideFilterFor("referral", customerFaqGroups({ referralLive: false }))).toBe("all");
  });

  it("search > given a word in a question > that question, labelled with its group", () => {
    const found = faqsGuideMatches(groups, "currency", english);
    expect(found.map((match) => match.item.question)).toEqual([
      "Why do I see more than one currency in my wallet?",
      "What currency am I charged in?",
    ]);
    expect(found.map((match) => match.groupId)).toEqual(["cashback", "membership"]);
  });

  it("search > given a word only in an answer > the question still shows", () => {
    const found = faqsGuideMatches(groups, "partner stores", english);
    expect(found.map((match) => match.item.question)).toContain("What is GoGoCash?");
  });

  it("search > given different letter case and spaces round the word > still matches", () => {
    expect(faqsGuideMatches(groups, "  CURRENCY ", english)).toHaveLength(2);
  });

  it("search > reads the words the member sees, not only English", () => {
    const thai = (text: string) => (text === "What is GoGoCash?" ? "GoGoCash คืออะไร?" : text);
    expect(faqsGuideMatches(groups, "คืออะไร", thai).map((match) => match.item.question)).toEqual(["What is GoGoCash?"]);
  });

  it("search > given a word nothing has > no questions", () => {
    expect(faqsGuideMatches(groups, "coupon", english)).toEqual([]);
  });

  it("search > given only spaces > nothing, so the page shows its groups instead", () => {
    expect(faqsGuideMatches(groups, "   ", english)).toEqual([]);
  });
});
