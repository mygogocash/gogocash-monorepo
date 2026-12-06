import 'reflect-metadata';
import {
  Body,
  Controller,
  INestApplication,
  Post,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER } from 'src/admin/user-admin/admin-guard-accounts.mongo.adapter';
import { RolesGuard } from 'src/admin/roles.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { Brand } from 'src/brand/schemas/brand.schema';
import { Coupon } from 'src/offer/schemas/coupon.schema';
import { Offer } from 'src/offer/schemas/offer.schema';

import { FlashSaleAdminController } from './flash-sale-admin.controller';
import { FlashSaleAdminService } from './flash-sale-admin.service';
import { FlashSaleController } from './flash-sale.controller';
import { FLASH_SALE_PORT_PROVIDER } from './flash-sale.mongo.adapter';
import { FlashSaleService } from './flash-sale.service';
import { FlashSaleMarketLock } from './schemas/flash-sale-market-lock.schema';
import { FlashSaleCampaignDto } from './dto/flash-sale-campaign.dto';
import { FlashSaleCampaignRecord } from './schemas/flash-sale-campaign.schema';

/**
 * Unguarded stand-in bound to the SAME admin body DTO. The real routes sit
 * behind AuthAdminGuard, so without a signed token no HTTP test can reach
 * their body validation; this proves the DTO decorators fire through a real
 * request pipeline with the exact global pipe from main.ts.
 */
@Controller('flash-sale-validation-probe')
class FlashSaleValidationProbeController {
  @Post()
  probe(@Body() dto: FlashSaleCampaignDto) {
    return { ok: true, items: dto.items.length };
  }
}

const untouchable = () => {
  throw new Error('the flag-off path must not reach the database');
};

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    market: 'TH',
    title: '11.11 Flash Sale',
    subtitle: null,
    startsAt: '2026-10-01T18:00:00+07:00',
    endsAt: '2026-10-01T21:00:00+07:00',
    enabled: true,
    items: [{ kind: 'offer', refId: '64b000000000000000000003' }],
    ...overrides,
  };
}

