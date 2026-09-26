import type { GoGoTrackMerchant } from "./useGoGoTrackMerchants";

/**
 * #2556 — the enabled-merchant package allowlist to push to the native
 * background monitor, or `undefined` to keep the list it already stored.
 *
 * `useGoGoTrackMerchants` maps a failed catalogue fetch to `[]`, so an empty
 * result cannot be told apart from an outage. Sending `[]` would clear the
 * stored list and silence background prompts until a GoGoTrack screen reloaded
 * it; the server kill switch (GOGOTRACK_ENABLED) covers the empty-catalogue case.
 */
export function knownMerchantPackageAllowlist(
  merchants: readonly Pick<GoGoTrackMerchant, "androidPackages">[],
): string[] | undefined {
  const packages = merchants.flatMap((merchant) => merchant.androidPackages);
  return packages.length > 0 ? packages : undefined;
}
