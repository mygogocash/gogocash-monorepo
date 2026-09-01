import { Test, TestingModule } from '@nestjs/testing';
import { R2ObjectStorageService } from 'src/media/r2-object-storage.service';
import {
  PdpaExportRetentionService,
  parsePdpaExportObjectKey,
} from './pdpa-export-retention.service';
import {
  PDPA_EXPORT_OBJECT_PREFIX,
  SIGNED_URL_TTL_SECONDS,
} from './pdpa-export.service';

/**
 * #2227 — the sweep and the erasure purge are what stop PDPA export zips from
 * accumulating as permanent national-ID dossiers in R2. These specs pin the
 * delete path the issue found missing entirely.
 */

const BUCKET = 'gogocash-catalog-production';
const USER_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const USER_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';

const NOW = new Date('2026-09-01T12:00:00Z');
const TTL_MS = SIGNED_URL_TTL_SECONDS * 1000;

function keyFor(userId: string, uploadedAt: Date): string {
  return `${PDPA_EXPORT_OBJECT_PREFIX}${userId}/${uploadedAt.getTime()}-gogocash-data-export.zip`;
}

describe('parsePdpaExportObjectKey', () => {
  it('parses the exact shape the export upload writes', () => {
    const uploadedAt = new Date('2026-08-30T00:00:00Z');
    expect(parsePdpaExportObjectKey(keyFor(USER_A, uploadedAt))).toEqual({
      userId: USER_A,
      uploadedAtMs: uploadedAt.getTime(),
    });
  });

  it.each([
    [
      'a different prefix',
      `media/${USER_A}/1756000000000-gogocash-data-export.zip`,
    ],
    [
      'a non-hex owner segment',
      'pdpa-exports/not-a-user-id/1756000000000-x.zip',
    ],
    ['a missing timestamp', `pdpa-exports/${USER_A}/gogocash-data-export.zip`],
    [
      'a seconds-precision timestamp',
      `pdpa-exports/${USER_A}/1756000000-x.zip`,
    ],
    ['a folder marker', `pdpa-exports/${USER_A}/`],
  ])('returns null for %s', (_label, key) => {
    expect(parsePdpaExportObjectKey(key)).toBeNull();
  });
});

describe('PdpaExportRetentionService', () => {
  let service: PdpaExportRetentionService;
  let listObjectKeysStrict: jest.Mock;
  let deleteObjectStrict: jest.Mock;

  beforeEach(async () => {
    listObjectKeysStrict = jest.fn().mockResolvedValue([]);
    deleteObjectStrict = jest.fn().mockResolvedValue(undefined);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PdpaExportRetentionService,
        {
          provide: R2ObjectStorageService,
          useValue: {
            getBucketName: () => BUCKET,
            listObjectKeysStrict,
            deleteObjectStrict,
          },
        },
      ],
    }).compile();
    service = module.get(PdpaExportRetentionService);
  });

  describe('sweepExpiredExports', () => {
    it('deletes only the objects whose signed link has expired', async () => {
      const expired = keyFor(
        USER_A,
        new Date(NOW.getTime() - TTL_MS - 2 * 60 * 60 * 1000),
      );
      const fresh = keyFor(USER_B, new Date(NOW.getTime() - 60 * 1000));
      listObjectKeysStrict.mockResolvedValue([expired, fresh]);

      const result = await service.sweepExpiredExports(NOW);

      expect(listObjectKeysStrict).toHaveBeenCalledWith(
        BUCKET,
        PDPA_EXPORT_OBJECT_PREFIX,
      );
      expect(deleteObjectStrict).toHaveBeenCalledTimes(1);
      expect(deleteObjectStrict).toHaveBeenCalledWith(BUCKET, expired);
      expect(result).toEqual({
        scanned: 2,
        deleted: 1,
        kept: 1,
        unparseable: 0,
      });
    });

    it('keeps an object inside the grace window even though the TTL has passed', async () => {
      // 30 minutes past the 24h TTL, but inside the 1h sweep grace.
      const justExpired = keyFor(
        USER_A,
        new Date(NOW.getTime() - TTL_MS - 30 * 60 * 1000),
      );
      listObjectKeysStrict.mockResolvedValue([justExpired]);

      const result = await service.sweepExpiredExports(NOW);

      expect(deleteObjectStrict).not.toHaveBeenCalled();
      expect(result.kept).toBe(1);
    });

    it('never deletes a key it cannot parse, whatever its age', async () => {
      listObjectKeysStrict.mockResolvedValue([
        `${PDPA_EXPORT_OBJECT_PREFIX}unexpected-shape.zip`,
      ]);

      const result = await service.sweepExpiredExports(NOW);

      expect(deleteObjectStrict).not.toHaveBeenCalled();
      expect(result).toEqual({
        scanned: 1,
        deleted: 0,
        kept: 0,
        unparseable: 1,
      });
    });

    it('lets a provider delete failure escape rather than reporting a clean sweep', async () => {
      const expired = keyFor(USER_A, new Date(NOW.getTime() - 10 * TTL_MS));
      listObjectKeysStrict.mockResolvedValue([expired]);
      deleteObjectStrict.mockRejectedValue(new Error('r2 unreachable'));

      await expect(service.sweepExpiredExports(NOW)).rejects.toThrow(
        'r2 unreachable',
      );
    });
  });

  describe('purgeExportsForUser', () => {
    it("deletes every object under the member's prefix, fresh or not", async () => {
      const fresh = keyFor(USER_A, new Date(NOW.getTime() - 1000));
      const stale = keyFor(USER_A, new Date(NOW.getTime() - 10 * TTL_MS));
      listObjectKeysStrict.mockResolvedValue([fresh, stale]);

      const deleted = await service.purgeExportsForUser(USER_A);

      expect(listObjectKeysStrict).toHaveBeenCalledWith(
        BUCKET,
        `${PDPA_EXPORT_OBJECT_PREFIX}${USER_A}/`,
      );
      expect(deleteObjectStrict).toHaveBeenCalledWith(BUCKET, fresh);
      expect(deleteObjectStrict).toHaveBeenCalledWith(BUCKET, stale);
      expect(deleted).toBe(2);
    });

    it('accepts an ObjectId-shaped owner and scopes the prefix to its hex', async () => {
      await service.purgeExportsForUser({ toHexString: () => USER_B });

      expect(listObjectKeysStrict).toHaveBeenCalledWith(
        BUCKET,
        `${PDPA_EXPORT_OBJECT_PREFIX}${USER_B}/`,
      );
    });

    it('refuses a malformed id rather than widening the delete prefix', async () => {
      await expect(service.purgeExportsForUser('')).rejects.toThrow(
        'Invalid user id',
      );
      await expect(
        service.purgeExportsForUser('../../everything'),
      ).rejects.toThrow('Invalid user id');
      expect(listObjectKeysStrict).not.toHaveBeenCalled();
      expect(deleteObjectStrict).not.toHaveBeenCalled();
    });
  });
});
