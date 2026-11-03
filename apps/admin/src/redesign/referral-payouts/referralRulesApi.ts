import client from "@/lib/axios/client";

import { liveRules, type LiveReferralRules } from "./referralPayoutsModel";

/**
 * The rule line's read: `GET /point/referral-programme`, open (the customer
 * app draws its referral card from it before sign-in). It answers the rate
 * and limit the payout engine runs on, so page 13 quotes the rate that is
 * paid, not a copy that can go stale. No admin role is needed to read it.
 */
const LIVE_RULES_PATH = "/point/referral-programme";

export async function getLiveReferralRules(): Promise<LiveReferralRules> {
  const { data } = await client.get<unknown>(LIVE_RULES_PATH);
  return liveRules(data);
}
