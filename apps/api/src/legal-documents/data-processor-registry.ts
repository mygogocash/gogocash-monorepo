/**
 * The third parties this product transmits member personal data to, and
 * whether the live Privacy Notice names them.
 *
 * Scope is the product, not one workspace: the Privacy Notice covers whatever
 * reaches a third party, so a client-side recipient (an ads SDK bundled into
 * the app) counts exactly as much as a server-side one. `integration` says
 * which surface carries it.
 *
 * Why this exists (#2231): the notice's processor table drifted behind the
 * code, and nothing turned red. Seven integrations were shipping member data
 * to third parties that the notice never named. A registry alone would drift
 * too, so `data-processor-registry.spec.ts` pins every claim here against the
 * live notice bytes and against the filesystem.
 *
 * This registry deliberately does NOT assert that the current notice is
 * correct — it cannot, because Privacy Notice 3.1 is byte-pinned in
 * `legal-baseline-hashes.ts` and republishing is counsel-gated. What it does
 * is make the gap explicit and make *new* drift impossible: adding a processor
 * without either disclosing it or filing a waiver fails the build.
 *
 * When Privacy Notice 3.2 publishes and names these processors, the guard test
 * will demand each waiver flip to `disclosed` — so the registry updates as
 * part of the republish rather than being forgotten.
 */
export type ProcessorDisclosure =
  | { readonly state: 'disclosed' }
  | { readonly state: 'undisclosed'; readonly trackedBy: string };

export interface DataProcessor {
  /** Name as it should appear to a data subject. */
  readonly name: string;
  /** Other spellings that count as naming this processor in the notice. */
  readonly aliases?: readonly string[];
  /** Repo-relative path proving the integration is real and still present. */
  readonly integration: string;
  /** What the processor receives — for the notice's table, kept human. */
  readonly receives: string;
  readonly disclosure: ProcessorDisclosure;
}

const disclosed: ProcessorDisclosure = { state: 'disclosed' };
/** Every waiver points at the issue that must clear it. */
const undisclosed = (trackedBy: string): ProcessorDisclosure => ({
  state: 'undisclosed',
  trackedBy,
});

export const DATA_PROCESSORS: readonly DataProcessor[] = [
  // ---- Named in Privacy Notice 3.1 ----
  {
    name: 'Involve Asia',
    aliases: ['Involve'],
    integration: 'apps/api/src/involve',
    receives: 'Outbound click attribution and conversion postbacks',
    disclosure: disclosed,
  },
  {
    name: 'Optimise',
    integration: 'apps/api/src/optimise',
    receives: 'Outbound click attribution and conversion postbacks',
    disclosure: disclosed,
  },
  {
    name: 'PostHog',
    integration: 'apps/api/src/analytics/create-posthog-client.ts',
    receives: 'Consent-gated product analytics events',
    disclosure: disclosed,
  },
  {
    name: 'Firebase',
    integration: 'apps/api/src/auth/firebase-admin.provider.ts',
    receives: 'Authentication identity verification',
    disclosure: disclosed,
  },
  {
    name: 'Stripe',
    integration:
      'apps/api/src/customer-billing/stripe-customer-billing.provider.ts',
    receives: 'Membership billing identifiers and payment state',
    disclosure: disclosed,
  },

  // ---- Transmitting today, NOT named in Privacy Notice 3.1 (#2231) ----
  {
    name: 'Salt Edge',
    aliases: ['SaltEdge'],
    integration: 'apps/api/src/spend/salt-edge.client.ts',
    receives: 'Bank account connection and transaction retrieval',
    disclosure: undisclosed('#2231, #2232'),
  },
  {
    name: 'RevenueCat',
    integration: 'apps/api/src/customer-billing',
    receives: 'Store subscription entitlements and purchase webhooks',
    disclosure: undisclosed('#2231'),
  },
  {
    name: 'Google Analytics 4',
    aliases: ['Google Analytics', 'GA4'],
    integration:
      'apps/api/src/analytics/destinations/ga4-measurement-protocol.ts',
    receives: 'Server-side measurement-protocol events',
    disclosure: undisclosed('#2231'),
  },
  {
    name: 'Accesstrade',
    integration: 'apps/api/src/accesstrade',
    receives: 'Outbound click attribution and conversion postbacks',
    // Also carries the raw account id, same as Involve and Optimise (#2220),
    // and is absent from the notice's independent-controller list entirely.
    disclosure: undisclosed('#2231, #2220'),
  },
  {
    name: 'Meta Messenger',
    aliases: ['Messenger'],
    integration: 'apps/api/src/support-inbox',
    receives: 'Support conversation content and sender identity',
    disclosure: undisclosed('#2231'),
  },
  {
    name: 'Google AdMob',
    aliases: ['AdMob'],
    integration: 'apps/app/src/ads/rewardedAdGoogleAdapter.android.ts',
    receives:
      'Advertising identifier and ad-request context for rewarded ads; also in-app usage events while AdMob user metrics is enabled',
    // Provisioned 2026-09-03 (#2319): AdMob app
    // ca-app-pub-5764948750549562~7310824395 with user metrics ON. No data
    // flows yet -- EXPO_PUBLIC_ENABLE_REWARDED_ADS is 0 in every store
    // profile -- so this waiver must clear before that flag is flipped, not
    // merely before the next republish.
    disclosure: undisclosed('#2231, #2319'),
  },
  {
    name: 'Google Cloud Storage',
    aliases: ['Google Cloud', 'Google Drive'],
    integration: 'apps/api/src/media/media-original-archive.service.ts',
    receives: 'Original uploaded media archived per object',
    disclosure: undisclosed('#2231'),
  },
] as const;

/** Names/aliases that count as the notice having named this processor. */
export function processorNameTokens(
  processor: DataProcessor,
): readonly string[] {
  return [processor.name, ...(processor.aliases ?? [])];
}
