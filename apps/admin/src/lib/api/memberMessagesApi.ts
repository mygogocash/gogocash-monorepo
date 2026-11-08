import {
  adminV2MemberMessagesPath,
  type AdminV2MemberMessagesQuery,
  type AdminV2MemberMessagesResponse,
} from "@gogocash/contracts";

import client from "@/lib/axios/client";

/**
 * #5723 slice 2.4: `GET /admin/members/:userId/messages`, the member page's
 * Messages tab. Super Admin only on the API; every answered read is written
 * to the admin access log there.
 */
export async function getMemberMessages(
  userId: string,
  query: AdminV2MemberMessagesQuery = {},
): Promise<AdminV2MemberMessagesResponse> {
  const { data } = await client.get<AdminV2MemberMessagesResponse>(
    adminV2MemberMessagesPath(userId),
    { params: query },
  );
  return data;
}
