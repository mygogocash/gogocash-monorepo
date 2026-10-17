import { HttpException } from '@nestjs/common';
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';

import { R2ObjectStorageService } from './r2-object-storage.service';

jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: jest.fn(),
}));

const file = (
  originalname: string,
  mimetype = 'image/png',
): Express.Multer.File =>
  ({
    originalname,
    mimetype,
    buffer: Buffer.from('bytes'),
  }) as Express.Multer.File;

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
]);
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

describe('R2ObjectStorageService', () => {
  let service: R2ObjectStorageService;
  let send: jest.SpyInstance;
  const ENV = {
    R2_BUCKET: 'gogocash-catalog-staging-abc',
    R2_ENDPOINT: 'https://acct.r2.cloudflarestorage.com',
    R2_PUBLIC_BASE_URL: 'https://media-staging.gogocash.co',
    R2_ACCESS_KEY_ID: 'key-id',
    R2_SECRET_ACCESS_KEY: 'secret',
  };
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const [k, v] of Object.entries(ENV)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
    saved.MEDIA_STORAGE_DRIVER = process.env.MEDIA_STORAGE_DRIVER;
    send = jest
      .spyOn(S3Client.prototype, 'send')
      .mockResolvedValue({} as never);
    service = new R2ObjectStorageService();
  });

  afterEach(() => {
    send.mockRestore();
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k] as string;
    }
  });

  describe('ownsUrl', () => {
    it('is true only for urls under the configured public base', () => {
      expect(
        service.ownsUrl('https://media-staging.gogocash.co/brands/x.png'),
      ).toBe(true);
      expect(
        service.ownsUrl(
          'https://storage.googleapis.com/gogocash-catalog-staging/brands/x.png',
        ),
      ).toBe(false);
      expect(service.ownsUrl('https://evil.example.com/brands/x.png')).toBe(
        false,
      );
    });

    it('owns nothing when no public base is configured', () => {
      delete process.env.R2_PUBLIC_BASE_URL;
      expect(
        service.ownsUrl('https://media-staging.gogocash.co/brands/x.png'),
      ).toBe(false);
    });
  });

  describe('uploadFile', () => {
    it('throws 503 with leak-free copy when R2 is not configured', async () => {
      delete process.env.R2_ACCESS_KEY_ID;
      await expect(
        service.uploadFile(file('logo.png'), 'brands'),
      ).rejects.toThrow(
        'Media storage is temporarily unavailable. Please try again later or contact support.',
      );
      expect(send).not.toHaveBeenCalled();
    });

    it('throws leak-free copy when uploads are disabled by env flag', async () => {
      process.env.MEDIA_UPLOAD_DISABLED = 'true';
      try {
        await expect(
          service.uploadFile(file('logo.png'), 'brands'),
        ).rejects.toThrow(
          'Media uploads are currently disabled. Please try again later or contact an administrator.',
        );
        expect(send).not.toHaveBeenCalled();
      } finally {
        delete process.env.MEDIA_UPLOAD_DISABLED;
      }
    });

    it('rejects oversized uploads with a friendly MB limit (no raw byte count)', async () => {
      const prev = process.env.MEDIA_MAX_UPLOAD_BYTES;
      process.env.MEDIA_MAX_UPLOAD_BYTES = String(1024 * 1024);
      const big = {
        originalname: 'big.png',
        mimetype: 'image/png',
        buffer: Buffer.alloc(1024 * 1024 + 1),
      } as Express.Multer.File;
      try {
        await expect(service.uploadFile(big, 'brands')).rejects.toThrow(
          'This file is too large. Please upload a file under 1 MB.',
        );
        expect(send).not.toHaveBeenCalled();
      } finally {
        if (prev === undefined) delete process.env.MEDIA_MAX_UPLOAD_BYTES;
        else process.env.MEDIA_MAX_UPLOAD_BYTES = prev;
      }
    });

    describe('public objects are typed by their bytes, not the declared mime', () => {
      // media.gogocash.co serves public objects with the stored Content-Type.
      // Trusting the client's mimetype let an admin upload render HTML (or
      // script-bearing SVG) on a first-party subdomain.
      const put = async (buffer: Buffer, mimetype: string, name: string) => {
        await service.uploadFile(
          { originalname: name, mimetype, buffer } as Express.Multer.File,
          'banner-home',
        );
        return send.mock.calls[0][0].input;
      };

      it('given HTML declared as image/png > stores it as an inert download', async () => {
        const input = await put(
          Buffer.from('<html><script>alert(1)</script></html>'),
          'image/png',
          'x.html',
        );
        expect(input.ContentType).toBe('application/octet-stream');
        expect(input.ContentDisposition).toBe('attachment');
      });

      it('given an SVG > keeps it renderable in <img> but never as a page', async () => {
        const input = await put(
          Buffer.from(
            '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>',
          ),
          'image/svg+xml',
          'logo.svg',
        );
        expect(input.ContentType).toBe('image/svg+xml');
        expect(input.ContentDisposition).toBe('attachment');
      });

      it('given real JPEG bytes declared as text/html > stores image/jpeg', async () => {
        const input = await put(JPEG_BYTES, 'text/html', 'photo.jpg');
        expect(input.ContentType).toBe('image/jpeg');
        expect(input.ContentDisposition).toBeUndefined();
      });
    });

    it('PUTs the object and returns a public URL under the R2 base', async () => {
      const result = await service.uploadFile(
        { ...file('Logo File.PNG'), buffer: PNG_BYTES } as Express.Multer.File,
        'brands',
      );

      expect(send).toHaveBeenCalledTimes(1);
      const command = send.mock.calls[0][0];
      expect(command).toBeInstanceOf(PutObjectCommand);
      expect(command.input.Bucket).toBe(ENV.R2_BUCKET);
      expect(command.input.Key).toMatch(/^brands\/\d+-logo-file\.png$/);
      expect(command.input.ContentType).toBe('image/png');
      expect(result.publicUrl).toBe(
        `${ENV.R2_PUBLIC_BASE_URL}/${result.objectKey}`,
      );
      expect(result.bucket).toBe(ENV.R2_BUCKET);
      expect(result.access).toBe('public');
    });
  });

  describe('command-owned objects', () => {
    it('describes an exact upload without network I/O', () => {
      const result = service.describeUploadAtKey(
        'categories/policy-save-1/abc.png',
        'public',
      );

      expect(send).not.toHaveBeenCalled();
      expect(result).toEqual({
        publicUrl:
          'https://media-staging.gogocash.co/categories/policy-save-1/abc.png',
        objectKey: 'categories/policy-save-1/abc.png',
        bucket: ENV.R2_BUCKET,
        access: 'public',
      });
    });

    it('can validate delete provenance while new uploads are disabled', () => {
      process.env.MEDIA_UPLOAD_DISABLED = 'true';
      try {
        expect(
          service.describeObjectAtKey(
            'categories/policy-save-1/abc.png',
            'public',
          ),
        ).toMatchObject({
          bucket: ENV.R2_BUCKET,
          objectKey: 'categories/policy-save-1/abc.png',
        });
        expect(() =>
          service.describeUploadAtKey(
            'categories/policy-save-1/abc.png',
            'public',
          ),
        ).toThrow('Media uploads are currently disabled');
      } finally {
        delete process.env.MEDIA_UPLOAD_DISABLED;
      }
    });

    it('uploads at the caller-provided deterministic key', async () => {
      const result = await service.uploadFileAtKey(
        file('default.png'),
        'categories/policy-save-1/abc.png',
        'public',
      );

      const command = send.mock.calls[0][0];
      expect(command).toBeInstanceOf(PutObjectCommand);
      expect(command.input.Key).toBe('categories/policy-save-1/abc.png');
      expect(result.objectKey).toBe('categories/policy-save-1/abc.png');
      expect(send.mock.calls[0][1]).toMatchObject({
        abortSignal: expect.any(AbortSignal),
      });
    });

    it('aborts an exact Put when its command-bound timeout elapses', async () => {
      send.mockImplementationOnce(
        (_command: unknown, options?: { abortSignal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            options?.abortSignal?.addEventListener('abort', () => {
              reject(new Error('Put aborted'));
            });
          }) as never,
      );

      await expect(
        service.uploadFileAtKey(
          file('default.png'),
          'categories/policy-save-1/abc.png',
          'public',
          { timeoutMs: 1 },
        ),
      ).rejects.toThrow("We couldn't upload your file right now");
      expect(send.mock.calls[0][1]?.abortSignal.aborted).toBe(true);
    });

    it('strict deletion propagates provider failure for durable retry', async () => {
      send.mockRejectedValueOnce(new Error('R2 unavailable'));

      await expect(
        service.deleteObjectStrict(
          'gogocash-catalog-staging-abc',
          'categories/policy-save-1/abc.png',
        ),
      ).rejects.toThrow('R2 unavailable');
    });

    it('aborts a timed-out strict Delete and allows a later durable retry', async () => {
      send
        .mockImplementationOnce(
          (_command: unknown, options?: { abortSignal?: AbortSignal }) =>
            new Promise((_resolve, reject) => {
              options?.abortSignal?.addEventListener('abort', () => {
                reject(new Error('Delete aborted'));
              });
            }) as never,
        )
        .mockResolvedValueOnce({} as never);

      await expect(
        service.deleteObjectStrict(
          ENV.R2_BUCKET,
          'categories/policy-save-1/abc.png',
          { timeoutMs: 1 },
        ),
      ).rejects.toThrow('Delete aborted');
      expect(send.mock.calls[0][1]?.abortSignal).toBeInstanceOf(AbortSignal);
      expect(send.mock.calls[0][1]?.abortSignal.aborted).toBe(true);

      await expect(
        service.deleteObjectStrict(
          ENV.R2_BUCKET,
          'categories/policy-save-1/abc.png',
          { timeoutMs: 10 },
        ),
      ).resolves.toBeUndefined();
      expect(send).toHaveBeenCalledTimes(2);
    });

    it('strictly proves exact-object absence from HeadObject 404 and reports presence otherwise', async () => {
      await expect(
        service.objectExistsStrict(
          ENV.R2_BUCKET,
          'categories/policy-save-1/abc.png',
          { timeoutMs: 10 },
        ),
      ).resolves.toBe(true);
      expect(send.mock.calls[0][0]).toBeInstanceOf(HeadObjectCommand);
      expect(send.mock.calls[0][0].input).toMatchObject({
        Bucket: ENV.R2_BUCKET,
        Key: 'categories/policy-save-1/abc.png',
      });

      send.mockRejectedValueOnce(
        Object.assign(new Error('Not found'), {
          name: 'NotFound',
          $metadata: { httpStatusCode: 404 },
        }),
      );
      await expect(
        service.objectExistsStrict(
          ENV.R2_BUCKET,
          'categories/policy-save-1/abc.png',
        ),
      ).resolves.toBe(false);
    });

    it('strict absence proof fails closed for non-404 provider errors and invalid identity', async () => {
      send.mockRejectedValueOnce(new Error('R2 head unavailable'));
      await expect(
        service.objectExistsStrict(
          ENV.R2_BUCKET,
          'categories/policy-save-1/abc.png',
        ),
      ).rejects.toThrow('R2 head unavailable');

      send.mockClear();
      await expect(
        service.objectExistsStrict(
          'someone-elses-bucket',
          'categories/policy-save-1/abc.png',
        ),
      ).rejects.toThrow('Invalid command-owned media reference');
      expect(send).not.toHaveBeenCalled();
    });

    it('bounds strict HeadObject absence proof with an abortable timeout', async () => {
      send.mockImplementationOnce(
        (_command: unknown, options?: { abortSignal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            options?.abortSignal?.addEventListener('abort', () => {
              reject(new Error('Head aborted'));
            });
          }) as never,
      );

      await expect(
        service.objectExistsStrict(
          ENV.R2_BUCKET,
          'categories/policy-save-1/abc.png',
          { timeoutMs: 1 },
        ),
      ).rejects.toThrow('Head aborted');
      expect(send.mock.calls[0][1]?.abortSignal).toBeInstanceOf(AbortSignal);
      expect(send.mock.calls[0][1]?.abortSignal.aborted).toBe(true);
    });
  });

  describe('listObjectKeysStrict', () => {
    it('pages through continuation tokens and returns every key', async () => {
      send
        .mockResolvedValueOnce({
          Contents: [{ Key: 'pdpa-exports/a/1.zip' }],
          IsTruncated: true,
          NextContinuationToken: 'tok-2',
        } as never)
        .mockResolvedValueOnce({
          Contents: [{ Key: 'pdpa-exports/a/2.zip' }],
          IsTruncated: false,
        } as never);

      const keys = await service.listObjectKeysStrict(
        ENV.R2_BUCKET,
        'pdpa-exports/',
      );

      expect(keys).toEqual(['pdpa-exports/a/1.zip', 'pdpa-exports/a/2.zip']);
      expect(send).toHaveBeenCalledTimes(2);
      const first = send.mock.calls[0][0];
      expect(first).toBeInstanceOf(ListObjectsV2Command);
      expect(first.input).toMatchObject({
        Bucket: ENV.R2_BUCKET,
        Prefix: 'pdpa-exports/',
      });
      expect(send.mock.calls[1][0].input.ContinuationToken).toBe('tok-2');
    });

    it('refuses an empty or root prefix rather than walking the bucket', async () => {
      for (const prefix of ['', '   ', '/', '//']) {
        await expect(
          service.listObjectKeysStrict(ENV.R2_BUCKET, prefix),
        ).rejects.toThrow(HttpException);
      }
      expect(send).not.toHaveBeenCalled();
    });

    it('refuses a bucket other than the configured one', async () => {
      await expect(
        service.listObjectKeysStrict('some-other-bucket', 'pdpa-exports/'),
      ).rejects.toThrow(HttpException);
      expect(send).not.toHaveBeenCalled();
    });

    it('refuses a traversal-shaped prefix', async () => {
      await expect(
        service.listObjectKeysStrict(ENV.R2_BUCKET, 'pdpa-exports/../secrets'),
      ).rejects.toThrow(HttpException);
      expect(send).not.toHaveBeenCalled();
    });

    it('lets a provider failure escape for durable retry', async () => {
      send.mockRejectedValueOnce(new Error('R2 unavailable'));
      await expect(
        service.listObjectKeysStrict(ENV.R2_BUCKET, 'pdpa-exports/'),
      ).rejects.toThrow('R2 unavailable');
    });
  });

  describe('deletePublicUrl', () => {
    it('DELETEs the parsed object key for an R2 url', async () => {
      await service.deletePublicUrl(
        'https://media-staging.gogocash.co/brands/123-logo.png',
      );
      const command = send.mock.calls[0][0];
      expect(command).toBeInstanceOf(DeleteObjectCommand);
      expect(command.input.Key).toBe('brands/123-logo.png');
    });

    it('is a no-op for a non-R2 url', async () => {
      await service.deletePublicUrl(
        'https://storage.googleapis.com/bucket/brands/x.png',
      );
      expect(send).not.toHaveBeenCalled();
    });
  });

  describe('uploadBuffer', () => {
    it('PUTs the buffer under the given object key as private', async () => {
      const buffer = Buffer.from('export-zip');
      const result = await service.uploadBuffer(
        'pdpa-exports/user-1/export.zip',
        buffer,
        'application/zip',
      );

      expect(send).toHaveBeenCalledTimes(1);
      const command = send.mock.calls[0][0];
      expect(command).toBeInstanceOf(PutObjectCommand);
      expect(command.input.Bucket).toBe(ENV.R2_BUCKET);
      expect(command.input.Key).toBe('pdpa-exports/user-1/export.zip');
      expect(command.input.Body).toBe(buffer);
      expect(command.input.ContentType).toBe('application/zip');
      expect(command.input.CacheControl).toBe('private, max-age=0');
      expect(result.objectKey).toBe('pdpa-exports/user-1/export.zip');
      expect(result.bucket).toBe(ENV.R2_BUCKET);
      expect(result.access).toBe('private');
    });
  });

  describe('getSignedDownloadUrl', () => {
    it('returns a presigned GET URL for the object key', async () => {
      const { getSignedUrl } = jest.requireMock(
        '@aws-sdk/s3-request-presigner',
      ) as { getSignedUrl: jest.Mock };
      getSignedUrl.mockResolvedValueOnce(
        'https://acct.r2.cloudflarestorage.com/bucket/pdpa-exports/x.zip?X-Amz-Signature=abc',
      );

      const url = await service.getSignedDownloadUrl(
        'pdpa-exports/x.zip',
        24 * 60 * 60,
      );

      expect(getSignedUrl).toHaveBeenCalledWith(
        expect.any(S3Client),
        expect.any(GetObjectCommand),
        { expiresIn: 24 * 60 * 60 },
      );
      expect(url).toContain('X-Amz-Signature=abc');
    });
  });

  describe('getFileStream', () => {
    it('GETs the object and returns the stream + content type', async () => {
      const fakeStream = { pipe: jest.fn() };
      send.mockResolvedValueOnce({
        Body: fakeStream,
        ContentType: 'image/webp',
      } as never);

      const out = await service.getFileStream(
        'https://media-staging.gogocash.co/brands/123-logo.png',
      );
      const command = send.mock.calls[0][0];
      expect(command).toBeInstanceOf(GetObjectCommand);
      expect(command.input.Key).toBe('brands/123-logo.png');
      expect(out.stream).toBe(fakeStream);
      expect(out.contentType).toBe('image/webp');
    });

    it('throws 400 for a non-R2 reference', async () => {
      await expect(
        service.getFileStream('https://storage.googleapis.com/b/k.png'),
      ).rejects.toBeInstanceOf(HttpException);
    });
  });
});
