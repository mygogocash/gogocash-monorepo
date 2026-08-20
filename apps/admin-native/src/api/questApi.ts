/**
 * Quests.
 *
 * Endpoint is /point/admin-get-quest — quests live under the POINT namespace,
 * not /admin/quests. Returns a bare array.
 */
import type { AdminApiClient } from "./client";
import {
  canFetchForCountrySet,
  type AdminCountrySet,
} from "@admin/auth/adminGeoScope";

export type QuestRow = {
  _id: string;
  /**
   * Operator label. Absent on every quest created before the field existed, so
   * the screen falls back to the id rather than rendering an empty row.
   */
  name?: string;
  publication_status?: "draft" | "published";
  revision_number?: number;
};

export async function listQuests(
  client: AdminApiClient,
  countrySet?: AdminCountrySet,
): Promise<{ rows: QuestRow[]; total: number }> {
  if (!canFetchForCountrySet(countrySet)) {
    return { rows: [], total: 0 };
  }
  const body = await client.request<QuestRow[] | { data?: QuestRow[] }>(
    "/point/admin-get-quest",
  );
  const rows = Array.isArray(body) ? body : (body?.data ?? []);
  return { rows, total: rows.length };
}
