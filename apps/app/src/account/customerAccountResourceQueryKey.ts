import {
  resolveMobileSessionAccountScope,
  type MobileSession,
} from "@mobile/auth/session";
import type { RegionCode } from "@mobile/i18n/regionTypes";

import type { CustomerAccountResourceId } from "./customerAccountResourceIds";

/** Resources whose backend payloads are identity-scoped and must not leak across sessions. */
export const AUTH_SCOPED_CUSTOMER_ACCOUNT_RESOURCE_IDS = [
  "billing",
  "offers",
  "profile",
  "referral",
  "wallet",
  // Per-user money. Omitting this collapses the cache key to the shared "public"
  // scope, which serves one member's withdrawable MyCashback total to the next
  // session on the device — a real balance shown to the wrong person, beside a
  // Withdraw button. Pinned by session-account-resource-cache.test.ts.
  "walletMyCashback",
  "walletTransactions",
] as const satisfies readonly CustomerAccountResourceId[];

export function resolveCustomerAccountResourceSessionScope(
  resourceId: CustomerAccountResourceId,
  session: Pick<MobileSession, "_id" | "access_token"> | null | undefined,
): string {
  if (!(AUTH_SCOPED_CUSTOMER_ACCOUNT_RESOURCE_IDS as readonly string[]).includes(resourceId)) {
    return "public";
  }

  return resolveMobileSessionAccountScope(session) ?? "anon";
}

export function resolveCustomerAccountResourceQueryKey({
  apiUrl,
  endpoint,
  regionCode,
  resourceId,
  sessionScope,
}: {
  apiUrl: string;
  endpoint: string;
  regionCode: RegionCode;
  resourceId: CustomerAccountResourceId;
  sessionScope: string;
}) {
  return ["customer-account-resource", resourceId, endpoint, apiUrl, sessionScope, regionCode] as const;
}
