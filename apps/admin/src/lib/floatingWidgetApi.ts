/**
 * Floating widget admin endpoints (v2 Home bubble, plan D11/D12).
 *
 * Thin transport over the shared admin axios client (`@/lib/axios/client`), so
 * real mode goes through the same-origin BFF and mock mode goes through
 * `/api/mock`, exactly like every other admin surface. Failures reject; callers
 * surface them with `getApiErrorMessage`.
 *
 * Unlike the app-open popup client, this one DOES check the set before sending
 * it: the plan requires that more than 3 widgets or a link the app cannot open
 * is refused in front of the operator, before any request. The rules are the
 * shared `@gogocash/contracts` validators the API runs too, so the two sides
 * cannot disagree. The media-host check needs the API's configuration and stays
 * server-side.
 */

import client from "@/lib/axios/client";
import { multipartPostConfig } from "@/lib/multipartFormHeaders";
import { MAX_ADMIN_UPLOAD_BYTES } from "@/lib/uploadLimits";
import {
  FLOATING_WIDGET_ANIMATED_MAX_BYTES,
  FLOATING_WIDGET_LABEL_MAX_LENGTH,
  FLOATING_WIDGET_PRIORITY_MAX,
  MAX_FLOATING_WIDGETS,
  isFloatingWidgetHttpsUrl,
  parseIso2,
  validateFloatingWidgetSet,
  type FloatingWidgetAdmin,
  type FloatingWidgetInput,
  type FloatingWidgetInvalidReason,
  type FloatingWidgetMediaUploadResponse,
  type FloatingWidgetSetResponse,
  type FloatingWidgetSetValidation,
} from "@gogocash/contracts";

/** Guarded per-market set: `GET` reads the whole set, `PUT` replaces it. */
export const ADMIN_FLOATING_WIDGET_PATH = "/admin/floating-widget";

/** Multipart image upload; returns the absolute public URL to store. */
export const ADMIN_FLOATING_WIDGET_MEDIA_PATH = "/admin/floating-widget/media";

/** The multipart field name the API expects. */
export const FLOATING_WIDGET_MEDIA_FIELD = "file";

/** Which image slot a file feeds: the required still, or the optional loop. */
export type FloatingWidgetMediaVariant = "static" | "animated";

const MEDIA_TYPES: Record<FloatingWidgetMediaVariant, readonly string[]> = {
  static: ["image/png", "image/webp"],
  animated: ["image/gif", "image/webp"],
};

const MEDIA_MAX_BYTES: Record<FloatingWidgetMediaVariant, number> = {
  static: MAX_ADMIN_UPLOAD_BYTES,
  animated: FLOATING_WIDGET_ANIMATED_MAX_BYTES,
};

const UNEXPECTED_RESPONSE =
  "The server returned an unexpected floating widget response. Refresh the page to try again, or contact an administrator if it continues.";

/**
 * `/admin/floating-widget/:market`. Throws on anything that is not an ISO-2
 * code, so a malformed market never reaches a request path.
 */
export function adminFloatingWidgetPath(market: string): string {
  const iso2 = parseIso2(market);
  if (!iso2) {
    throw new Error(
      "Choose a market (a two-letter country code) before loading or saving floating widgets.",
    );
  }
  return `${ADMIN_FLOATING_WIDGET_PATH}/${iso2}`;
}

/**
 * Strict read of a set response. An unexpected body throws rather than
 * yielding `[]`: this is a replace-set, so hydrating an empty form from a
 * garbled response and saving it would wipe the market's widgets.
 */
function readWidgetSet(data: unknown): FloatingWidgetAdmin[] {
  const widgets = (data as Partial<FloatingWidgetSetResponse> | undefined)
    ?.widgets;
  if (
    !Array.isArray(widgets) ||
    !widgets.every(
      (widget) =>
        widget !== null &&
        typeof widget === "object" &&
        typeof (widget as { widgetId?: unknown }).widgetId === "string",
    )
  ) {
    throw new Error(UNEXPECTED_RESPONSE);
  }
  return widgets;
}

const REASON_MESSAGES: Record<
  FloatingWidgetInvalidReason | "duplicate_widget_id",
  string
> = {
  not_object: "the widget is malformed. Refresh the page and try again.",
  invalid_widget_id:
    "the widget id is invalid. Refresh the page and try again.",
  invalid_enabled:
    "the Enabled switch has no value. Refresh the page and try again.",
  invalid_priority: `priority must be a whole number from 0 to ${FLOATING_WIDGET_PRIORITY_MAX}.`,
  invalid_label: `enter a label of 1–${FLOATING_WIDGET_LABEL_MAX_LENGTH} characters. The app reads it aloud to screen-reader users.`,
  invalid_image: "upload a static PNG or WebP image.",
  invalid_animated_image:
    "the animated image must be an https:// URL. Upload it again, or remove it.",
  invalid_motion: "pick a motion preset.",
  invalid_appearance:
    "choose a 48, 64 or 80 dp size, a supported shape and a starting corner.",
  invalid_link:
    "the destination is not one the app can open. Pick an in-app page (and its id where asked), or enter an https:// link.",
  invalid_window: "set a start and an end, with the end after the start.",
  duplicate_widget_id:
    "the widget id repeats another widget's. Refresh the page and try again.",
};

