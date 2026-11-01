/**
 * The public media buckets, one per Railway environment
 * (knowledge/delivery/media-buckets.md). Every check that must know them reads
 * this one list (#3110 review): the preview isolation gate
 * (src/offer/isolation-attestation.ts) and the partner archive's bucket
 * refusal (src/withdraw/cronjob/partner-archive-storage.ts).
 */
export const MEDIA_BUCKETS = {
  production: 'gogocash-catalog-production',
  staging: 'gogocash-catalog-staging',
} as const;
