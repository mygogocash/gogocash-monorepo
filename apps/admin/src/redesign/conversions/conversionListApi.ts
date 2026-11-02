import { apiClient } from "@/lib/api";
import client from "@/lib/axios/client";

import type { ConversionRow } from "./conversionListModel";

/**
 * "Read again from the partner": `PATCH /admin/update-conversion/:id` re-pulls
 * one conversion from its partner (`syncConversionByConversionId`). The route
 * takes no body, so none is sent: nothing here can look like setting a status.
 */
export async function readConversionAgain(conversionId: number): Promise<void> {
  await client.patch(
    `/admin/update-conversion/${encodeURIComponent(String(conversionId))}`,
  );
}

/**
 * One conversion as the list route sends it now, found by its ID (an exact
 * match on the server), or null when the server does not return it. The panel
 * reads it back after a re-read, because the row may have left a filtered list.
 */
export async function readOneConversion(
  conversionId: number,
): Promise<ConversionRow | null> {
  const response = await apiClient.getConversion({
    page: 1,
    limit: 1,
    key: "conversion_id",
    search: String(conversionId),
  });
  const rows = (response.data ?? []) as ConversionRow[];
  return (
    rows.find((row) => String(row.conversion_id) === String(conversionId)) ??
    null
  );
}
