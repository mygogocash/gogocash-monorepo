import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';

import {
  MISSING_ORDER_EVIDENCE_ALLOWED_MIME_TYPES,
  MISSING_ORDER_EVIDENCE_ENABLED_ENV,
  MISSING_ORDER_EVIDENCE_MAX_FILES,
  MISSING_ORDER_EVIDENCE_MAX_FILE_BYTES,
  assertMissingOrderEvidenceAcceptable,
  isMissingOrderEvidenceEnabled,
  isMissingOrderEvidenceMimeType,
  resolveMissingOrderEvidenceMaxBytes,
} from './missing-order-evidence.constraints';

/**
 * #1861 — the constraint gate the missing-order evidence path must run before a
 * byte reaches storage.
 *
 * Evidence upload is live behind the `MISSING_ORDER_EVIDENCE_ENABLED` flag
 * (founder call 2026-08-15: safety comes from decode + re-encode in
 * `neutralizeEvidenceImage`, not from the once-planned malware scan). With the
 * flag anything but '1', callers still get the 503
 * (`MISSING_ORDER_EVIDENCE_UNAVAILABLE_MESSAGE`) fence, so these rules stay
 * unit-tested here directly: whatever the flag's state, this is the behaviour
 * the upload path inherits, and it must already be correct.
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
  // #1861 slice 1 — the rollout flag. ONLY the literal string '1' opens the
  // surface; every other spelling keeps the 503 fence.
  describe('isMissingOrderEvidenceEnabled', () => {
    it('pins the env var name the founder will flip', () => {
      expect(MISSING_ORDER_EVIDENCE_ENABLED_ENV).toBe(
        'MISSING_ORDER_EVIDENCE_ENABLED',
      );
    });

    it("enables ONLY on the literal string '1'", () => {
      expect(
        isMissingOrderEvidenceEnabled({
          MISSING_ORDER_EVIDENCE_ENABLED: '1',
        } as NodeJS.ProcessEnv),
      ).toBe(true);
    });

    it.each([
      ['unset', undefined],
      ["'0'", '0'],
      ["'true'", 'true'],
      ["' 1 ' (whitespace)", ' 1 '],
      ["'yes'", 'yes'],
      ['empty string', ''],
    ])('stays dark for %s', (_label, value) => {
      const env = (
        value === undefined ? {} : { MISSING_ORDER_EVIDENCE_ENABLED: value }
      ) as NodeJS.ProcessEnv;
      expect(isMissingOrderEvidenceEnabled(env)).toBe(false);
    });
  });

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

    // #1861 slice 3 (founder-accepted 2026-08-15): HEIC/HEIF are OFF the
    // allowlist until the native picker (which converts HEIC→JPEG on pick)
    // ships. The deployed prebuilt sharp/libvips cannot decode HEVC-compressed
    // HEIC, so accepting the label would 400 at decode and bounce the whole
    // claim anyway — refusing up front gives the member a per-file reason.
    it('refuses image/heic and image/heif while the deployed sharp build cannot decode them', () => {
      expect(isMissingOrderEvidenceMimeType('image/heic')).toBe(false);
      expect(isMissingOrderEvidenceMimeType('image/heif')).toBe(false);
    });

    it('pins the allowlist to exactly the formats the deployed sharp build decodes', () => {
      expect([...MISSING_ORDER_EVIDENCE_ALLOWED_MIME_TYPES]).toEqual([
        'image/jpeg',
        'image/jpg',
        'image/png',
        'image/webp',
      ]);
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

    /*
     * #1861 slice 3 — structured per-file rejection. The human message stays
     * exactly what it was; the payload additionally carries a machine-parseable
     * { code, file, reason } so the client can map reason kinds to copy
     * instead of parsing a sentence.
     */
    describe('structured rejection payloads (#1861 slice 3)', () => {
      function catchRejection(files: Express.Multer.File[]): unknown {
        try {
          assertMissingOrderEvidenceAcceptable(files);
        } catch (error) {
          return error;
        }
        throw new Error(
          'expected assertMissingOrderEvidenceAcceptable to throw',
        );
      }

      it('names the offending file and the mime_mismatch kind on a disallowed type', () => {
        const caught = catchRejection([
          evidenceFile(),
          evidenceFile({
            originalname: 'payload.svg',
            mimetype: 'image/svg+xml',
          }),
        ]);

        expect(caught).toBeInstanceOf(BadRequestException);
        expect((caught as BadRequestException).getResponse()).toMatchObject({
          message: expect.stringContaining('payload.svg'),
          code: 'EVIDENCE_FILE_REJECTED',
          file: 'payload.svg',
          reason: 'mime_mismatch',
        });
      });

      it('keeps the pinned 413 for oversize and carries the too_large kind in its payload', () => {
        const caught = catchRejection([
          evidenceFile({
            originalname: 'huge.png',
            size: MISSING_ORDER_EVIDENCE_MAX_FILE_BYTES + 1,
          }),
        ]);

        expect(caught).toBeInstanceOf(PayloadTooLargeException);
        expect(
          (caught as PayloadTooLargeException).getResponse(),
        ).toMatchObject({
          message: expect.stringContaining('huge.png'),
          code: 'EVIDENCE_FILE_REJECTED',
          file: 'huge.png',
          reason: 'too_large',
        });
      });

      it('names the first file past the ceiling on a too_many rejection', () => {
        const caught = catchRejection(
          Array.from({ length: MISSING_ORDER_EVIDENCE_MAX_FILES + 1 }, (_, i) =>
            evidenceFile({ originalname: `receipt-${i}.png` }),
          ),
        );

        expect(caught).toBeInstanceOf(BadRequestException);
        expect((caught as BadRequestException).getResponse()).toMatchObject({
          message: `Attach at most ${MISSING_ORDER_EVIDENCE_MAX_FILES} images.`,
          code: 'EVIDENCE_FILE_REJECTED',
          file: `receipt-${MISSING_ORDER_EVIDENCE_MAX_FILES}.png`,
          reason: 'too_many',
        });
      });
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
