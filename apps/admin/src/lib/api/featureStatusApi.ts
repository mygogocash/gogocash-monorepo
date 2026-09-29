import { useQuery } from "@tanstack/react-query";

import client from "@/lib/axios/client";
import type { AdminFeatureKey, AdminFeatureStatus } from "@/types/adminModules";

/*
 * Read-only state of the server switches admins run into (#2886). Kept apart
 * from adminModulesApi so a screen that reads it does not depend on how a
 * test mocks that module.
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @public Read via `importOriginal` in BrandFirstCreateForm.featureStatus.test.tsx,
 * which static analysis cannot trace.
 */
export const FEATURE_STATUS_QUERY_KEY = ["admin", "feature-status"] as const;

export async function getFeatureStatus(): Promise<AdminFeatureStatus[]> {
  const { data } = await client.get<unknown>("/admin/feature-status");
  const rows =
    isRecord(data) && Array.isArray(data.features) ? data.features : [];
  return rows.flatMap((value) => {
    if (!isRecord(value) || typeof value.key !== "string") return [];
    return [
      {
        key: value.key as AdminFeatureKey,
        label: String(value.label ?? value.key),
        enabled: value.enabled === true,
        whenOff: String(value.when_off ?? ""),
      },
    ];
  });
}

/**
 * The switch only when the API reported it OFF. Unknown (still loading, an
 * older API, a failed read) returns null, so a screen never blocks a control
 * the server might accept; the server enforces every switch regardless.
 */
export function featureReportedOff(
  features: readonly AdminFeatureStatus[] | undefined,
  key: AdminFeatureKey,
): AdminFeatureStatus | null {
  const feature = features?.find((f) => f.key === key);
  return feature && !feature.enabled ? feature : null;
}

/** Shared, cached read of the switches; every screen dedupes onto one request. */
export function useFeatureStatus() {
  return useQuery({
    queryKey: FEATURE_STATUS_QUERY_KEY,
    queryFn: getFeatureStatus,
    staleTime: 60_000,
  });
}
