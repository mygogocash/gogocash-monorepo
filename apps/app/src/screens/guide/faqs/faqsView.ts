import { useState, type Dispatch, type SetStateAction } from "react";

import type { FaqsGuideFilter, FaqsGuideGroupId } from "./faqsGuideModel";

/**
 * The FAQs page's place. CustomerFaqsScreen holds it above the desktop line (1024),
 * where the screen swaps the drawn guide for today's page and unmounts the one it
 * leaves, so a fold, an unfold or a rotation keeps it.
 */
type FaqsView = {
  /**
   * Today's page: the open question's place in each group's list, or -1 once the member
   * closed it. A group not listed opens its first question, as today.
   */
  readonly accordion: Readonly<Partial<Record<FaqsGuideGroupId, number>>>;
  /** The guide's open questions, by `${groupId}:${question}`. */
  readonly open: ReadonlySet<string>;
  /** The guide's search. Today's page has no search box, so it keeps the words for the guide. */
  readonly query: string;
  /**
   * The guide's topic button as pressed, with the topic the guide opened on then. A link to
   * another group (?section=) opens the guide on that group's topic again, as today.
   */
  readonly topic: {
    readonly filter: FaqsGuideFilter;
    readonly openedOn: FaqsGuideFilter;
  } | null;
};

export type FaqsViewState = {
  readonly view: FaqsView;
  readonly setView: Dispatch<SetStateAction<FaqsView>>;
};

export function useFaqsView(): FaqsViewState {
  const [view, setView] = useState<FaqsView>(() => ({
    accordion: {},
    open: new Set(),
    query: "",
    topic: null,
  }));
  return { view, setView };
}
