import client from "@/lib/axios/client";
import {
  ADMIN_V2_REWARD_ACTOR_HEADER,
  ADMIN_V2_REWARD_KEY_RELEASE_PATH,
  type AdminV2RewardKeyReleaseRequest,
} from "@gogocash/contracts";

/**
 * Releases a reward key the server refused and that never paid (#5484,
 * `POST /admin/rewards/key-release`): a money approver who did not ask for
 * the reward voids the key for good, so the browser holding it can drop the
 * reward. The signed-in admin goes as `X-Expected-Admin-Id`. The answer
 * (`AdminV2RewardKeyReleaseResponse`) is returned unread: the page that
 * drops its stored command checks it names that command's key first. A
 * refusal is thrown as received, so the page shows the server's words. No
 * page calls this yet; "Drop this reward" is a later slice.
 */
export async function releaseRewardKey(
  key: string,
  reason: string,
  expectedAdminId: string,
): Promise<unknown> {
  const headers = { [ADMIN_V2_REWARD_ACTOR_HEADER]: expectedAdminId };
  const body: AdminV2RewardKeyReleaseRequest = { key, reason };
  const { data } = await client.post<unknown>(
    ADMIN_V2_REWARD_KEY_RELEASE_PATH,
    body,
    { headers },
  );
  return data;
}
