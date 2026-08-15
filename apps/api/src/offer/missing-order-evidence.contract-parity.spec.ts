import {
  MISSING_ORDER_EVIDENCE_ALLOWED_MIME_TYPES as CONTRACT_MIME_TYPES,
  MISSING_ORDER_EVIDENCE_MAX_FILES as CONTRACT_MAX_FILES,
  MISSING_ORDER_EVIDENCE_MAX_FILE_BYTES as CONTRACT_MAX_FILE_BYTES,
  MISSING_ORDER_EVIDENCE_REJECTED_CODE as CONTRACT_REJECTED_CODE,
  MISSING_ORDER_EVIDENCE_REJECTION_REASONS as CONTRACT_REJECTION_REASONS,
  isMissingOrderEvidenceMimeType as contractIsAllowedMimeType,
  isMissingOrderEvidenceRejectionReason as contractIsRejectionReason,
} from '@gogocash/contracts';

import { EVIDENCE_IMAGE_REJECTION_KINDS } from 'src/media/image-optimizer.service';

import {
  MISSING_ORDER_EVIDENCE_ALLOWED_MIME_TYPES as API_MIME_TYPES,
  MISSING_ORDER_EVIDENCE_MAX_FILES as API_MAX_FILES,
  MISSING_ORDER_EVIDENCE_MAX_FILE_BYTES as API_MAX_FILE_BYTES,
  MISSING_ORDER_EVIDENCE_REJECTED_CODE as API_REJECTED_CODE,
  MISSING_ORDER_EVIDENCE_REJECTION_REASONS as API_REJECTION_REASONS,
  isMissingOrderEvidenceMimeType as apiIsAllowedMimeType,
  isMissingOrderEvidenceRejectionReason as apiIsRejectionReason,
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
      // #1861 slice 3 — dropped from the allowlist on BOTH sides until the
      // native picker converts HEIC→JPEG on pick.
      'image/heic',
      'image/heif',
      '',
    ];

    for (const probe of probes) {
      expect(apiIsAllowedMimeType(probe)).toBe(
        contractIsAllowedMimeType(probe),
      );
    }
  });

  // #1861 slice 3 — the structured per-file rejection is a client-facing
  // contract too: the app maps `reason` kinds to copy, so the code and the
  // kind union must never drift between the two modules.
  it('agrees on the rejection code', () => {
    expect(API_REJECTED_CODE).toBe(CONTRACT_REJECTED_CODE);
  });

  it('agrees on the rejection-reason kinds, in the same order', () => {
    expect([...API_REJECTION_REASONS]).toEqual([...CONTRACT_REJECTION_REASONS]);
  });

  it('reaches the same reason-guard verdict on every kind and on junk', () => {
    const probes = [
      ...CONTRACT_REJECTION_REASONS,
      'MIME_MISMATCH',
      'virus',
      '',
      undefined,
      42,
    ];

    for (const probe of probes) {
      expect(apiIsRejectionReason(probe)).toBe(
        contractIsRejectionReason(probe),
      );
    }
  });

  it('every neutralizer rejection kind is a declared contract reason', () => {
    // media/ cannot import offer/ (offer already imports media), so the
    // neutralizer declares its two kinds locally; this keeps that local
    // declaration a strict subset of the contract union.
    for (const kind of EVIDENCE_IMAGE_REJECTION_KINDS) {
      expect(contractIsRejectionReason(kind)).toBe(true);
    }
  });
});
