import type { AffiliateNetwork } from "@/data/affiliateNetworks";
import client from "@/lib/axios/client";

/** One merchant row from `GET /admin/commission-management/brands`. */
export type CommissionProgramRow = {
  id: string;
  name: string;
  merchantId: number;
  currency: string;
  partnerRates: string[];
  adminCommission: number | null;
  maxCap?: number | null;
  partnerMaxCap?: number | null;
  trackingLink: string;
  appDeeplink: string;
  affiliateNetworkId: string;
  affiliateNetworkName: string;
};

/** Response from `POST /admin/commission-management/fetch-best`. */
export type BestRateResponse = {
  /**
   * The partner's rate exactly as the member-rate limit reads it, never cut
   * or rounded; 0 when none is on file (#5125, #5491). Members get it with
   * the fee taken off once (`membersGetAfterFee`).
   */
  bestRatePercent: number;
  currency: string;
  suggestedDeeplink: string;
  trackingModel: string;
  partnerRates: string[];
  offerName: string;
  affiliateNetworkId: string;
  affiliateNetworkName: string;
  partnerMaxCap?: number | null;
  adminMaxCap?: number | null;
};

export async function listCommissionNetworks(): Promise<AffiliateNetwork[]> {
  const { data } = await client.get<{ data: AffiliateNetwork[] }>(
    "/admin/commission-management/networks",
  );
  return data.data;
}

export async function listCommissionPrograms(
  networkId: string,
): Promise<CommissionProgramRow[]> {
  const { data } = await client.get<{ data: CommissionProgramRow[] }>(
    "/admin/commission-management/brands",
    { params: networkId ? { networkId } : {} },
  );
  return data.data;
}

export async function fetchBestRate(payload: {
  offerId: string;
  affiliateNetworkId: string;
}): Promise<BestRateResponse> {
  const { data } = await client.post<BestRateResponse>(
    "/admin/commission-management/fetch-best",
    payload,
  );
  return data;
}

export async function saveProgramLink(payload: {
  offerId: string;
  deeplink: string;
}): Promise<void> {
  await client.patch("/admin/commission-management/deeplink", payload);
}
