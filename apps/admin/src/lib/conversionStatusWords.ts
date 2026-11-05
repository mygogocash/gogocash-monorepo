/**
 * A stored conversion status in the words the redesigned list uses (#5503).
 * `yet to consume` is Involve's word for a travel booking whose stay has not
 * happened yet (#5456): open money, counted with pending. Any other stored
 * word is shown as it was, so an unknown status is never hidden.
 *
 * Decided on #5503: spellings such as `yet_to_consume` are not folded here.
 * Ingest writes Involve's trimmed lowercase word, and folding guesses would
 * hide the very feed changes the dashboard's unknown-status alert exists for.
 */
export function conversionStatusWords(stored: string): string {
  return stored.trim().toLowerCase() === "yet to consume"
    ? "Waiting for the stay"
    : stored;
}

/** The stored statuses whose money is open: still waiting on the partner. */
export const OPEN_MONEY_STATUSES: readonly string[] = [
  "pending",
  "yet to consume",
];
