import 'reflect-metadata';
import {
  Body,
  Controller,
  INestApplication,
  Put,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER } from 'src/admin/user-admin/admin-guard-accounts.mongo.adapter';
import { RolesGuard } from 'src/admin/roles.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AppOpenPopupAdminController } from './app-open-popup-admin.controller';
import { AppOpenPopupController } from './app-open-popup.controller';
import { AppOpenPopupService } from './app-open-popup.service';
import { ReplaceAppOpenPopupsDto } from './dto/app-open-popup.dto';

/**
 * Unguarded stand-in for the admin PUT, bound to the SAME DTO.
 *
 * The real route is behind AuthAdminGuard, so no HTTP test can reach its body
 * validation without a signed admin token. This probe proves the DTO's
 * decorators actually fire through a real request pipeline — a DTO whose
 * validators are stripped by the SWC transform would still pass the isolated
 * pipe unit test but sail through here.
 */
@Controller('app-open-popup-validation-probe')
class AppOpenPopupValidationProbeController {
  @Put()
  probe(@Body() dto: ReplaceAppOpenPopupsDto) {
    return { ok: true, count: dto.popups.length };
  }
}

/**
 * Boots a REAL Nest app with the REAL AuthAdminGuard and the exact global
 * ValidationPipe from main.ts.
 *
 * The metadata assertions in app-open-popup.controller.spec.ts prove the
 * decorators are present; only this proves they actually reject a request. A
 * guard that is listed but unprovidable, or a DTO whose validators never fire
 * over HTTP, passes those and fails here.
 */
