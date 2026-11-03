import type { ConfirmFields, Preview } from "@/lib/api/moneyOperationsApi";
import client from "@/lib/axios/client";

/**
 * "Refresh these conversion IDs" as a money operation (#5211). The preview,
 * `POST /admin/money-operations/involve-reread-ids/preview`, checks head
 * office, the partner re-read switch and the IDs; it reads nothing from the
 * partner and returns the token the apply names. The apply,
 * `POST /admin/money-operations/involve-reread-ids/apply`, reads each ID again
 * from Involve with the admin's reason and a request id: the same request id
 * sent again replays the first answer instead of reading twice, and one
 * Platform activity entry records the batch. Both are approver with
 * conversion:manage, head office only. Nothing here can set a status.
 */
const BASE = "/admin/money-operations/involve-reread-ids";

/** One ID's result: read again, or why not (`not_found`, `read_failed`). */
export type IdRereadRow = {
  conversion_id: string;
  ok: boolean;
  reason?: string;
};

export type IdsRereadResult = {
  results?: IdRereadRow[];
  read?: number;
  operation_status: "completed" | "refused";
  replayed: boolean;
};

type IdsRereadSummary = {
  conversion_ids: string[];
  count: number;
  note: string;
};

/** The preview's token for these IDs; a preview without one is a failure. */
export async function previewIdsReread(
  conversionIds: readonly string[],
): Promise<string> {
  const res = await client.post<Preview<IdsRereadSummary>>(`${BASE}/preview`, {
    conversion_ids: conversionIds,
  });
  const token = res.data.preview_token;
  if (!token) throw new Error("The server sent no preview for these IDs.");
  return token;
}

export async function applyIdsReread(
  body: ConfirmFields & { conversion_ids: readonly string[] },
): Promise<IdsRereadResult> {
  const res = await client.post<IdsRereadResult>(`${BASE}/apply`, body);
  return res.data;
}
