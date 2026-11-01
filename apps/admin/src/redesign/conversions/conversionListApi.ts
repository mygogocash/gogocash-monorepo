import client from "@/lib/axios/client";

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
