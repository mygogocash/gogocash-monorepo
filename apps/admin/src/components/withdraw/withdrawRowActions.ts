import type { RowAction } from "@/components/ui/table/RowActionsMenu";

/**
 * The three things an operator does from a withdrawal row's Actions menu.
 *
 * Both user-scoped items land on the SAME route — the withdraw detail page is
 * the user page (`/withdraw/<userId>`) — and differ only by which tab opens.
 * `?tab=` is the deep-link the detail page already honours, so the menu states
 * the destination explicitly rather than relying on the default tab: pressing
 * "User withdrawal history" and arriving on User Info was the bug this closes.
 *
 * `?from=withdraw` is kept on both, because the detail page reads it to know it
 * was opened from the payout queue rather than the MyCashback users tab.
 *
 * A row whose user has been deleted carries no `user_id`, and linking it built
 * `/withdraw/undefined`. Both items drop out instead.
 */

/** Tab ids on the withdraw detail page, as `DetailTab` in `WithdrawDetail`. */
const USER_INFO_TAB = "user";
const FINANCE_TAB = "withdraw";

/** Statuses where the payout modal can still change the outcome. */
const ACTIONABLE_STATUSES = ["pending", "awaiting_payout_details"];

export type WithdrawRowActionsInput = {
  status: string | undefined;
  userId: string | null | undefined;
  /** Opens the payout modal for this row. */
  onOpen: () => void;
};

const userTabHref = (userId: string, tab: string) =>
  `/withdraw/${userId}?from=withdraw&tab=${tab}`;

export function buildWithdrawRowActions({
  status,
  userId,
  onOpen,
}: WithdrawRowActionsInput): RowAction[] {
  const openAction: RowAction = {
    key: "open",
    label: ACTIONABLE_STATUSES.includes(status ?? "") ? "Update" : "View",
    onSelect: onOpen,
  };

  if (!userId) {
    return [openAction];
  }

  return [
    openAction,
    {
      key: "profile",
      label: "View user profile",
      href: userTabHref(userId, USER_INFO_TAB),
    },
    {
      key: "history",
      label: "User withdrawal history",
      href: userTabHref(userId, FINANCE_TAB),
    },
  ];
}
