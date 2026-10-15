import type { CustomerFaqItem } from "@mobile/components/CustomerFaqAccordion";
import type { CustomerFaqGroup } from "@mobile/design/faqCatalog";

/*
 * FAQs, design A (owner, 2026-10-15): which questions the page shows. The
 * groups and their items are the catalogue's own objects (faqCatalog), so a
 * reworded question still changes here and on its home page at once.
 */
export type FaqsGuideGroupId = CustomerFaqGroup["id"];
export type FaqsGuideFilter = "all" | FaqsGuideGroupId;
export type FaqsGuideMatch = { readonly groupId: FaqsGuideGroupId; readonly item: CustomerFaqItem };

/** The drawn words: a short topic button and the section title over its questions. */
export const FAQS_GUIDE_GROUP_WORDS: Readonly<Record<FaqsGuideGroupId, { chip: string; title: string }>> = {
  cashback: { chip: "Earning cashback", title: "Earning cashback" },
  referral: { chip: "Invite friends", title: "Invite friends" },
  membership: { chip: "GoGoPass", title: "GoGoPass membership" },
};

/** All, then one button per group the market shows, in page order. */
export function faqsGuideFilters(groups: readonly CustomerFaqGroup[]): FaqsGuideFilter[] {
  return ["all", ...groups.map((group) => group.id)];
}

export function faqsGuideVisibleGroups(groups: readonly CustomerFaqGroup[], filter: FaqsGuideFilter): readonly CustomerFaqGroup[] {
  return filter === "all" ? groups : groups.filter((group) => group.id === filter);
}

/** A link to one group (?section=) opens with that group's button selected, when this page has it. */
export function faqsGuideFilterFor(section: string | null, groups: readonly CustomerFaqGroup[]): FaqsGuideFilter {
  const group = groups.find((candidate) => candidate.id === section);
  return group ? group.id : "all";
}

/**
 * Questions whose question or answer holds the typed words, in the words the
 * member reads (`translate` is the page's tc), ignoring letter case and the
 * spaces round them. Blank search finds nothing: the page shows its groups.
 */
export function faqsGuideMatches(
  groups: readonly CustomerFaqGroup[],
  query: string,
  translate: (english: string) => string,
): FaqsGuideMatch[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const holds = (english: string) => translate(english).toLocaleLowerCase().includes(needle);
  return groups.flatMap((group) =>
    group.items.filter((item) => holds(item.question) || holds(item.answer)).map((item) => ({ groupId: group.id, item })),
  );
}