describe('flash-sale HTTP boundary', () => {
  it('accepts presets and reset, rejects malformed and low-contrast appearance through the real pipe', async () => {
    for (const appearance of [undefined, null, { preset: 'green' }]) {
      await request(app.getHttpServer())
        .post('/flash-sale-validation-probe')
        .send(validBody({ appearance }))
        .expect(201);
    }
    const palette = {
      background: '#FFFFFF',
      text: '#000000',
      accent: '#000000',
    };
    for (const appearance of [
      { preset: 'green', style: 'arbitrary' },
      {
        preset: 'custom',
        light: { ...palette, text: '#999999' },
        dark: palette,
      },
      {
        preset: 'custom',
        light: palette,
        dark: { ...palette, accent: '#FFFFFF00' },
      },
    ]) {
      await request(app.getHttpServer())
        .post('/flash-sale-validation-probe')
        .send(validBody({ appearance }))
        .expect(400);
    }
  });
  let app: INestApplication;
  const previousFlag = process.env.FLASH_SALE_ENABLED;
  const adminService = {
    list: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    remove: jest.fn(),
  };

  beforeAll(async () => {
    delete process.env.FLASH_SALE_ENABLED;
    const moduleRef = await Test.createTestingModule({
      controllers: [
        FlashSaleController,
        FlashSaleAdminController,
        FlashSaleValidationProbeController,
      ],
      providers: [
        Reflector,
        AuthAdminGuard,
        ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER,
        RolesGuard,
        JwtService,
        // The REAL public service over models that explode when touched:
        // with the flag unset, nothing may reach Mongo.
        FlashSaleService,
        FLASH_SALE_PORT_PROVIDER,
        {
          provide: getModelToken(FlashSaleCampaignRecord.name),
          useValue: { findOne: untouchable },
        },
        {
          provide: getModelToken(Coupon.name),
          useValue: { find: untouchable },
        },
        { provide: getModelToken(Offer.name), useValue: { find: untouchable } },
        { provide: getModelToken(Brand.name), useValue: { find: untouchable } },
        {
          provide: getModelToken(FlashSaleMarketLock.name),
          useValue: { updateOne: untouchable },
        },
        { provide: FlashSaleAdminService, useValue: adminService },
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
    if (previousFlag === undefined) delete process.env.FLASH_SALE_ENABLED;
    else process.env.FLASH_SALE_ENABLED = previousFlag;
    if (app) await app.close();
  });

  describe('public GET /flash-sale/current', () => {
    it('answers anonymous callers with the flag-off shape and no-store caching', async () => {
      const response = await request(app.getHttpServer())
        .get('/flash-sale/current?country=TH')
        .set('x-forwarded-for', '203.0.113.1')
        .expect(200);

      expect(response.body).toEqual({
        status: 'none',
        serverNow: expect.any(String),
        campaign: null,
      });
      expect(Number.isNaN(Date.parse(response.body.serverNow))).toBe(false);
      expect(response.body.serverNow.endsWith('Z')).toBe(true);
      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('refuses any query parameter outside the allowlist', async () => {
      await request(app.getHttpServer())
        .get('/flash-sale/current?country=TH&debug=1')
        .set('x-forwarded-for', '203.0.113.2')
        .expect(400);
    });

    it('bounds the country parameter', async () => {
      await request(app.getHttpServer())
        .get(`/flash-sale/current?country=${'A'.repeat(61)}`)
        .set('x-forwarded-for', '203.0.113.3')
        .expect(400);
      await request(app.getHttpServer())
        .get('/flash-sale/current?country=TH&country=VN')
        .set('x-forwarded-for', '203.0.113.3')
        .expect(400);
    });

    it('returns 429 after 60 requests a minute from one client', async () => {
      const server = app.getHttpServer();
      for (let i = 0; i < 60; i += 1) {
        await request(server)
          .get('/flash-sale/current')
          .set('x-forwarded-for', '203.0.113.99')
          .expect(200);
      }
      const limited = await request(server)
        .get('/flash-sale/current')
        .set('x-forwarded-for', '203.0.113.99')
        .expect(429);
      expect(limited.body.code).toBe('RATE_LIMITED');
    });
  });

  describe('admin /admin/flash-sales', () => {
    it.each([
      ['get', '/admin/flash-sales'],
      ['post', '/admin/flash-sales'],
      ['put', '/admin/flash-sales/65a000000000000000000001'],
      ['delete', '/admin/flash-sales/65a000000000000000000001'],
    ] as const)('%s %s rejects an anonymous caller', async (verb, path) => {
      await request(app.getHttpServer())
        [verb](path)
        .send(validBody())
        .expect(401);
      expect(adminService.list).not.toHaveBeenCalled();
      expect(adminService.create).not.toHaveBeenCalled();
      expect(adminService.update).not.toHaveBeenCalled();
      expect(adminService.remove).not.toHaveBeenCalled();
    });
  });

  describe('admin body DTO', () => {
    const probe = () =>
      request(app.getHttpServer()).post('/flash-sale-validation-probe');

    it('accepts a valid body', async () => {
      const response = await probe().send(validBody()).expect(201);
      expect(response.body).toEqual({ ok: true, items: 1 });
    });

    it('accepts an omitted subtitle', async () => {
      const body = validBody();
      delete (body as Record<string, unknown>).subtitle;
      await probe().send(body).expect(201);
    });

    it.each([
      ['an unknown top-level field', { createdBy: 'me' }],
      [
        'an unknown item field',
        {
          items: [
            { kind: 'offer', refId: '64b000000000000000000003', position: 9 },
          ],
        },
      ],
      [
        'an unknown item kind',
        { items: [{ kind: 'product', refId: '64b000000000000000000003' }] },
      ],
      ['a malformed ref id', { items: [{ kind: 'offer', refId: 'shopee' }] }],
      [
        '13 items',
        {
          items: Array.from({ length: 13 }, (_, i) => ({
            kind: 'offer',
            refId: `64b0000000000000000000${String(i).padStart(2, '0')}`,
          })),
        },
      ],
      ['no items', { items: [] }],
      ['a non-boolean enabled', { enabled: 'yes' }],
      ['a title over 40 characters', { title: 'x'.repeat(41) }],
      ['a subtitle over 60 characters', { subtitle: 'y'.repeat(61) }],
      ['a control character in the title', { title: 'Flash\nSale' }],
      ['a numeric start', { startsAt: 1760000000000 }],
      ['a missing market', { market: undefined }],
    ])('rejects %s', async (_label, overrides) => {
      await probe().send(validBody(overrides)).expect(400);
    });
  });
});
