import type { SupportDeliveryState } from '@gogocash/contracts';

import type { SupportCursor } from './support-paging';

/**
 * The filters of the member chat that more than one read builds (#6468 Parts 4
 * and 5). The chat adapter builds the page reads and the unread count from
 * them, so a staff claim in flight and a keyset are the same rule in each.
 */

/** Staff claims the member must never see: in flight or not delivered. */
const UNDELIVERED_STATES: SupportDeliveryState[] = ['pending', 'failed'];
export const VISIBLE_TO_MEMBER = {
  delivery_state: { $nin: UNDELIVERED_STATES },
};

/** Keyset predicate for an ascending `(createdAt, _id)` scan newer than the cursor. */
export function newerThanCursor(
  cursor: SupportCursor,
): Record<string, unknown> {
  return {
    $or: [
      { createdAt: { $gt: cursor.at } },
      { createdAt: cursor.at, _id: { $gt: cursor.id } },
    ],
  };
}
