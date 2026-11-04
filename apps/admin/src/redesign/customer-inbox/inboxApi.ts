import {
  adminV2InboxThreadActionPath,
  type AdminV2InboxLinkRequest,
} from "@gogocash/contracts";

import client from "@/lib/axios/client";

/**
 * Today's `POST /admin/customer-inbox/:threadId/link` (`support` +
 * inbox:manage): ties a LINE or Messenger chat to a member. The typed v2
 * client has no call for it, so the page posts the contract's body itself.
 */
export async function linkInboxThread(
  threadId: string,
  body: AdminV2InboxLinkRequest,
): Promise<void> {
  await client.post(adminV2InboxThreadActionPath(threadId, "link"), body);
}
