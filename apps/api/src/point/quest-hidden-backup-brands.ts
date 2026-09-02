/**
 * Brands this Quest has switched off from its BACKUP set.
 *
 * A backup row is a brand the customer sees because the Quest stores no task
 * of its own for it — it is computed from the live Offer catalogue, not saved
 * on the Quest. So "remove this row" cannot be a delete. It is a per-Quest
 * list of Offers this campaign suppresses.
 *
 * The list is read by TWO places and they must never disagree:
 *   - the task catalogue, which decides what the customer SEES;
 *   - the merchant bonus overlay, which decides what the customer EARNS.
 * A brand that stopped rendering but kept paying would move money with nothing
 * on screen to explain it, which is exactly the fault the overlay was written
 * to fix in the other direction.
 *
 * Offer `_id` is the identity rather than the catalogue's `task_key`, because
 * the id is what both readers already hold: the catalogue queries Offers by
 * `_id`, and the scorer resolves merchant prices from those same Offer rows.
 */

/** Mongo's own shape for an ObjectId rendered as hex. */
const OBJECT_ID = /^[a-f0-9]{24}$/i;

/**
 * Same ceiling as `LEGACY_CATALOG_TASK_LIMIT`: the backup set can never be
 * longer than the catalogue it is drawn from, so a list beyond that size is
 * corruption or an attack rather than an operator's intent.
 */
const HIDDEN_BACKUP_BRAND_LIMIT = 100;

function isOfferId(value: unknown): value is string {
  return typeof value === 'string' && OBJECT_ID.test(value);
}

/**
 * Read the stored field defensively.
 *
 * A Quest saved before this feature has no field at all, and the safe reading
 * of "unknown" is that NOTHING is hidden — a wrong `[]` shows a brand that
 * should be gone, where a wrong "hide everything" would empty the customer's
 * Quest page. Anything that is not an Offer id is dropped rather than passed
 * on, because these values reach a Mongo query where a malformed id throws and
 * takes the public catalogue down for every customer.
 */
export function normalizeHiddenBackupOfferIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!isOfferId(entry)) continue;
    seen.add(entry);
    if (seen.size >= HIDDEN_BACKUP_BRAND_LIMIT) break;
  }
  return [...seen];
}

/** Drop the suppressed Offers from a catalogue slice. */
export function withoutHiddenBackupOffers<T extends { _id?: unknown }>(
  offers: readonly T[],
  hidden: readonly string[],
): T[] {
  if (hidden.length === 0) return [...offers];
  // Mongo hands back ObjectId instances and the stored list is strings, so the
  // comparison has to happen in one representation.
  const suppressed = new Set(hidden.map((id) => id.toLowerCase()));
  return offers.filter(
    (offer) => !suppressed.has(String(offer._id).toLowerCase()),
  );
}

/** Add one brand to the list, idempotently. */
export function hideBackupBrand(
  hidden: readonly string[],
  offerId: string,
): string[] {
  if (!isOfferId(offerId)) return [...hidden];
  return normalizeHiddenBackupOfferIds([...hidden, offerId]);
}
