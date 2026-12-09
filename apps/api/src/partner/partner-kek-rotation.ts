import { isHmacEnvelopeAvailable, reencryptHmacSecret } from './partner-crypto';

/** Minimal encrypted credential row needed for KEK rotation. */
export interface PartnerCredentialKekRow {
  id: string;
  credentialId: string;
  partnerKey: string;
  env: string;
  hmacSecretEncrypted: string;
}

/** Store abstraction for rotating `hmac_secret_encrypted` rows. */
export interface PartnerCredentialKekStore {
  listEncryptedCredentials(): Promise<PartnerCredentialKekRow[]>;
  updateEncryptedSecret(
    id: string,
    previousEncrypted: string,
    nextEncrypted: string,
  ): Promise<boolean>;
}

export interface PartnerKekRotationFailure {
  credentialId: string;
  partnerKey: string;
  env: string;
  reason: string;
}

export interface PartnerKekRotationReport {
  apply: boolean;
  total: number;
  alreadyCurrent: number;
  wouldReencrypt: number;
  reencrypted: number;
  skippedConcurrent: number;
  failed: number;
  failures: PartnerKekRotationFailure[];
}

/**
 * Re-encrypts `partner_credentials.hmac_secret_encrypted` rows from
 * `PARTNER_SIGNING_KEK_PREVIOUS` to `PARTNER_SIGNING_KEK`.
 *
 * Defaults to dry-run (`apply: false`) and uses compare-and-set updates so
 * concurrent rotations or credential updates never clobber newer ciphertexts.
 */
export async function rotatePartnerSigningKek(
  store: PartnerCredentialKekStore,
  options: { apply: boolean },
): Promise<PartnerKekRotationReport> {
  if (!isHmacEnvelopeAvailable()) {
    throw new Error(
      'PARTNER_SIGNING_KEK (and optional PARTNER_SIGNING_KEK_PREVIOUS) must be valid 32-byte keys before running KEK rotation.',
    );
  }

  const rows = await store.listEncryptedCredentials();
  const report: PartnerKekRotationReport = {
    apply: options.apply,
    total: rows.length,
    alreadyCurrent: 0,
    wouldReencrypt: 0,
    reencrypted: 0,
    skippedConcurrent: 0,
    failed: 0,
    failures: [],
  };

  for (const row of rows) {
    try {
      const result = reencryptHmacSecret(row.hmacSecretEncrypted);
      if (!result.changed) {
        report.alreadyCurrent += 1;
        continue;
      }
      if (!options.apply) {
        report.wouldReencrypt += 1;
        continue;
      }
      const updated = await store.updateEncryptedSecret(
        row.id,
        row.hmacSecretEncrypted,
        result.envelope,
      );
      if (updated) {
        report.reencrypted += 1;
      } else {
        report.skippedConcurrent += 1;
      }
    } catch (error) {
      report.failed += 1;
      report.failures.push({
        credentialId: row.credentialId,
        partnerKey: row.partnerKey,
        env: row.env,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return report;
}
