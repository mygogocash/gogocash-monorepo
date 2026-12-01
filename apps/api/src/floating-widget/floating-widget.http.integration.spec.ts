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
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { ReplaceFloatingWidgetSetDto } from './dto/floating-widget.dto';
import { FloatingWidgetAdminController } from './floating-widget-admin.controller';
import { FloatingWidgetController } from './floating-widget.controller';
import { FloatingWidgetService } from './floating-widget.service';

/**
 * Unguarded stand-in bound to the SAME replace-set DTO: the real PUT is behind
 * AuthAdminGuard, so only this probe proves the DTO's decorators fire through a
 * real request pipeline.
 */
@Controller('floating-widget-validation-probe')
class FloatingWidgetValidationProbeController {
  @Put()
  probe(@Body() dto: ReplaceFloatingWidgetSetDto) {
    return { ok: true, count: dto.widgets.length };
  }
}

describe('floating-widget HTTP boundary', () => {
  let app: INestApplication;
  const getActive = jest.fn();
  const getSet = jest.fn();
  const replaceSet = jest.fn();
  const uploadMedia = jest.fn();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        FloatingWidgetController,
        FloatingWidgetAdminController,
        FloatingWidgetValidationProbeController,
      ],
      providers: [
        Reflector,
        AuthAdminGuard,
        ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER,
        RolesGuard,
        RateLimitGuard,
        {
          provide: FloatingWidgetService,
          useValue: { getActive, getSet, replaceSet, uploadMedia },
        },
        {
          provide: AdminScopeService,
          useValue: {
            resolveFromRequest: () => {
              throw new Error(
                'scope must not be resolved for a rejected request',
              );
            },
          },
        },
        // The REAL JwtService: a mock returning undefined would let a garbage
        // token past verification and turn a 401 into a 500.
        JwtService,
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
    jest.resetAllMocks();
  });

  describe('public GET /floating-widget', () => {
    it('serves anonymous callers and forwards the country', async () => {
      getActive.mockResolvedValue({ widget: null });
      const response = await request(app.getHttpServer())
        .get('/floating-widget?country=VN')
        .expect(200);
      expect(response.body).toEqual({ widget: null });
      expect(getActive).toHaveBeenCalledWith('VN');
    });

    it('400s an over-long country or an unknown query key before the service runs', async () => {
      await request(app.getHttpServer())
        .get(`/floating-widget?country=${'x'.repeat(61)}`)
        .expect(400);
      await request(app.getHttpServer())
        .get('/floating-widget?country=TH&cursor=abc')
        .expect(400);
      expect(getActive).not.toHaveBeenCalled();
    });
  });

  describe('admin routes', () => {
    it('401s anonymous reads, writes and uploads without touching the service', async () => {
      await request(app.getHttpServer())
        .get('/admin/floating-widget/TH')
        .expect(401);
      await request(app.getHttpServer())
        .put('/admin/floating-widget/TH')
        .send({ widgets: [] })
        .expect(401);
      await request(app.getHttpServer())
        .post('/admin/floating-widget/media')
        .expect(401);
      expect(getSet).not.toHaveBeenCalled();
      expect(replaceSet).not.toHaveBeenCalled();
      expect(uploadMedia).not.toHaveBeenCalled();
    });

    it('401s a garbage bearer token rather than falling through', async () => {
      await request(app.getHttpServer())
        .get('/admin/floating-widget/TH')
        .set('Authorization', 'Bearer not-a-real-token')
        .expect(401);
      expect(getSet).not.toHaveBeenCalled();
    });
  });

  describe('replace-set body validation over real HTTP', () => {
    const valid = {
      enabled: true,
      priority: 10,
      label: 'Daily quest',
      imageStaticUrl: 'https://media.gogocash.co/floating-widget/a.webp',
      imageAnimatedUrl: null,
      motion: 'bob',
      link: { kind: 'app', destination: 'quest' },
      startsAt: '2026-09-28T00:00:00+07:00',
      endsAt: '2026-09-29T00:00:00+07:00',
    };

    it('accepts a well-formed set of three', async () => {
      await request(app.getHttpServer())
        .put('/floating-widget-validation-probe')
        .send({ widgets: [valid, valid, valid] })
        .expect(200, { ok: true, count: 3 });
    });

    it('400s a fourth widget', async () => {
      const response = await request(app.getHttpServer())
        .put('/floating-widget-validation-probe')
        .send({ widgets: [valid, valid, valid, valid] })
        .expect(400);
      expect(JSON.stringify(response.body)).toMatch(/at most 3/);
    });

    it('400s a malformed link, an unknown motion and a local-time window', async () => {
      for (const widget of [
        { ...valid, link: { kind: 'app', destination: 'quest', url: 'x' } },
        { ...valid, motion: 'spin' },
        { ...valid, startsAt: '2026-09-28T00:00:00' },
      ]) {
        await request(app.getHttpServer())
          .put('/floating-widget-validation-probe')
          .send({ widgets: [widget] })
          .expect(400);
      }
    });
  });
});
