import client from "@/lib/axios/client";

/** PATCH /admin/update-offer/:id, the same multipart save as today's form. */
export async function patchOffer(
  offerId: string,
  body: FormData,
): Promise<void> {
  await client.patch(
    `/admin/update-offer/${encodeURIComponent(offerId)}`,
    body,
  );
}
