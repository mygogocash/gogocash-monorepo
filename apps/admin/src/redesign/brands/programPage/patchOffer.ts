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

/**
 * #6498: PATCH /admin/offer/:id/upsize, the upsize-only save. Any admin who
 * manages brands may call it; it takes upsize fields only.
 */
export async function patchOfferUpsize(
  offerId: string,
  body: FormData,
): Promise<void> {
  await client.patch(
    `/admin/offer/${encodeURIComponent(offerId)}/upsize`,
    body,
  );
}
