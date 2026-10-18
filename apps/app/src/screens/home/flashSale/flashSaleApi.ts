import { resolveApiCountryParam } from "@mobile/i18n/regionCatalogFilter";

import { parseFlashSaleCurrentResponse, type FlashSaleSnapshot } from "./flashSaleModel";

/**
 * Client for the PUBLIC `GET /flash-sale/current?country=` (plan D10, S14).
 *
 * Session-less on purpose, like `appOpenPopupApi`: the bar shows to guests
 * too, so this is a plain `fetch` against the API base rather than the
 * session-bound client, and it never sends a token.
 *
 * Unlike the popup client this one THROWS a classified `FlashSaleFetchError`:
 * the `/flash-sale` page has to tell "offline" (show the last response,
 * marked stale) from "the server failed" (retry). The bar treats every
 * failure the same way — it renders nothing.
 */
export const FLASH_SALE_CURRENT_PATH = "/flash-sale/current";

/** A slow network should give up rather than hold the page's loading state. */
const FLASH_SALE_TIMEOUT_MS = 10_000;

export type FlashSaleFetchErrorKind = "network" | "http" | "malformed" | "unconfigured";

export class FlashSaleFetchError extends Error {
  constructor(
    public readonly kind: FlashSaleFetchErrorKind,
    public readonly status = 0,
  ) {
    // The message carries only the class of failure: never a URL or body.
    super(`flash_sale_${kind}${status ? `_${status}` : ""}`);
    this.name = "FlashSaleFetchError";
  }
}

/** Two-letter markets only; "SEA" and blanks omit the parameter. */
export function buildFlashSaleCurrentPath(country: string): string {
  const param = resolveApiCountryParam(country);
  if (!param || !/^[A-Z]{2}$/.test(param)) return FLASH_SALE_CURRENT_PATH;
  return `${FLASH_SALE_CURRENT_PATH}?country=${param}`;
}

export async function fetchFlashSaleCurrent({
  baseUrl,
  country,
  fetchImpl = fetch,
  now = Date.now,
  signal,
}: {
  readonly baseUrl: string;
  readonly country: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly signal?: AbortSignal;
}): Promise<FlashSaleSnapshot> {
  const origin = baseUrl.trim().replace(/\/+$/, "");
  if (!origin) throw new FlashSaleFetchError("unconfigured");

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const abort = () => controller?.abort();
  signal?.addEventListener?.("abort", abort);
  const timer = setTimeout(abort, FLASH_SALE_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetchImpl(`${origin}${buildFlashSaleCurrentPath(country)}`, {
      method: "GET",
      headers: { Accept: "application/json" },
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch {
    // Offline, DNS, TLS, timeout or cancellation: all transport.
    throw new FlashSaleFetchError("network");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", abort);
  }

  // The clock anchor: when the server's `serverNow` reached this device.
  const receivedAtMs = now();
  if (!response.ok) throw new FlashSaleFetchError("http", response.status);

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new FlashSaleFetchError("malformed", response.status);
  }
  const parsed = parseFlashSaleCurrentResponse(body);
  if (!parsed) throw new FlashSaleFetchError("malformed", response.status);
  return { response: parsed, receivedAtMs };
}
