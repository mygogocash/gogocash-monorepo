import type { PartnerStatus } from './partner-program.contract';

export type PartnerCredentialEnv = 'sandbox' | 'live';

export type PartnerStatusGateResult =
  { allowed: true } | { allowed: false; message: string };

/**
 * Admin `PartnerApp.status` is the operator money brake exposed in the
 * Partners UI (draft → sandbox → live, plus suspended). Credential verify
 * alone is not enough: a suspended/draft partner with an unrevoked live
 * credential must not mint QuestOutbox rows.
 *
 * Rules:
 * - `suspended` / `draft` → block every credential env
 * - `sandbox` → sandbox credentials only (live creds require status=live)
 * - `live` → sandbox or live credentials (sandbox dry-run against prod config)
 */
export function evaluatePartnerIngestStatus(
  status: PartnerStatus | null | undefined,
  credentialEnv: PartnerCredentialEnv,
): PartnerStatusGateResult {
  if (
    status !== 'draft' &&
    status !== 'sandbox' &&
    status !== 'live' &&
    status !== 'suspended'
  ) {
    return {
      allowed: false,
      message: 'Partner status is missing or unrecognized; ingest is blocked.',
    };
  }
  if (status === 'draft' || status === 'suspended') {
    return {
      allowed: false,
      message: `Partner status "${status}" does not allow event ingest.`,
    };
  }
  if (status === 'sandbox' && credentialEnv === 'live') {
    return {
      allowed: false,
      message:
        'Partner is in sandbox status; live credentials cannot ingest until status is live.',
    };
  }
  return { allowed: true };
}
