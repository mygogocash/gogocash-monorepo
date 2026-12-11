import { useState, type Dispatch, type SetStateAction } from "react";

import type { InviteFriendChip } from "./inviteGuideModel";

/** The drawn page's two tabs: the invite itself, and the friends list. */
export type InviteGuideTab = "invite" | "friends";

/**
 * Where the member is on Invite friends. The screen draws the guide on a phone and
 * today's page from the desktop line up, and swaps one for the other at that line,
 * so the place is kept above the switch. It covers both layouts: one filter, and
 * each layout's other controls for when it comes back.
 */
export type ReferralListView = {
  /** The guide's chips and today's tabs: one filter at both widths. */
  readonly category: InviteFriendChip;
  /** Today's page: its search, its page and the open reward row. */
  readonly search: string;
  readonly page: number;
  readonly openReward: "cash" | "points" | null;
  /** The guide: its tab and its friends list's page. */
  readonly tab: InviteGuideTab;
  readonly friendsPage: number;
};

/** The place and its setter travel together, so neither can be passed alone. */
export type ReferralListViewState = {
  readonly view: ReferralListView;
  readonly setView: Dispatch<SetStateAction<ReferralListView>>;
};

/** Kept by the screen above its desktop-line switch, or by a layout drawn alone. */
export function useReferralListView(): ReferralListViewState {
  const [view, setView] = useState<ReferralListView>(() => ({
    category: "all",
    friendsPage: 1,
    openReward: null,
    page: 1,
    search: "",
    tab: "invite",
  }));
  return { view, setView };
}

/**
 * A filter press sends both lists back to their first page, as each layout already does
 * for its own list: one filter, so a list left on page 2 of the old one would be wrong.
 */
export function withReferralCategory(view: ReferralListView, category: InviteFriendChip): ReferralListView {
  return { ...view, category, friendsPage: 1, page: 1 };
}
