import client from "@/lib/axios/client";

/**
 * Today's per-ID re-read, moved here from Conversion lists' "Partner sync"
 * (#4207): `PATCH /admin/update-conversion/:id` re-reads one conversion from
 * Involve and stores what it reports (approver with conversion:manage). The
 * server reads one ID per request, so the page sends one request per ID. It
 * takes no body: nothing here can set a status.
 */
export async function rereadConversion(conversionId: string): Promise<void> {
  await client.patch(
    `/admin/update-conversion/${encodeURIComponent(conversionId)}`,
  );
}
