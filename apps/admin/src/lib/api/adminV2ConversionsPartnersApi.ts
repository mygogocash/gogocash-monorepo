/**
 * Admin redesign v2 Phase 2 pages (#4376): typed calls for the routes in
 * `packages/contracts/src/admin-v2-conversions-partners.ts`. Mock mode
 * answers from `@/lib/mockAdminV2ConversionsPartners`.
 */
import client from "@/lib/axios/client";
import {
  ADMIN_V2_CONVERSION_EXPORT_PATH,
  ADMIN_V2_MISSING_ORDER_STATS_PATH,
  ADMIN_V2_MISSING_ORDERS_PATH,
  ADMIN_V2_REJECTION_NOTE_MAP_PATH,
  ADMIN_V2_REJECTION_NOTES_MAPPED_PATH,
  ADMIN_V2_REJECTION_NOTES_UNMAPPED_PATH,
  ADMIN_V2_STUCK_RESERVATIONS_CLEAR_PATH,
  ADMIN_V2_STUCK_RESERVATIONS_PATH,
  type AdminV2ClearStuckReservationsRequest,
  type AdminV2ClearStuckReservationsResponse,
  type AdminV2ConversionExportQuery,
  type AdminV2MapRejectionNoteRequest,
  type AdminV2MapRejectionNoteResponse,
  type AdminV2MissingOrderClaim,
  type AdminV2MissingOrderListResponse,
  type AdminV2MissingOrderNoteRequest,
  type AdminV2MissingOrderStats,
  type AdminV2MissingOrderWriteResponse,
  type AdminV2MissingOrdersQuery,
  type AdminV2RejectionNotesQuery,
  type AdminV2SavedRejectionNotesResponse,
  type AdminV2StuckReservationsResponse,
  type AdminV2UnmappedRejectionNotesResponse,
} from "@gogocash/contracts";

export async function getUnmappedRejectionNotes(
  query: AdminV2RejectionNotesQuery = {},
): Promise<AdminV2UnmappedRejectionNotesResponse> {
  const { data } = await client.get<AdminV2UnmappedRejectionNotesResponse>(
    ADMIN_V2_REJECTION_NOTES_UNMAPPED_PATH,
    { params: query },
  );
  return data;
}

export async function getSavedRejectionNotes(
  query: AdminV2RejectionNotesQuery = {},
): Promise<AdminV2SavedRejectionNotesResponse> {
  const { data } = await client.get<AdminV2SavedRejectionNotesResponse>(
    ADMIN_V2_REJECTION_NOTES_MAPPED_PATH,
    { params: query },
  );
  return data;
}

export async function mapRejectionNoteType(
  body: AdminV2MapRejectionNoteRequest,
): Promise<AdminV2MapRejectionNoteResponse> {
  const { data } = await client.post<AdminV2MapRejectionNoteResponse>(
    ADMIN_V2_REJECTION_NOTE_MAP_PATH,
    body,
  );
  return data;
}

export async function getStuckReservationRows(): Promise<AdminV2StuckReservationsResponse> {
  const { data } = await client.get<AdminV2StuckReservationsResponse>(
    ADMIN_V2_STUCK_RESERVATIONS_PATH,
  );
  return data;
}

export async function clearStuckReservationRows(
  body: AdminV2ClearStuckReservationsRequest,
): Promise<AdminV2ClearStuckReservationsResponse> {
  const { data } = await client.post<AdminV2ClearStuckReservationsResponse>(
    ADMIN_V2_STUCK_RESERVATIONS_CLEAR_PATH,
    body,
  );
  return data;
}

export async function exportConversionListCsv(
  query: AdminV2ConversionExportQuery,
): Promise<string> {
  const { data } = await client.get<unknown>(ADMIN_V2_CONVERSION_EXPORT_PATH, {
    params: query,
    responseType: "text",
    transformResponse: [readText],
  });
  return csvText(data);
}

/**
 * With `responseType: "text"` axios hands the body over as a raw string, error
 * bodies included. Parse an error body (status 400 and up) so the page shows
 * the API's words; keep the raw text when it is not JSON, and keep success
 * text as it is.
 */
function readText(raw: unknown, _headers?: unknown, status?: number): unknown {
  if (typeof raw !== "string" || (status ?? 0) < 400) return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/**
 * The API sends text/csv. The admin mock route answers JSON only, so in mock
 * mode the CSV arrives as a JSON string literal (the static mock adapter
 * hands back the string itself). The file starts with the byte-order mark or
 * the header, never with a double quote, so a leading quote means JSON. A
 * browser drops a leading byte-order mark from a real response, so it is
 * dropped here too; the page adds one when it saves.
 */
function csvText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const text = raw.startsWith('"') ? (JSON.parse(raw) as string) : raw;
  return text.replace(/^\uFEFF/, "");
}

export async function getMissingOrderList(
  query: AdminV2MissingOrdersQuery = {},
): Promise<AdminV2MissingOrderListResponse> {
  const { data } = await client.get<AdminV2MissingOrderListResponse>(
    ADMIN_V2_MISSING_ORDERS_PATH,
    { params: query },
  );
  return data;
}

export async function getMissingOrderStageStats(): Promise<AdminV2MissingOrderStats> {
  const { data } = await client.get<AdminV2MissingOrderStats>(
    ADMIN_V2_MISSING_ORDER_STATS_PATH,
  );
  return data;
}

export async function getMissingOrderClaim(
  id: string,
): Promise<AdminV2MissingOrderClaim> {
  const { data } = await client.get<AdminV2MissingOrderClaim>(
    `${ADMIN_V2_MISSING_ORDERS_PATH}/${encodeURIComponent(id)}`,
  );
  return data;
}

export async function submitMissingOrderClaim(
  id: string,
): Promise<AdminV2MissingOrderWriteResponse> {
  const { data } = await client.put<AdminV2MissingOrderWriteResponse>(
    `${ADMIN_V2_MISSING_ORDERS_PATH}/${encodeURIComponent(id)}/submit`,
    {},
  );
  return data;
}

export async function addMissingOrderClaimNote(
  id: string,
  body: AdminV2MissingOrderNoteRequest,
): Promise<AdminV2MissingOrderWriteResponse> {
  const { data } = await client.post<AdminV2MissingOrderWriteResponse>(
    `${ADMIN_V2_MISSING_ORDERS_PATH}/${encodeURIComponent(id)}/notes`,
    body,
  );
  return data;
}
