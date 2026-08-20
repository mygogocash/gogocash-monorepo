import {
  offerIsReadable,
  tokensFromOffer,
  type AdminCountrySet,
} from 'src/admin/scope/admin-geo-scope';

/**
 * A quest is visible when any task offer is readable in countrySet.
 * Quests with no populated offers stay HQ-only.
 */
export function questVisibleToCountrySet(
  quest: { tasks?: Array<{ offer?: unknown }> },
  countrySet: AdminCountrySet,
): boolean {
  const offers = (quest.tasks ?? [])
    .map((task) => task.offer)
    .filter(
      (offer): offer is { countries_iso?: string[]; countries?: string } =>
        Boolean(offer) && typeof offer === 'object',
    );
  if (offers.length === 0) return false;
  return offers.some((offer) =>
    offerIsReadable(tokensFromOffer(offer), countrySet),
  );
}
