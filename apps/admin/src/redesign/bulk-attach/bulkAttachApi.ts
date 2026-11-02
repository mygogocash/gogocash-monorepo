import {
  apiClient,
  type BulkAttachTrackingCommitResponse,
  type BulkAttachTrackingPreviewResponse,
  type BulkAttachTrackingRow,
} from "@/lib/api";

import type { ImpactFileRow } from "./bulkAttachModel";

/**
 * The server's `BulkAttachTrackingRowDto` takes any `commission_type` string
 * and refuses a wrong one per row, in its own words. The client type in
 * `@/lib/api` names only the two it accepts, so the file's word goes through
 * as written here.
 */
const asServerRows = (rows: ImpactFileRow[]) => rows as BulkAttachTrackingRow[];

/**
 * The dry run: `POST /brand/bulk-attach-tracking/preview` (Super Admin on the
 * server). Nothing is saved. Step 2 asks without the live-address tick, so the
 * answer lists every live shop address the file would change. The 1B pop-up
 * asks again with the tick on (`changeLiveAddresses`), because the server then
 * gives each live shop its new address in file order and can skip a later row
 * that asks for the same one.
 */
export function previewImpactFile(
  rows: ImpactFileRow[],
  changeLiveAddresses = false,
): Promise<BulkAttachTrackingPreviewResponse> {
  return apiClient.previewBulkAttachTracking({
    rows: asServerRows(rows),
    confirm_visible_slug_overwrite: changeLiveAddresses,
  });
}

/**
 * The apply: `POST /brand/bulk-attach-tracking/commit` (Super Admin). The
 * server runs the dry run again and writes only the matched rows; live shop
 * addresses change only when `changeLiveAddresses` is true (the 1B tick).
 */
export function applyImpactFile(
  rows: ImpactFileRow[],
  changeLiveAddresses: boolean,
): Promise<BulkAttachTrackingCommitResponse> {
  return apiClient.commitBulkAttachTracking({
    rows: asServerRows(rows),
    confirm_visible_slug_overwrite: changeLiveAddresses,
  });
}
