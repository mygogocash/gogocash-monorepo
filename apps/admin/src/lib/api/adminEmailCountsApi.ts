import {
  ADMIN_V2_EMAIL_COUNTS_PATH,
  type AdminV2EmailCountsResponse,
} from "@gogocash/contracts";

import client from "@/lib/axios/client";

/**
 * #5723 (email slice 2.3): `GET /admin/emails/counts`, the last 30 Bangkok
 * days of both delivery ledgers per message and channel. Head office only on
 * the server (403 `EMAIL_COUNTS_COUNTRY_SCOPED`), and 503
 * `EMAIL_COUNTS_INDEX_NOT_READY` until its index is built; the page shows
 * both in the server's words, with no Try again. Counts only: no member id.
 */
export async function getEmailCounts(): Promise<AdminV2EmailCountsResponse> {
  const { data } = await client.get<AdminV2EmailCountsResponse>(
    ADMIN_V2_EMAIL_COUNTS_PATH,
  );
  return data;
}
