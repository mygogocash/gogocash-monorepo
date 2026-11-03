import { adminV2MembershipTierPath } from "@gogocash/contracts";

import client from "@/lib/axios/client";

import {
  tierRowsFromApi,
  type TierRow,
  type TierWriteBody,
} from "./membershipModel";

/**
 * The Membership page's own calls (#4212). The tier read is mapped here, not
 * by the classic client, so a fact the API does not send stays null (the
 * classic mapper turns a missing member count into 0). Writes send the API's
 * own fields: the classic page's camelCase body is refused by the API's
 * validation. Every route is Super Admin only (membership.controller.ts).
 */

const TIERS_PATH = "/admin/membership/tiers";

export async function getTierRows(): Promise<TierRow[]> {
  const { data } = await client.get<unknown>(TIERS_PATH);
  return tierRowsFromApi(data);
}

export async function createTier(body: TierWriteBody): Promise<void> {
  await client.post(TIERS_PATH, body);
}

export async function updateTier(
  tierId: string,
  body: Partial<TierWriteBody>,
): Promise<void> {
  await client.put(adminV2MembershipTierPath(tierId), body);
}

/**
 * 409 with the API's words while members are on the tier (#4367), and 409
 * with the code `MEMBERSHIP_TIER_REVENUECAT_MAPPED` for the tier RevenueCat
 * maps, even with no member on it (OD1).
 */
export async function deleteTier(tierId: string): Promise<void> {
  await client.delete(adminV2MembershipTierPath(tierId));
}

/** The API requires a reason (CancelMembershipDto) and saves it on the row. */
export async function cancelMembership(
  userId: string,
  reason: string,
): Promise<void> {
  await client.put(
    `/admin/membership/users/${encodeURIComponent(userId)}/cancel`,
    { reason },
  );
}

export async function changeMemberTier(
  userId: string,
  tierId: string,
): Promise<void> {
  await client.put(
    `/admin/membership/users/${encodeURIComponent(userId)}/tier`,
    { tierId },
  );
}
