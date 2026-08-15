import {
  MISSING_ORDER_EVIDENCE_ALLOWED_MIME_TYPES as CONTRACT_MIME_TYPES,
  MISSING_ORDER_EVIDENCE_MAX_FILES as CONTRACT_MAX_FILES,
  MISSING_ORDER_EVIDENCE_MAX_FILE_BYTES as CONTRACT_MAX_FILE_BYTES,
  isMissingOrderEvidenceMimeType as contractIsAllowedMimeType,
} from '@gogocash/contracts';

import {
  MISSING_ORDER_EVIDENCE_ALLOWED_MIME_TYPES as API_MIME_TYPES,
  MISSING_ORDER_EVIDENCE_MAX_FILES as API_MAX_FILES,
  MISSING_ORDER_EVIDENCE_MAX_FILE_BYTES as API_MAX_FILE_BYTES,
  isMissingOrderEvidenceMimeType as apiIsAllowedMimeType,
} from './missing-order-evidence.constraints';

/**
 * The API duplicates the evidence constraints instead of importing the contract
 * values, because it consumes `@gogocash/contracts` for TYPES only and must not
 * take a runtime dependency on it (the SWC build cannot load that
 * source-consumed package). This file is the fence that keeps the two identical —
 * same convention as `admin/notifications/admin-notification-key.contract-parity.spec.ts`
 * and `point/quest-media-slots.contract-parity.spec.ts`.
 *
 * Drift here is not cosmetic: the client sizes its picker and its copy from the
 * contract, the server enforces the API copy. A silent split is the exact bug
 * #1861 found — the app promised 5 files / 5 MB while the server accepted
 * 10 files / 10 MB.
 */
describe('missing order evidence contract parity', () => {
  it('agrees on the file-count ceiling', () => {
    expect(API_MAX_FILES).toBe(CONTRACT_MAX_FILES);
  });

  it('agrees on the per-file byte ceiling', () => {
    expect(API_MAX_FILE_BYTES).toBe(CONTRACT_MAX_FILE_BYTES);
  });

  it('agrees on the mime allowlist, in the same order', () => {
    expect([...API_MIME_TYPES]).toEqual([...CONTRACT_MIME_TYPES]);
  });

  it('reaches the same verdict on every declared type and on the notable refusals', () => {
    const probes = [
      ...CONTRACT_MIME_TYPES,
      'image/svg+xml',
      'application/pdf',
      'application/octet-stream',
      'text/html',
      'IMAGE/PNG',
      'image/jpeg; charset=binary',
      '',
    ];

    for (const probe of probes) {
      expect(apiIsAllowedMimeType(probe)).toBe(
        contractIsAllowedMimeType(probe),
      );
    }
  });
});
