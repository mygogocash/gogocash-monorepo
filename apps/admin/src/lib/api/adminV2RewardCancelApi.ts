import client from "@/lib/axios/client";
import {
  ADMIN_V2_REWARD_ACTOR_HEADER,
  adminV2RewardCancelPath,
} from "@gogocash/contracts";

/**
 * Page 4's cancel of a later payout (#4373 slice 2b,
 * `POST /admin/rewards/scheduled/:id/cancel`, #3504 S2b): a state change
 * only; the server moves no money. The signed-in admin goes as
 * `X-Expected-Admin-Id`. The answer (the payout's list row) is returned
 * unread: Given rewards checks it shows this payout `cancelled` before it
 * says so. A module of its own beside `adminV2RewardsApi.ts`, so the slice 2a
 * tests that mock that module with a factory stay untouched.
 */
export async function cancelScheduledReward(
  scheduledId: string,
  reason: string,
  expectedAdminId: string,
): Promise<unknown> {
  const headers = { [ADMIN_V2_REWARD_ACTOR_HEADER]: expectedAdminId };
  const { data } = await client.post<unknown>(
    adminV2RewardCancelPath(scheduledId),
    { reason },
    { headers },
  );
  return data;
}
