import client from "@/lib/axios/client";
import {
  ADMIN_V2_REWARD_ACTOR_HEADER,
  ADMIN_V2_REWARD_GIVE_PATH,
} from "@gogocash/contracts";
import type { AdminV2RewardGiveRow } from "@gogocash/contracts";

/**
 * Admin redesign v2 BE-12 writes (#3504) for page 4 (#4373 slice 2a): the
 * list give. The answer is returned unread; `@/lib/rewardListCommand` proves
 * it row by row before anything is shown as given.
 */
export async function giveRewardList(
  rows: AdminV2RewardGiveRow[],
  expectedAdminId: string,
): Promise<unknown> {
  const { data } = await client.post<unknown>(
    ADMIN_V2_REWARD_GIVE_PATH,
    { rows },
    { headers: { [ADMIN_V2_REWARD_ACTOR_HEADER]: expectedAdminId } },
  );
  return data;
}