describe('app-open-popup HTTP boundary', () => {
  let app: INestApplication;

  const getAll = jest.fn();
  const replaceAll = jest.fn();
  const getActive = jest.fn();
  const uploadArtwork = jest.fn();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        AppOpenPopupController,
        AppOpenPopupAdminController,
        AppOpenPopupValidationProbeController,
      ],
      providers: [
        Reflector,
        AuthAdminGuard,
        ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER,
        RolesGuard,
        {
          provide: AppOpenPopupService,
          useValue: { getAll, replaceAll, getActive, uploadArtwork },
        },
        // AuthAdminGuard's own dependencies. The REAL JwtService is used: a
        // mock that returns undefined instead of throwing would let a garbage
        // token walk past verification and turn a 401 into a 500, which is
        // exactly the drift this spec exists to catch.
        JwtService,
        // The Mongo session lookup is left deliberately unusable — every admin
        // request here must be rejected before it can reach the database.
        {
          provide: getConnectionToken(),
          useValue: {
            collection: () => {
              throw new Error(
                'admin session lookup must not be reached by an unauthenticated request',
              );
            },
          },
        },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => {
    getAll.mockReset();
    replaceAll.mockReset();
    getActive.mockReset();
    uploadArtwork.mockReset();
  });

  describe('public GET /app-open-popups', () => {
    it('serves anonymous callers the active set', async () => {
      getActive.mockResolvedValue({ popups: [{ id: 'live', order: 1 }] });

      const response = await request(app.getHttpServer())
        .get('/app-open-popups')
        .expect(200);

      expect(response.body).toEqual({ popups: [{ id: 'live', order: 1 }] });
      expect(getActive).toHaveBeenCalledTimes(1);
    });

    // #5117: no platform query and no User-Agent that names a native app (a
    // browser, a script) keeps every active popup, as before.
    it('given no platform query and no app User-Agent > then the service is asked for every platform', async () => {
      getActive.mockResolvedValue({ popups: [] });

      await request(app.getHttpServer()).get('/app-open-popups').expect(200);

      expect(getActive).toHaveBeenCalledWith(undefined, undefined, undefined);
    });

    // Founder decision 6 Nov 2026: with no platform query, React Native's
    // default User-Agent names the app; browsers keep every popup.
    it.each([
      ['the iOS app', 'GoGoCash/50 CFNetwork/1568 Darwin/25.0.0', 'ios'],
      ['the Android app', 'GoGoCash/1.0.12', 'android'],
      ['an older Android build', 'okhttp/4.12.0', 'android'],
      ['a near-miss of the Android app', 'GoGoCash/1.0.12 extra', undefined],
      [
        'Chrome on Android',
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
        undefined,
      ],
      ['curl', 'curl/8.7.1', undefined],
    ])(
      'given no platform query from %s > then the service gets the platform its User-Agent names',
      async (_label, userAgent, platform) => {
        getActive.mockResolvedValue({ popups: [] });

        await request(app.getHttpServer())
          .get('/app-open-popups?country=VN')
          .set('User-Agent', userAgent)
          .expect(200);

        expect(getActive).toHaveBeenCalledWith(undefined, 'VN', platform);
      },
    );

    it('given an explicit platform from the iOS app > then the query wins', async () => {
      getActive.mockResolvedValue({ popups: [] });

      await request(app.getHttpServer())
        .get('/app-open-popups?platform=web')
        .set('User-Agent', 'GoGoCash/50 CFNetwork/1568 Darwin/25.0.0')
        .expect(200);

      expect(getActive).toHaveBeenCalledWith(undefined, undefined, 'web');
    });

    it('given an invalid platform from the iOS app > then still 400, and no read', async () => {
      await request(app.getHttpServer())
        .get('/app-open-popups?platform=desktop')
        .set('User-Agent', 'GoGoCash/50 CFNetwork/1568 Darwin/25.0.0')
        .expect(400);

      expect(getActive).not.toHaveBeenCalled();
    });

    it.each(['web', 'ios', 'android'])(
      'given platform=%s > then the service filters on that platform',
      async (platform) => {
        getActive.mockResolvedValue({ popups: [] });

        await request(app.getHttpServer())
          .get(`/app-open-popups?country=VN&platform=${platform}`)
          .expect(200);

        expect(getActive).toHaveBeenCalledWith(undefined, 'VN', platform);
      },
    );

    it.each([
      ['an unknown platform', 'platform=desktop'],
      ['the wrong case', 'platform=iOS'],
      ['an empty value', 'platform='],
      ['the parameter twice', 'platform=web&platform=ios'],
    ])(
      'given %s > then 400 naming the allowed values, and no read',
      async (_label, query) => {
        const response = await request(app.getHttpServer())
          .get(`/app-open-popups?${query}`)
          .expect(400);

        expect(JSON.stringify(response.body)).toMatch(
          /platform must be one of web, ios, android/,
        );
        expect(getActive).not.toHaveBeenCalled();
      },
    );
  });

  describe('admin routes', () => {
    it('rejects an anonymous read with 401 and never touches the service', async () => {
      await request(app.getHttpServer())
        .get('/admin/app-open-popups')
        .expect(401);
      expect(getAll).not.toHaveBeenCalled();
    });

    it('rejects an anonymous replace-set with 401 and never writes', async () => {
      await request(app.getHttpServer())
        .put('/admin/app-open-popups')
        .send({ popups: [] })
        .expect(401);
      expect(replaceAll).not.toHaveBeenCalled();
    });

    it('rejects an anonymous artwork upload with 401', async () => {
      await request(app.getHttpServer())
        .post('/admin/app-open-popups/media')
        .expect(401);
      expect(uploadArtwork).not.toHaveBeenCalled();
    });

    it('rejects a garbage bearer token rather than falling through', async () => {
      await request(app.getHttpServer())
        .get('/admin/app-open-popups')
        .set('Authorization', 'Bearer not-a-real-token')
        .expect(401);
      expect(getAll).not.toHaveBeenCalled();
    });
  });

  describe('replace-set body validation over real HTTP', () => {
    const valid = {
      imageDesktop: 'https://cdn.gogocash.co/app-open-popups/a.webp',
      imageMobile: 'https://cdn.gogocash.co/app-open-popups/b.webp',
      link: '',
      duration: '5',
      startDate: '',
      endForever: true,
      endDate: '',
      enabled: true,
      platforms: ['web', 'ios', 'android'],
    };

    it('accepts a well-formed set of three', async () => {
      await request(app.getHttpServer())
        .put('/app-open-popup-validation-probe')
        .send({ popups: [valid, valid, valid] })
        .expect(200, { ok: true, count: 3 });
    });

    it('400s a fourth popup', async () => {
      const response = await request(app.getHttpServer())
        .put('/app-open-popup-validation-probe')
        .send({ popups: [valid, valid, valid, valid] })
        .expect(400);
      expect(JSON.stringify(response.body)).toMatch(/at most 3/i);
    });

    it('400s an unknown duration', async () => {
      await request(app.getHttpServer())
        .put('/app-open-popup-validation-probe')
        .send({ popups: [{ ...valid, duration: '7' }] })
        .expect(400);
    });

    it('400s a non-existent calendar day', async () => {
      await request(app.getHttpServer())
        .put('/app-open-popup-validation-probe')
        .send({ popups: [{ ...valid, startDate: '2026-02-31' }] })
        .expect(400);
    });

    it('400s endDate before startDate', async () => {
      await request(app.getHttpServer())
        .put('/app-open-popup-validation-probe')
        .send({
          popups: [
            {
              ...valid,
              startDate: '2026-07-10',
              endForever: false,
              endDate: '2026-07-09',
            },
          ],
        })
        .expect(400);
    });

    it('400s a non-absolute link', async () => {
      await request(app.getHttpServer())
        .put('/app-open-popup-validation-probe')
        .send({ popups: [{ ...valid, link: 'javascript:alert(1)' }] })
        .expect(400);
    });

    it('400s an unknown platform (#5117)', async () => {
      const response = await request(app.getHttpServer())
        .put('/app-open-popup-validation-probe')
        .send({ popups: [{ ...valid, platforms: ['web', 'desktop'] }] })
        .expect(400);
      expect(JSON.stringify(response.body)).toMatch(
        /platforms must contain only web, ios, android/,
      );
    });

    it('400s a popup with no platforms (#5117)', async () => {
      const { platforms: _omitted, ...withoutPlatforms } = valid;
      const response = await request(app.getHttpServer())
        .put('/app-open-popup-validation-probe')
        .send({ popups: [withoutPlatforms] })
        .expect(400);
      expect(JSON.stringify(response.body)).toMatch(/platforms/);
    });

    it('400s enabled without artwork', async () => {
      const response = await request(app.getHttpServer())
        .put('/app-open-popup-validation-probe')
        .send({
          popups: [{ ...valid, imageDesktop: '', imageMobile: '' }],
        })
        .expect(400);
      expect(JSON.stringify(response.body)).toMatch(/artwork/i);
    });
  });
});
