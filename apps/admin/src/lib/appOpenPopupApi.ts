/**
 * App-open modal popup admin endpoints.
 *
 * Thin transport over the shared admin axios client (`@/lib/axios/client`), so
 * real mode goes through the same-origin BFF (which attaches the Nest JWT) and
 * mock mode goes through `/api/mock` — exactly like every other admin surface.
 *
 * Server-side validation (max-3 cap, duration enum, date formats,
 * `endDate >= startDate`, absolute-or-empty link) is NOT duplicated here.
 * Failures reject; callers surface them with `getApiErrorMessage`.
 */

import client from "@/lib/axios/client";
import { multipartPostConfig } from "@/lib/multipartFormHeaders";
import type {
  AppOpenPopup,
  AppOpenPopupInput,
  AppOpenPopupMediaUploadResponse,
  AppOpenPopupSetResponse,
} from "@gogocash/contracts";

/** Guarded admin set endpoint: GET reads the whole set, PUT replaces it. */
export const ADMIN_APP_OPEN_POPUPS_PATH = "/admin/app-open-popups";

/** Multipart artwork upload; returns the absolute public URL to store. */
export const ADMIN_APP_OPEN_POPUP_MEDIA_PATH = "/admin/app-open-popups/media";

/** The multipart field name the API expects. */
export const APP_OPEN_POPUP_MEDIA_FIELD = "file";

function readPopupSet(data: unknown): AppOpenPopup[] {
  const popups = (data as AppOpenPopupSetResponse | undefined)?.popups;
  return Array.isArray(popups) ? popups : [];
}

/** The WHOLE admin set — including disabled and expired popups. */
export async function fetchAdminAppOpenPopups(): Promise<AppOpenPopup[]> {
  const res = await client.get<AppOpenPopupSetResponse>(
    ADMIN_APP_OPEN_POPUPS_PATH,
  );
  return readPopupSet(res.data);
}

/** Replace-set save. Send `[]` to clear. Returns the server-confirmed set. */
export async function saveAdminAppOpenPopups(
  popups: AppOpenPopupInput[],
): Promise<AppOpenPopup[]> {
  const res = await client.put<AppOpenPopupSetResponse>(
    ADMIN_APP_OPEN_POPUPS_PATH,
    { popups },
  );
  return readPopupSet(res.data);
}

/**
 * Upload one artwork file and return the absolute public URL.
 *
 * A 200 with an empty `url` is treated as a failure: reporting success and
 * then saving `""` is exactly the silent artwork loss this endpoint replaces.
 */
export async function uploadAppOpenPopupMedia(file: File): Promise<string> {
  const formData = new FormData();
  formData.append(APP_OPEN_POPUP_MEDIA_FIELD, file);

  const res = await client.post<AppOpenPopupMediaUploadResponse>(
    ADMIN_APP_OPEN_POPUP_MEDIA_PATH,
    formData,
    multipartPostConfig(),
  );

  const url = typeof res.data?.url === "string" ? res.data.url.trim() : "";
  if (!url) {
    throw new Error(
      "The upload finished but the server returned no image URL. Please try again.",
    );
  }
  return url;
}
