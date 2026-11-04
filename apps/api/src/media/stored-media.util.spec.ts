import { BadRequestException } from '@nestjs/common';

import {
  buildGcsPublicUrl,
  buildCommandOwnedMediaObjectKey,
  buildReadableMediaOriginalName,
  buildLocalMediaRef,
  classifyStoredMediaValue,
  isLegacyGoogleDriveFileId,
  isObjectKeyInMediaFolder,
  parseGcsPublicUrl,
  parseLocalMediaRef,
  rewriteGcsPublicUrlToR2,
} from './stored-media.util';

describe('stored-media.util', () => {
  describe('buildCommandOwnedMediaObjectKey', () => {
    it('is deterministic for a command, payload hash, and original extension', () => {
      const first = buildCommandOwnedMediaObjectKey(
        'categories',
        'policy-save:ABC-123',
        'attempt-A',
        'a'.repeat(64),
        'Default Banner.PNG',
      );
      const second = buildCommandOwnedMediaObjectKey(
        'categories',
        'policy-save:ABC-123',
        'attempt-A',
        'a'.repeat(64),
        'renamed.PNG',
      );

      expect(first).toBe(second);
      expect(first).toMatch(
        new RegExp(
          `^categories/policy-save-abc-123-[a-f0-9]{16}/attempt-a-[a-f0-9]{16}/${'a'.repeat(64)}\\.png$`,
        ),
      );
    });

    it('keeps slug-colliding owner keys cryptographically distinct', () => {
      const spaced = buildCommandOwnedMediaObjectKey(
        'categories',
        'owner key',
        'attempt-a',
        'a'.repeat(64),
        'x.png',
      );
      const dashed = buildCommandOwnedMediaObjectKey(
        'categories',
        'owner-key',
        'attempt-a',
        'a'.repeat(64),
        'x.png',
      );
      expect(spaced).not.toBe(dashed);
    });

    it('rejects an unsafe or malformed digest instead of generating a broad key', () => {
      expect(() =>
        buildCommandOwnedMediaObjectKey(
          'categories',
          '../',
          'attempt-a',
          'not-a-hash',
          'x',
        ),
      ).toThrow('Invalid command-owned media identity');
    });

    it('keeps retry attempts cryptographically distinct for the same request and bytes', () => {
      const attemptA = buildCommandOwnedMediaObjectKey(
        'categories',
        'policy-save-1',
        'attempt-a',
        'a'.repeat(64),
        'default.png',
      );
      const attemptB = buildCommandOwnedMediaObjectKey(
        'categories',
        'policy-save-1',
        'attempt-b',
        'a'.repeat(64),
        'default.png',
      );
      expect(attemptB).not.toBe(attemptA);
    });

    it('groups readable brand media by brand, offer, and role without weakening immutable identity', () => {
      const originalName = buildReadableMediaOriginalName(
        'TikTok Shop/68e360b8d1a55e0e7f455ba4/Banner',
        'source artwork.PNG',
      );
      const key = buildCommandOwnedMediaObjectKey(
        'brand-banners',
        'offer-media:68e360b8d1a55e0e7f455ba4:request-1:banner',
        'attempt-a',
        'a'.repeat(64),
        originalName,
      );

      expect(originalName).toBe(
        'readable-media-v1--tiktok-shop--68e360b8d1a55e0e7f455ba4--banner.png',
      );
      expect(key).toMatch(
        new RegExp(
          `^brand-banners/tiktok-shop/68e360b8d1a55e0e7f455ba4/banner/[a-f0-9]{16}-[a-f0-9]{16}-${'a'.repeat(64)}\\.png$`,
        ),
      );
    });

    it('rejects an empty readable media path instead of falling back to a broad prefix', () => {
      expect(() => buildReadableMediaOriginalName('../', 'logo.png')).toThrow(
        'Invalid readable media path',
      );
    });

    // The uploaded file name is client-controlled. A name that borrows the
    // reserved readable prefix with a malformed path is a bad upload (400),
    // not a server fault (500) that pages on-call.
    it('rejects a client file name with a malformed readable prefix as a 400', () => {
      const build = () =>
        buildCommandOwnedMediaObjectKey(
          'brand-banners',
          'offer-media:request-1:banner',
          'attempt-a',
          'a'.repeat(64),
          'readable-media-v1--a--b--c--d--e--f--g.png',
        );

      expect(build).toThrow(BadRequestException);
      expect(build).toThrow('Invalid readable media path');
    });

    it('rejects a readable prefix whose encoding does not round-trip as a 400', () => {
      expect(() =>
        buildCommandOwnedMediaObjectKey(
          'brand-banners',
          'offer-media:request-1:banner',
          'attempt-a',
          'a'.repeat(64),
          'readable-media-v1--Tiktok Shop.png',
        ),
      ).toThrow(BadRequestException);
    });

    it('rejects an empty readable media key path as a 400', () => {
      expect(() => buildReadableMediaOriginalName('../', 'logo.png')).toThrow(
        BadRequestException,
      );
    });
  });

  describe('parseGcsPublicUrl', () => {
    it('rewriteGcsPublicUrlToR2 > given gcs url > then returns r2 url with same object key', () => {
      expect(
        rewriteGcsPublicUrlToR2(
          'https://storage.googleapis.com/gogocash-catalog-staging/brands/123-logo.png',
          'https://media-staging.gogocash.co',
        ),
      ).toBe('https://media-staging.gogocash.co/brands/123-logo.png');
    });

    it('parseGcsPublicUrl > given storage.googleapis.com URL > then returns bucket and object key', () => {
      expect(
        parseGcsPublicUrl(
          'https://storage.googleapis.com/gogocash-catalog-staging/banner-home/123-banner.png',
        ),
      ).toEqual({
        bucket: 'gogocash-catalog-staging',
        objectKey: 'banner-home/123-banner.png',
      });
    });

    it('parseGcsPublicUrl > given a Google Drive file id > then returns null', () => {
      expect(parseGcsPublicUrl('1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh')).toBeNull();
    });
  });

  describe('isLegacyGoogleDriveFileId', () => {
    it('isLegacyGoogleDriveFileId > given a bare drive id > then returns true', () => {
      expect(
        isLegacyGoogleDriveFileId('1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh'),
      ).toBe(true);
    });

    it('isLegacyGoogleDriveFileId > given a GCS public URL > then returns false', () => {
      expect(
        isLegacyGoogleDriveFileId(
          'https://storage.googleapis.com/gogocash-catalog-staging/banner-home/x.png',
        ),
      ).toBe(false);
    });
  });

  describe('buildGcsPublicUrl', () => {
    it('buildGcsPublicUrl > given bucket base and object key > then joins path segments', () => {
      expect(
        buildGcsPublicUrl(
          'https://storage.googleapis.com/gogocash-catalog-staging',
          'banner-home/1.png',
        ),
      ).toBe(
        'https://storage.googleapis.com/gogocash-catalog-staging/banner-home/1.png',
      );
    });
  });

  describe('local media refs', () => {
    it('buildLocalMediaRef > given object key > then prefixes local-media', () => {
      expect(buildLocalMediaRef('banner-home/1.png')).toBe(
        'local-media:banner-home/1.png',
      );
    });

    it('parseLocalMediaRef > given local ref > then returns object key', () => {
      expect(parseLocalMediaRef('local-media:banner-home/1.png')).toBe(
        'banner-home/1.png',
      );
    });
  });

  describe('classifyStoredMediaValue', () => {
    it('classifyStoredMediaValue > given values > then buckets empty/gcs/local/drive/other', () => {
      expect(classifyStoredMediaValue(null)).toBe('empty');
      expect(
        classifyStoredMediaValue(
          'https://storage.googleapis.com/gogocash-catalog-staging/banner-home/x.png',
        ),
      ).toBe('gcs');
      expect(classifyStoredMediaValue('local-media:banner-home/x.png')).toBe(
        'local',
      );
      expect(
        classifyStoredMediaValue('1wqlSrCi2LQ2Q6NohLnWbtpvbvO17_yKh'),
      ).toBe('drive_id');
      expect(classifyStoredMediaValue('uploads/mock.png')).toBe('other');
    });
  });
  describe('isObjectKeyInMediaFolder', () => {
    it('given a key directly under the folder > then it is in the folder', () => {
      expect(
        isObjectKeyInMediaFolder(
          'profile-avatars/1700000000000-me.webp',
          'profile-avatars',
        ),
      ).toBe(true);
    });

    it('given a GCS-migrated copy of a folder key > then it is in the folder', () => {
      expect(
        isObjectKeyInMediaFolder(
          'gcs/gogocash-abc123/profile-avatars/1700000000000-me.webp',
          'profile-avatars',
        ),
      ).toBe(true);
    });

    it('given a key in another folder > then it is not in the folder', () => {
      expect(
        isObjectKeyInMediaFolder(
          'withdraw-slips/1700000000000-slip.png',
          'profile-avatars',
        ),
      ).toBe(false);
      expect(
        isObjectKeyInMediaFolder(
          'pdpa-exports/0123456789abcdef01234567/1700000000000-gogocash-data-export.zip',
          'profile-avatars',
        ),
      ).toBe(false);
    });

    it('given dot segments, backslashes, a bare folder or a look-alike folder > then it is not in the folder', () => {
      for (const key of [
        'profile-avatars/../withdraw-slips/x.png',
        'profile-avatars/./x.png',
        'profile-avatars\\x.png',
        'profile-avatars/',
        'profile-avatars',
        'profile-avatars-evil/x.png',
        'gcs/b/../profile-avatars/x.png',
        '',
      ]) {
        expect(isObjectKeyInMediaFolder(key, 'profile-avatars')).toBe(false);
      }
    });

    it('given a folder override with upper case > then it matches the slug the uploader writes', () => {
      expect(
        isObjectKeyInMediaFolder('custom-avatars/1-x.png', 'Custom Avatars'),
      ).toBe(true);
    });
  });
});
