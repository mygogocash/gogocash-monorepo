import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';

import {
  MISSING_ORDER_EVIDENCE_ALLOWED_MIME_TYPES,
  MISSING_ORDER_EVIDENCE_MAX_FILES,
  MISSING_ORDER_EVIDENCE_MAX_FILE_BYTES,
  assertMissingOrderEvidenceAcceptable,
  isMissingOrderEvidenceMimeType,
  resolveMissingOrderEvidenceMaxBytes,
} from './missing-order-evidence.constraints';

/**
 * #1861 — the constraint gate the missing-order evidence path must run before a
 * byte reaches storage.
 *
 * Evidence upload itself is fenced off (`MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE`,
 * 503) until malware scanning exists, so these rules are armed rather than live.
 * They are unit-tested here directly precisely BECAUSE the fence hides them from
 * an end-to-end path: the day someone lifts the fence, this is the behaviour they
 * inherit, and it must already be correct.
 */
function evidenceFile(
  overrides: Partial<Express.Multer.File> = {},
): Express.Multer.File {
  return {
    originalname: 'receipt.png',
    mimetype: 'image/png',
    size: 1024,
    ...overrides,
  } as Express.Multer.File;
}

describe('missing order evidence constraints', () => {
  describe('isMissingOrderEvidenceMimeType', () => {
    it.each(MISSING_ORDER_EVIDENCE_ALLOWED_MIME_TYPES.map((type) => [type]))(
      'accepts the declared type %s',
      (type) => {
        expect(isMissingOrderEvidenceMimeType(type)).toBe(true);
      },
    );

    it('normalizes case and multipart parameters before matching', () => {
      expect(isMissingOrderEvidenceMimeType('IMAGE/PNG')).toBe(true);
      expect(isMissingOrderEvidenceMimeType('  image/jpeg  ')).toBe(true);
      expect(isMissingOrderEvidenceMimeType('image/jpeg; charset=binary')).toBe(
        true,
      );
    });

    // The one exclusion that matters most: an admin reviewing a claim streams
    // these objects back through /admin/stored-media/stream. An SVG is a script
    // carrier, and nothing in this pipeline re-encodes it — image-optimizer
    // deliberately skips private evidence folders.
    it('refuses image/svg+xml even though it is nominally an image', () => {
      expect(isMissingOrderEvidenceMimeType('image/svg+xml')).toBe(false);
    });

    it.each([
      ['a document', 'application/pdf'],
      ['markup', 'text/html'],
      ['an unlabelled part', 'application/octet-stream'],
      ['a wildcard', 'image/*'],
      ['an empty string', ''],
      ['a prefix probe', 'image/pngX'],
    ])('refuses %s', (_label, value) => {
      expect(isMissingOrderEvidenceMimeType(value)).toBe(false);
    });

    it.each([[undefined], [null], [42], [{}], [['image/png']]])(
      'refuses the non-string %p without throwing',
      (value) => {
        expect(isMissingOrderEvidenceMimeType(value)).toBe(false);
      },
    );
  });

  describe('resolveMissingOrderEvidenceMaxBytes', () => {
    it('caps at the evidence budget when the platform budget is looser', () => {
      expect(
        resolveMissingOrderEvidenceMaxBytes({
          MEDIA_MAX_UPLOAD_BYTES: String(20 * 1024 * 1024),
        } as NodeJS.ProcessEnv),
      ).toBe(MISSING_ORDER_EVIDENCE_MAX_FILE_BYTES);
    });

    it('honours a tighter platform budget, so lowering the global cap still binds', () => {
      expect(
        resolveMissingOrderEvidenceMaxBytes({
          MEDIA_MAX_UPLOAD_BYTES: String(2 * 1024 * 1024),
        } as NodeJS.ProcessEnv),
      ).toBe(2 * 1024 * 1024);
    });

    it('falls back to the evidence budget when nothing is configured', () => {
      expect(resolveMissingOrderEvidenceMaxBytes({} as NodeJS.ProcessEnv)).toBe(
        MISSING_ORDER_EVIDENCE_MAX_FILE_BYTES,
      );
    });
  });

  describe('assertMissingOrderEvidenceAcceptable', () => {
    it.each([[undefined], [[]]])(
      'accepts %p, so a claim with no attachments is never blocked',
      (files) => {
        expect(() =>
          assertMissingOrderEvidenceAcceptable(
            files as Express.Multer.File[] | undefined,
          ),
        ).not.toThrow();
      },
    );

    it('accepts a full set at the declared ceiling', () => {
      const files = Array.from(
        { length: MISSING_ORDER_EVIDENCE_MAX_FILES },
        () => evidenceFile(),
      );

      expect(() => assertMissingOrderEvidenceAcceptable(files)).not.toThrow();
    });

    it('refuses one file past the ceiling', () => {
      const files = Array.from(
        { length: MISSING_ORDER_EVIDENCE_MAX_FILES + 1 },
        () => evidenceFile(),
      );

      expect(() => assertMissingOrderEvidenceAcceptable(files)).toThrow(
        BadRequestException,
      );
    });

    it('refuses a disallowed type and names the offending file', () => {
      const files = [
        evidenceFile(),
        evidenceFile({
          originalname: 'payload.svg',
          mimetype: 'image/svg+xml',
        }),
      ];

      expect(() => assertMissingOrderEvidenceAcceptable(files)).toThrow(
        /payload\.svg/,
      );
      expect(() => assertMissingOrderEvidenceAcceptable(files)).toThrow(
        BadRequestException,
      );
    });

    it('refuses a file over the byte budget', () => {
      const files = [
        evidenceFile({ size: MISSING_ORDER_EVIDENCE_MAX_FILE_BYTES + 1 }),
      ];

      expect(() => assertMissingOrderEvidenceAcceptable(files)).toThrow(
        PayloadTooLargeException,
      );
    });

    it('refuses a file over a tightened platform budget', () => {
      const files = [evidenceFile({ size: 3 * 1024 * 1024 })];

      expect(() =>
        assertMissingOrderEvidenceAcceptable(files, {
          MEDIA_MAX_UPLOAD_BYTES: String(2 * 1024 * 1024),
        } as NodeJS.ProcessEnv),
      ).toThrow(PayloadTooLargeException);
    });

    it('refuses a non-array, so a forged array-like cannot walk past the loop', () => {
      const forged = {
        length: 1,
        0: evidenceFile({ mimetype: 'application/pdf' }),
      } as unknown as Express.Multer.File[];

      expect(() => assertMissingOrderEvidenceAcceptable(forged)).toThrow(
        BadRequestException,
      );
    });
  });
});