/**
 * Plain-language copy for one widget's problem, numbered from 1 so it matches
 * the "Widget N of 3" headings.
 */
export function describeFloatingWidgetProblem(
  reason: FloatingWidgetInvalidReason | "duplicate_widget_id",
  index: number,
): string {
  return `Widget ${index + 1}: ${REASON_MESSAGES[reason]}`;
}

/** Copy for a set-level validation result, or null when the set is valid. */
export function describeFloatingWidgetSetProblem(
  result: FloatingWidgetSetValidation,
): string | null {
  if (result.ok) return null;
  if (!("index" in result)) {
    return `A market can have at most ${MAX_FLOATING_WIDGETS} floating widgets. Remove one, then save.`;
  }
  return describeFloatingWidgetProblem(result.reason, result.index);
}

/** The WHOLE admin set for one market, including disabled and ended widgets. */
export async function fetchAdminFloatingWidgets(
  market: string,
): Promise<FloatingWidgetAdmin[]> {
  const res = await client.get<FloatingWidgetSetResponse>(
    adminFloatingWidgetPath(market),
  );
  return readWidgetSet(res.data);
}

/**
 * Replace-set save; send `[]` to clear the market. The set is validated with
 * the shared contract first and refused WITHOUT a request when it breaks a
 * rule (more than 3 widgets, a link the app cannot open, a bad window…).
 * Returns the server-confirmed set.
 */
export async function saveAdminFloatingWidgets(
  market: string,
  widgets: FloatingWidgetInput[],
): Promise<FloatingWidgetAdmin[]> {
  const path = adminFloatingWidgetPath(market);
  const problem = describeFloatingWidgetSetProblem(
    validateFloatingWidgetSet(widgets),
  );
  if (problem) throw new Error(problem);

  const res = await client.put<FloatingWidgetSetResponse>(path, { widgets });
  return readWidgetSet(res.data);
}

/**
 * Why a picked file cannot be used for this slot, or null when it can. The
 * static image is a PNG or WebP (the app's Reduce Motion fallback); the
 * animated one is a GIF or WebP of at most 300 KB.
 */
export function floatingWidgetMediaProblem(
  file: File,
  variant: FloatingWidgetMediaVariant,
): string | null {
  if (!MEDIA_TYPES[variant].includes(file.type)) {
    return variant === "static"
      ? "The static image must be a PNG or WebP file. Export it in one of those formats, then try again."
      : "The animated image must be a GIF or WebP file. Export it in one of those formats, then try again.";
  }
  if (file.size > MEDIA_MAX_BYTES[variant]) {
    return variant === "static"
      ? "That image is too large (over 32 MB). Compress it or export a smaller PNG/WebP, then try again."
      : `The animated image is over ${FLOATING_WIDGET_ANIMATED_MAX_BYTES / 1024} KB. Compress it or shorten the loop, then try again.`;
  }
  return null;
}

/**
 * Upload one image and return its absolute https URL. The file is checked
 * first and refused without a request when it does not fit the slot. A 200
 * with no usable https URL is a failure: reporting success and then saving
 * `""` would be a silent artwork loss.
 *
 * The slot goes in `?kind=` so the API applies that slot's rules to the
 * sniffed bytes. Left out, the API infers the slot from the file, and an
 * animated WebP picked for the still slot would be accepted and saved as the
 * Reduce Motion fallback.
 */
export async function uploadFloatingWidgetMedia(
  file: File,
  variant: FloatingWidgetMediaVariant,
): Promise<string> {
  const problem = floatingWidgetMediaProblem(file, variant);
  if (problem) throw new Error(problem);

  const formData = new FormData();
  formData.append(FLOATING_WIDGET_MEDIA_FIELD, file);

  const res = await client.post<FloatingWidgetMediaUploadResponse>(
    `${ADMIN_FLOATING_WIDGET_MEDIA_PATH}?kind=${variant}`,
    formData,
    multipartPostConfig(),
  );

  const url = typeof res.data?.url === "string" ? res.data.url.trim() : "";
  if (!isFloatingWidgetHttpsUrl(url)) {
    throw new Error(
      "The upload finished but the server returned no usable https image URL. Please try again, or contact an administrator if it continues.",
    );
  }
  return url;
}
