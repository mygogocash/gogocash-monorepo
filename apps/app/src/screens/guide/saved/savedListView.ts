import { useState, type Dispatch, type SetStateAction } from "react";

import type { SavedTab } from "./savedGuideModel";

/**
 * The favourites page's place. CustomerFavoriteBrandsScreen holds it above the desktop
 * line (1024), where the screen swaps the drawn guide for today's page and unmounts the
 * one it leaves, so a fold, an unfold or a rotation keeps it.
 */
export type SavedListView = {
  /** One search at both widths: the guide's search box and today's saved-brands search. */
  readonly query: string;
  /** The guide's tab. Today's page lists saved brands only, so it keeps the tab for the guide. */
  readonly tab: SavedTab;
};

export type SavedListViewState = {
  readonly view: SavedListView;
  readonly setView: Dispatch<SetStateAction<SavedListView>>;
};

export function useSavedListView(): SavedListViewState {
  const [view, setView] = useState<SavedListView>(() => ({ query: "", tab: "brands" }));
  return { view, setView };
}
