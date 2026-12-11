import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { getMobileEnv } from "@mobile/config/env";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";

import {
  resolveGoGoTrackMerchantsOverrideQueryKey,
  resolveGoGoTrackMerchantsQueryKey,
} from "./gototrackMerchantsQueryKey";
import { useGoGoTrackApi } from "./useGoGoTrackApi";

export type GoGoTrackMerchant = {
  id: string;
  name: string;
  enabled: boolean;
  androidPackages: string[];
  domains: string[];
  cashbackRate?: string;
  affiliateNetwork?: string;
  logoUrl?: string;
};

type MerchantApi = {
  getMerchants(country?: string): Promise<unknown>;
};

type MerchantResult = {
  loading: boolean;
  merchant: GoGoTrackMerchant | null;
  merchants: GoGoTrackMerchant[];
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pick(record: Record<string, unknown>, ...keys: string[]) {
  for (const key of keys) {
    if (record[key] !== undefined && record[key] !== null) {
      return record[key];
    }
  }
  return undefined;
}

function asString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function asStringArray(value: unknown) {
  return Array.isArray(value)
    ? value.filter(
        (item): item is string =>
          typeof item === "string" && item.trim().length > 0,
      )
    : [];
}

function merchantKey(value: string | undefined) {
  return value
    ?.trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function getMerchantRows(data: unknown) {
  if (Array.isArray(data)) {
    return data;
  }
  const record = asRecord(data);
  const merchants = record
    ? pick(record, "merchants", "items", "data")
    : undefined;
  return Array.isArray(merchants) ? merchants : [];
}

export function mapGoGoTrackMerchants(data: unknown): GoGoTrackMerchant[] {
  return getMerchantRows(data)
    .map((item): GoGoTrackMerchant | null => {
      const record = asRecord(item);
      if (!record) {
        return null;
      }

      const id = asString(pick(record, "merchant_id", "merchantId", "id"));
      const name =
        asString(pick(record, "merchant_name", "merchantName", "name")) ?? id;
      if (!id || !name) {
        return null;
      }

      const merchant: GoGoTrackMerchant = {
        id,
        name,
        enabled: pick(record, "enabled") !== false,
        androidPackages: asStringArray(
          pick(record, "android_packages", "androidPackages"),
        ),
        domains: asStringArray(pick(record, "domains")),
      };
      const affiliateNetwork = asString(
        pick(record, "affiliate_network", "affiliateNetwork"),
      );
      const cashbackRate = asString(
        pick(record, "cashback_rate", "cashbackRate"),
      );
      const logoUrl = asString(pick(record, "logo_url", "logoUrl"));
      if (cashbackRate) {
        merchant.cashbackRate = cashbackRate;
      }
      if (affiliateNetwork) {
        merchant.affiliateNetwork = affiliateNetwork;
      }
      if (logoUrl) {
        merchant.logoUrl = logoUrl;
      }
      return merchant;
    })
    .filter((merchant): merchant is GoGoTrackMerchant => merchant !== null);
}

export function findGoGoTrackMerchant(
  merchants: GoGoTrackMerchant[],
  merchantId: string | undefined,
) {
  const routeKey = merchantKey(merchantId);
  if (!routeKey) {
    return null;
  }
  return (
    merchants.find((merchant) => {
      return (
        merchantKey(merchant.id) === routeKey ||
        merchantKey(merchant.name) === routeKey
      );
    }) ?? null
  );
}

export function useGoGoTrackMerchants(
  merchantId?: string,
  apiOverride?: MerchantApi | null,
  enabled = true,
): MerchantResult {
  const env = useMemo(() => getMobileEnv(), []);
  // The catalogue lists every live brand in the member's market (2026-10-19).
  const catalogCountry = useCatalogCountry();
  const defaultApi = useGoGoTrackApi(enabled && apiOverride === undefined);
  const api = enabled
    ? apiOverride === undefined
      ? defaultApi
      : apiOverride
    : null;

  const queryKey = useMemo(() => {
    if (!api) {
      return ["gototrack-merchants", "offline"] as const;
    }
    if (apiOverride !== undefined) {
      return resolveGoGoTrackMerchantsOverrideQueryKey(api);
    }
    return resolveGoGoTrackMerchantsQueryKey(env.apiUrl ?? "", catalogCountry);
  }, [api, apiOverride, catalogCountry, env.apiUrl]);

  const query = useQuery({
    queryKey,
    enabled: Boolean(api),
    queryFn: async () => {
      try {
        const data = await api!.getMerchants(catalogCountry);
        return mapGoGoTrackMerchants(data);
      } catch {
        return [];
      }
    },
    staleTime: 60_000,
  });

  const merchants = api ? (query.data ?? []) : [];
  const loading = Boolean(api) && query.isLoading;
  const merchant = useMemo(
    () => findGoGoTrackMerchant(merchants, merchantId),
    [merchantId, merchants],
  );

  return { loading, merchant, merchants };
}
