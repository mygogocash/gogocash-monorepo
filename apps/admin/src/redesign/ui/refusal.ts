import {
  friendlyStatusMessage,
  getApiErrorMessage,
} from "@/lib/getApiErrorMessage";

/**
 * The redesign's one check for a request the server refused (#5363): a 403.
 * The admin's role or markets do not cover it, and trying again cannot change
 * the answer, so a page shows the server's words with no Try again (the page
 * checklist's rule 11; `RefusalLine` draws a refused read). Anything else is
 * not a refusal: a 400, 401, 404, 429, 5xx, an edge page, a timeout or no
 * answer at all can read differently next time, and keeps Try again.
 *
 * The admin client rejects with the response itself, `status` on top
 * (`lib/axios/client.ts`); a raw axios error carries it on `response`. Both
 * are read here, so no page keeps its own copy (`refusal.test.ts` pins that).
 */
export function isRefusal(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const status =
    (error as { response?: { status?: unknown } | null }).response?.status ??
    (error as { status?: unknown }).status;
  return status === 403;
}

/**
 * What a refusal says: the server's own words, or, when the 403 carries none
 * (an empty body or an HTML page from the proxy), the app's plain
 * no-permission line. Never "The server did not answer.": it did, and it said
 * no (#5363).
 */
export function refusalWords(error: unknown): string {
  return getApiErrorMessage(error, friendlyStatusMessage(403));
}
