import 'reflect-metadata';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { StoredMediaService } from 'src/media/stored-media.service';

import { AdminCatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { CatalogMediaService } from './media.service';

/*
 * #5862 P-L1: POST /admin/catalog/media/uploads stores real bytes (#4255).
 * It takes only a PNG, JPEG or WebP picture, judged by the file's own bytes
 * (never the declared type or the name), and stores it under the type the
 * bytes show. Catalog media is brand-wide like the store banners it serves,
 * so a country team is refused before anything is stored, as the banner
 * writes refuse it (`assertCanMutateGlobal`).
 *
 * The real route table, the real global ValidationPipe, the real
 * SanitisedExceptionFilter, the real multipart interceptor and the real
 * CatalogMediaService, over a stand-in store and stand-in guards (who may
 * reach the route is pinned in catalog-rbac.spec.ts).
 */

const SEA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN'],
};
const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const NO_COUNTRY: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['empty'] },
  countrySet: [],
};
const ACCESS_BY_ADMIN: Record<string, AdminGeoAccess> = {
  'hq-admin': HQ_ACCESS,
  'sea-admin': SEA_REGION,
  'th-admin': TH_ONLY,
  'no-country-admin': NO_COUNTRY,
};

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('IHDR-and-the-rest-of-a-picture'),
]);
const JPEG_BYTES = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
  Buffer.from('JFIF-and-the-rest-of-a-picture'),
]);
const WEBP_BYTES = Buffer.concat([
  Buffer.from('RIFF', 'latin1'),
  Buffer.from([0x24, 0x00, 0x00, 0x00]),
  Buffer.from('WEBPVP8 and-the-rest-of-a-picture', 'latin1'),
]);
const HTML_BYTES = Buffer.from(
  '<!doctype html><html><body><script>alert(document.cookie)</script></body></html>',
);
const SVG_BYTES = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
);
const XML_SVG_BYTES = Buffer.from(
  '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>',
);
const GIF_BYTES = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1');

const NOT_A_PICTURE = {
  statusCode: 400,
  message:
    'Choose a PNG, JPEG or WebP picture. This file is not one, so nothing was uploaded.',
};
const COUNTRY_TEAM = {
  statusCode: 403,
  message: 'Country teams cannot change worldwide brand settings.',
};

