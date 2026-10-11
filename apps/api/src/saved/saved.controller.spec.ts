import 'reflect-metadata';
import {
  type CanActivate,
  type ExecutionContext,
  INestApplication,
  Logger,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

import { SavedController } from './saved.controller';
import { SavedItemsService } from './saved-items.service';

const MEMBER = '507f1f77bcf86cd799439011';

/** Stands in for FirebaseAuthGuard: the member is the token subject. */
const signedIn: CanActivate = {
  canActivate(context: ExecutionContext) {
    context.switchToHttp().getRequest().user = { sub: MEMBER };
    return true;
  },
};
const pass: CanActivate = { canActivate: () => true };

/**
 * The saved shops / saved products routes, over HTTP with the same global
 * ValidationPipe and exception filter as main.ts, so a bad path or query is
 * proven to answer 400 before the service is reached.
 */
describe('SavedController (HTTP)', () => {
  let app: INestApplication;
  let logSpies: jest.SpyInstance[] = [];
  const service = {
    saveShop: jest.fn(),
    unsaveShop: jest.fn(),
    listShops: jest.fn(),
    saveProduct: jest.fn(),
    unsaveProduct: jest.fn(),
    listProducts: jest.fn(),
  };

  beforeAll(async () => {
    logSpies = (['log', 'warn', 'error'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation(() => {}),
    );
    const moduleRef = await Test.createTestingModule({
      controllers: [SavedController],
      providers: [{ provide: SavedItemsService, useValue: service }],
    })
      .overrideGuard(FirebaseAuthGuard)
      .useValue(signedIn)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue(pass)
      .overrideGuard(RateLimitGuard)
      .useValue(pass)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new SanitisedExceptionFilter());
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    for (const spy of logSpies) spy.mockRestore();
  });

  beforeEach(() => {
    for (const fn of Object.values(service)) fn.mockReset();
  });

  const http = () => request(app.getHttpServer());

  describe('shops', () => {
    it('PUT /saved/shops/:shopId > given a positive integer > then saves it for the token subject and answers 200', async () => {
      service.saveShop.mockResolvedValue({
        saved: true,
        kind: 'shop',
        ref: '2422275',
      });

      const res = await http().put('/saved/shops/2422275').expect(200);

      expect(res.body).toEqual({ saved: true, kind: 'shop', ref: '2422275' });
      expect(service.saveShop).toHaveBeenCalledWith(MEMBER, 2422275);
    });

    it('DELETE /saved/shops/:shopId > given a positive integer > then unsaves it and answers 200', async () => {
      service.unsaveShop.mockResolvedValue({
        saved: false,
        kind: 'shop',
        ref: '101',
      });

      const res = await http().delete('/saved/shops/101').expect(200);

      expect(res.body).toEqual({ saved: false, kind: 'shop', ref: '101' });
      expect(service.unsaveShop).toHaveBeenCalledWith(MEMBER, 101);
    });

    it.each(['0', '-4', '1.5', 'abc', '9007199254740993'])(
      'PUT /saved/shops/%s > given a shopId that is not a positive integer > then 400 and the service is not reached',
      async (shopId) => {
        await http().put(`/saved/shops/${shopId}`).expect(400);
        await http().delete(`/saved/shops/${shopId}`).expect(400);
        expect(service.saveShop).not.toHaveBeenCalled();
        expect(service.unsaveShop).not.toHaveBeenCalled();
      },
    );

    it('PUT /saved/shops/:shopId > given an unknown shop > then the 404 reaches the client', async () => {
      const { NotFoundException } = await import('@nestjs/common');
      service.saveShop.mockRejectedValue(
        new NotFoundException('Shop not found.'),
      );

      await http().put('/saved/shops/77').expect(404);
    });

    it('PUT /saved/shops/:shopId > given the cap is reached > then the 409 reaches the client', async () => {
      const { ConflictException } = await import('@nestjs/common');
      service.saveShop.mockRejectedValue(new ConflictException('cap'));

      await http().put('/saved/shops/77').expect(409);
    });

    it('GET /saved/shops > given country, page and limit > then forwards them for the token subject, private and uncached', async () => {
      const envelope = {
        page: 2,
        limit: 10,
        total: 11,
        totalPages: 2,
        data: [{ shopId: 101, savedAt: '2026-10-10T09:00:00.000Z' }],
      };
      service.listShops.mockResolvedValue(envelope);

      const res = await http()
        .get('/saved/shops?country=TH&page=2&limit=10')
        .expect(200);

      expect(res.body).toEqual(envelope);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(service.listShops).toHaveBeenCalledWith(MEMBER, {
        country: 'TH',
        page: 2,
        limit: 10,
      });
    });

    it('GET /saved/shops > given no query > then forwards an empty query (the service applies page 1, limit 100)', async () => {
      service.listShops.mockResolvedValue({ data: [] });

      await http().get('/saved/shops').expect(200);

      expect(service.listShops).toHaveBeenCalledWith(MEMBER, {});
    });

    it.each([
      'limit=101',
      'limit=0',
      // At most 500 saved per kind, so no page past 500 can hold anything (review, 2026-10-11).
      'page=501',
      'page=1e300',
      'page=0',
      'page=abc',
      'sort=latest',
      `country=${'x'.repeat(61)}`,
    ])(
      'GET /saved/shops?%s > given an invalid or unknown query > then 400',
      async (query) => {
        await http().get(`/saved/shops?${query}`).expect(400);
        expect(service.listShops).not.toHaveBeenCalled();
      },
    );
  });

  describe('products', () => {
    it('PUT /saved/products/:ref > given an allowed ref > then saves it as given and answers 200', async () => {
      service.saveProduct.mockResolvedValue({
        saved: true,
        kind: 'product',
        ref: 'earbuds_2-x',
      });

      const res = await http().put('/saved/products/earbuds_2-x').expect(200);

      expect(res.body).toEqual({
        saved: true,
        kind: 'product',
        ref: 'earbuds_2-x',
      });
      expect(service.saveProduct).toHaveBeenCalledWith(MEMBER, 'earbuds_2-x');
    });

    it('DELETE /saved/products/:ref > given an allowed ref > then unsaves it and answers 200', async () => {
      service.unsaveProduct.mockResolvedValue({
        saved: false,
        kind: 'product',
        ref: 'earbuds',
      });

      await http().delete('/saved/products/earbuds').expect(200);

      expect(service.unsaveProduct).toHaveBeenCalledWith(MEMBER, 'earbuds');
    });

    it.each(['ear.buds', 'ear%20buds', 'x'.repeat(65), '%C3%A9', 'a%2Fb'])(
      'PUT /saved/products/%s > given a ref outside [A-Za-z0-9_-]{1,64} > then 400 and the service is not reached',
      async (ref) => {
        await http().put(`/saved/products/${ref}`).expect(400);
        await http().delete(`/saved/products/${ref}`).expect(400);
        expect(service.saveProduct).not.toHaveBeenCalled();
        expect(service.unsaveProduct).not.toHaveBeenCalled();
      },
    );

    it('GET /saved/products > given page and limit > then forwards them for the token subject, private and uncached', async () => {
      const envelope = {
        page: 1,
        limit: 5,
        total: 1,
        totalPages: 1,
        data: [{ ref: 'earbuds', savedAt: '2026-10-10T09:00:00.000Z' }],
      };
      service.listProducts.mockResolvedValue(envelope);

      const res = await http()
        .get('/saved/products?page=1&limit=5')
        .expect(200);

      expect(res.body).toEqual(envelope);
      expect(res.headers['cache-control']).toBe('private, no-store');
      expect(service.listProducts).toHaveBeenCalledWith(MEMBER, {
        page: 1,
        limit: 5,
      });
    });

    it.each(['limit=101', 'page=0', 'page=501', 'page=1e300', 'country=TH'])(
      'GET /saved/products?%s > given an invalid or unknown query > then 400',
      async (query) => {
        await http().get(`/saved/products?${query}`).expect(400);
        expect(service.listProducts).not.toHaveBeenCalled();
      },
    );
  });
});
