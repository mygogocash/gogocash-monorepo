import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { getMobileEnv } from "@mobile/config/env";

export type CompareQuote = {
  merchant_id: number;
  offer_name: string;
  href: string;
  rate_percent: number;
  estimated_net_minor: number | null;
};

async function requireClient() {
  const client = await getSharedMobileApiClient(getMobileEnv().apiUrl);
  if (!client) {
    throw new Error("No mobile session store is available.");
  }
  return client;
}

export async function fetchCompareQuotes(
  query: string,
  amountMinor?: number,
): Promise<CompareQuote[]> {
  const client = await requireClient();
  const params = new URLSearchParams({ q: query.trim() });
  if (amountMinor != null) params.set("amount_minor", String(amountMinor));
  return client.get<CompareQuote[]>(`/compare/quotes?${params.toString()}`);
}