describe('POST /admin/catalog/media/uploads: byte-checked pictures, head office and region leads only (#5862 P-L1)', () => {
  let app: INestApplication;
  const upload = jest.fn(
    async (file: Express.Multer.File, folder: string) =>
      `https://media.gogocash.co/${folder}/${file.originalname}`,
  );
  const scope = {
    resolveFromRequest: jest.fn(
      async (req: { user?: { sub?: string } }) =>
        ACCESS_BY_ADMIN[req.user?.sub ?? ''] ?? HQ_ACCESS,
    ),
  };

  beforeAll(async () => {
    // The admin named in the test header signs in as a Super Admin.
    const signedIn = {
      canActivate: (context: ExecutionContext) => {
        const req = context.switchToHttp().getRequest<{
          headers: Record<string, string | undefined>;
          user?: unknown;
        }>();
        req.user = {
          sub: req.headers['x-test-admin'],
          username: `${req.headers['x-test-admin']}@gogocash.co`,
          role: 'superadmin',
        };
        return true;
      },
    };
    const passThrough = { canActivate: () => true };
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminCatalogController],
      providers: [
        Reflector,
        CatalogMediaService,
        { provide: CatalogService, useValue: {} },
        { provide: StoredMediaService, useValue: { upload } },
        { provide: AdminScopeService, useValue: scope },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(signedIn)
      .overrideGuard(RolesGuard)
      .useValue(passThrough)
      .overrideGuard(RateLimitGuard)
      .useValue(passThrough)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new SanitisedExceptionFilter());
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const post = (
    admin: string,
    bytes: Buffer,
    filename: string,
    contentType: string,
    folder = 'banner',
  ) =>
    request(app.getHttpServer())
      .post('/admin/catalog/media/uploads')
      .set('x-test-admin', admin)
      .field('folder', folder)
      .attach('file', bytes, { filename, contentType });

  /** What reached the store: the file's declared type, name and bytes. */
  const stored = () => {
    expect(upload).toHaveBeenCalledTimes(1);
    const [file, folder] = upload.mock.calls[0];
    return {
      mimetype: file.mimetype,
      originalname: file.originalname,
      buffer: file.buffer,
      folder,
    };
  };

  describe('given head office', () => {
    it.each([
      ['a PNG', PNG_BYTES, 'hero.png', 'image/png', 'image/png', 'hero.png'],
      [
        'a JPEG',
        JPEG_BYTES,
        'hero.jpeg',
        'image/jpeg',
        'image/jpeg',
        'hero.jpg',
      ],
      [
        'a WebP',
        WEBP_BYTES,
        'hero.webp',
        'image/webp',
        'image/webp',
        'hero.webp',
      ],
    ])(
      'uploads %s > then it is stored under the type its bytes show',
      async (_label, bytes, filename, declared, expectedType, expectedName) => {
        const response = await post('hq-admin', bytes, filename, declared);

        expect(response.status).toBe(201);
        expect(response.body).toEqual({
          url: `https://media.gogocash.co/banner-home/${expectedName}`,
          folder: 'banner',
        });
        expect(stored()).toEqual({
          mimetype: expectedType,
          originalname: expectedName,
          buffer: bytes,
          folder: 'banner-home',
        });
      },
    );

    it('uploads a JPEG declared as a PNG and named .png > then it is stored as a JPEG named .jpg', async () => {
      const response = await post(
        'hq-admin',
        JPEG_BYTES,
        'photo.png',
        'image/png',
        'product',
      );

      expect(response.status).toBe(201);
      expect(stored()).toMatchObject({
        mimetype: 'image/jpeg',
        originalname: 'photo.jpg',
      });
    });

    it.each([
      [
        'an HTML page named .png and declared image/png',
        HTML_BYTES,
        'evil.png',
        'image/png',
      ],
      ['an SVG', SVG_BYTES, 'logo.svg', 'image/svg+xml'],
      [
        'an SVG named .png and declared image/png',
        SVG_BYTES,
        'logo.png',
        'image/png',
      ],
      ['an SVG with an XML header', XML_SVG_BYTES, 'logo.svg', 'image/svg+xml'],
      ['a GIF', GIF_BYTES, 'spin.gif', 'image/gif'],
      [
        'a GIF named .webp and declared image/webp',
        GIF_BYTES,
        'spin.webp',
        'image/webp',
      ],
      ['plain text named .jpg', Buffer.from('hello'), 'note.jpg', 'image/jpeg'],
    ])(
      'uploads %s > then 400 with plain words and nothing is stored',
      async (_label, bytes, filename, declared) => {
        const response = await post('hq-admin', bytes, filename, declared);

        expect(response.status).toBe(400);
        expect(response.body).toMatchObject(NOT_A_PICTURE);
        expect(upload).not.toHaveBeenCalled();
      },
    );

    it('sends no file > then 400 asks for a picture and nothing is stored', async () => {
      const response = await request(app.getHttpServer())
        .post('/admin/catalog/media/uploads')
        .set('x-test-admin', 'hq-admin')
        .field('folder', 'banner');

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({
        message: 'Please choose a picture to upload.',
      });
      expect(upload).not.toHaveBeenCalled();
    });
  });

  describe('given a region lead', () => {
    it('uploads a PNG > then it is stored, as the banner writes allow', async () => {
      const response = await post(
        'sea-admin',
        PNG_BYTES,
        'hero.png',
        'image/png',
      );

      expect(response.status).toBe(201);
      expect(stored()).toMatchObject({ mimetype: 'image/png' });
    });
  });

  describe('given a country-scoped Super Admin', () => {
    it.each(['banner', 'brand', 'shop', 'product'])(
      'uploads a PNG to %s > then 403 and nothing is stored',
      async (folder) => {
        const response = await post(
          'th-admin',
          PNG_BYTES,
          'hero.png',
          'image/png',
          folder,
        );

        expect(response.status).toBe(403);
        expect(response.body).toMatchObject(COUNTRY_TEAM);
        expect(upload).not.toHaveBeenCalled();
      },
    );

    it('uploads an HTML page > then the scope refusal comes first (403, not 400)', async () => {
      const response = await post(
        'th-admin',
        HTML_BYTES,
        'evil.png',
        'image/png',
      );

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject(COUNTRY_TEAM);
      expect(upload).not.toHaveBeenCalled();
    });
  });

  describe('given an assignment with no country', () => {
    it('uploads a PNG > then 403 out of scope and nothing is stored', async () => {
      const response = await post(
        'no-country-admin',
        PNG_BYTES,
        'hero.png',
        'image/png',
      );

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({
        statusCode: 403,
        message: ADMIN_GEO_OUT_OF_SCOPE,
      });
      expect(upload).not.toHaveBeenCalled();
    });
  });
});
