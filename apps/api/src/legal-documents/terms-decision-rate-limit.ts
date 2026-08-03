/**
 * Accept and Not now append to one permanent audit timeline, so both routes
 * intentionally share this authenticated-principal budget. Thirty decisions
 * per hour leaves ample room for retries while bounding a compromised account.
 */
export const TERMS_DECISION_RATE_LIMIT = {
  windowMs: 60 * 60_000,
  max: 30,
  key: 'legal:terms-decision-write',
  authenticatedPrincipal: { maxPerClient: 300 },
} as const;
