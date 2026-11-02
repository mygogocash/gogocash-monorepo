import {
  ADMIN_V2_TRANSACTIONS_PATH,
  type AdminV2TransactionType,
  type AdminV2TransactionsQuery,
} from "@gogocash/contracts";

import client from "@/lib/axios/client";

/**
 * Export (`GET /admin/transactions/export`, support and up): the list's
 * filters, newest first, cut at the list route's 100 rows. The API sends
 * text/csv. The admin mock still answers the older `{ csv }` shape from
 * mockAdminFeatures.ts, so both are read; anything else is no file. A browser
 * drops a leading byte-order mark, so it is dropped here too; the page adds
 * one when it saves.
 */
export async function exportTransactionsCsv(
  query: Omit<AdminV2TransactionsQuery, "page" | "limit">,
): Promise<string> {
  const { data } = await client.get<unknown>(
    `${ADMIN_V2_TRANSACTIONS_PATH}/export`,
    { params: query },
  );
  if (typeof data === "string") return data.replace(/^\uFEFF/, "");
  if (
    data &&
    typeof data === "object" &&
    typeof (data as { csv?: unknown }).csv === "string"
  ) {
    return (data as { csv: string }).csv;
  }
  throw new Error("The server sent no file.");
}

/**
 * One transaction as stored now (`GET /admin/transactions/:id`, viewer and
 * up, the admin's countries apply): the list's row plus the stored record as
 * `raw`, which carries the system's own `flag_reason`. Read through
 * `readFlagState`; returned as it came.
 */
export async function getTransactionRecord(id: string): Promise<unknown> {
  const { data } = await client.get<unknown>(
    `${ADMIN_V2_TRANSACTIONS_PATH}/${encodeURIComponent(id)}`,
  );
  return data;
}

export type TransactionFlagInput = {
  id: string;
  type: AdminV2TransactionType;
  flagged: boolean;
  /** Trimmed, 1 to 500 characters: the API refuses anything else. */
  reason: string;
};

/**
 * Flag or Remove flag (`PUT /admin/transactions/:id/flag`, approver with
 * conversion:manage). The API's DTO reads exactly these three fields; it
 * keeps the note as `admin_flag_reason` and writes Platform activity. The
 * answer is the row as the API maps it now.
 */
export async function setTransactionFlag({
  id,
  type,
  flagged,
  reason,
}: TransactionFlagInput): Promise<unknown> {
  const { data } = await client.put<unknown>(
    `${ADMIN_V2_TRANSACTIONS_PATH}/${encodeURIComponent(id)}/flag`,
    { type, flagged, reason },
  );
  return data;
}
