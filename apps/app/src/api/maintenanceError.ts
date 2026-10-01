import { isMaintenanceRefusal } from "@gogocash/contracts";

/**
 * #3041 — whether a failure is the API's maintenance refusal: any 5xx whose
 * body carried the code `MAINTENANCE` (`@gogocash/contracts` maintenance.ts).
 *
 * A maintenance window clears in minutes, so every screen that sees one owes
 * the member "try again in a few minutes", never a dead end. Before this the
 * app had no such branch: a mint 503 read as the permanent reservation fence
 * and sent the member home from the shop.
 *
 * Reads the shape instead of `instanceof ApiError`, and must keep importing
 * nothing from the API client: `i18n/toastMessages` asks this question and is
 * a leaf on purpose (the client pulls in analytics, which imports copy back).
 */
export function isMaintenanceError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, status } = error as { code?: unknown; status?: unknown };
  return typeof status === "number" && isMaintenanceRefusal(status, code);
}
