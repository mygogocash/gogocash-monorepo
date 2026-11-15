import 'reflect-metadata';
import { Controller, Get, Logger } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import {
  MAINTENANCE_REFUSED_GET_ROUTES,
  MAINTENANCE_WRITES_FROZEN_ENV,
  MAINTENANCE_WRITES_PAUSED_CODE,
  isRefusedGetRoute,
  registerMaintenanceWritesGate,
} from './maintenance-gate';

const reached: string[] = [];

/** One real Express route per listed path, so the matcher is held to the router. */
@Controller()
class ListedController {}
MAINTENANCE_REFUSED_GET_ROUTES.forEach((route, i) => {
  const name = `listed${i}`;
  Object.defineProperty(ListedController.prototype, name, {
    value: () => {
      reached.push(route.path);
      return { ok: true };
    },
  });
  Get(route.path.replace(/^\//, ''))(
    ListedController.prototype,
    name,
    Object.getOwnPropertyDescriptor(ListedController.prototype, name)!,
  );
});

/** Reads that must keep working: they share a prefix with a listed route. */
@Controller()
class ReadController {
  @Get('tasks') tasks() {
    reached.push('/tasks');
    return { ok: true };
  }
  @Get('tasks/update-offers/:id/status') status() {
    reached.push('/tasks/update-offers/:id/status');
    return { ok: true };
  }
  @Get('involve/postback') postback() {
    reached.push('/involve/postback');
    return { ok: true };
  }
  @Get('involve/checkOfferDuplicate') duplicate() {
    reached.push('/involve/checkOfferDuplicate');
    return { ok: true };
  }
  @Get('user/rating/history') ratingHistory() {
    reached.push('/user/rating/history');
    return { ok: true };
  }
  @Get('offer') offers() {
    reached.push('/offer');
    return { ok: true };
  }
  @Get('go') go() {
    reached.push('/go');
    return { ok: true };
  }
}

const EXPECTED_BODY = {
  statusCode: 503,
  code: 'MAINTENANCE_WRITES_PAUSED',
  message:
    'GoGoCash is moving to a faster system. You can still browse. Saving changes and signing in are paused for a short time. Please try again soon.',
};

describe('maintenance gate, the named GET routes', () => {
  let app: NestExpressApplication;
  const saved = process.env[MAINTENANCE_WRITES_FROZEN_ENV];

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const moduleRef = await Test.createTestingModule({
      controllers: [ListedController, ReadController],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    registerMaintenanceWritesGate(app, new Set());
    await app.init();
  });
  afterAll(async () => {
    await app.close();
    jest.restoreAllMocks();
  });
  beforeEach(() => {
    reached.length = 0;
    delete process.env[MAINTENANCE_WRITES_FROZEN_ENV];
  });
  afterEach(() => {
    if (saved === undefined) delete process.env[MAINTENANCE_WRITES_FROZEN_ENV];
    else process.env[MAINTENANCE_WRITES_FROZEN_ENV] = saved;
  });

  const sample = (path: string) => path.replace(/:\w+/g, 'abc');

  describe('every listed route', () => {
    it.each(MAINTENANCE_REFUSED_GET_ROUTES.map((r) => [r.path, r]))(
      '%s: GET and HEAD are refused with the one answer when the switch is on',
      async (_path, route) => {
        process.env[MAINTENANCE_WRITES_FROZEN_ENV] = '1';
        const url = sample(route.path);
        const get = await request(app.getHttpServer()).get(url);
        expect(get.status).toBe(503);
        expect(get.body).toEqual(EXPECTED_BODY);
        expect(get.headers['retry-after']).toBe('60');
        expect(get.headers['cache-control']).toBe('no-store');
        const head = await request(app.getHttpServer()).head(url);
        expect(head.status).toBe(503);
        expect(reached).toEqual([]);
      },
    );

    it.each(MAINTENANCE_REFUSED_GET_ROUTES.map((r) => [r.path, r]))(
      '%s: reaches its handler when the switch is off',
      async (_path, route) => {
        const res = await request(app.getHttpServer()).get(sample(route.path));
        expect(res.status).toBe(200);
        expect(reached).toEqual([route.path]);
      },
    );

    it('has a reason and a ticket on each entry, and no repeats', () => {
      for (const route of MAINTENANCE_REFUSED_GET_ROUTES) {
        expect(route.why.length).toBeGreaterThan(10);
        expect(route.ticket).toMatch(/^#\d+$/);
      }
      const paths = MAINTENANCE_REFUSED_GET_ROUTES.map((r) => r.path);
      expect(new Set(paths).size).toBe(paths.length);
      const handlers = MAINTENANCE_REFUSED_GET_ROUTES.map((r) => r.handler);
      expect(new Set(handlers).size).toBe(handlers.length);
    });

    it('says in the sign-in entry that it stops that sign-in', () => {
      const siwe = MAINTENANCE_REFUSED_GET_ROUTES.find(
        (r) => r.path === '/auth/siwe-nonce',
      );
      expect(siwe?.why).toMatch(/sign-in/);
    });
  });

  describe('the router and the gate agree', () => {
    // Whatever Express sends to a listed handler with the switch off must be
    // refused with the switch on. These are the spellings supertest can send.
    const SPELLINGS = [
      '/tasks/update-offers/abc',
      '/tasks/update-offers/abc?x=1&y=2',
      '/tasks/update-offers/abc/',
      '/TASKS/Update-Offers/ABC',
      '/tasks/update-offers/a%2Fb',
      '/involve',
      '/involve/',
      '/INVOLVE?x=1',
      '/go/abc',
      '/Go/ABC/',
      '/user/rating',
      '/user/rating/',
      '/User/Rating?refresh=1',
    ];
    it.each(SPELLINGS)('%s', async (url) => {
      const off = await request(app.getHttpServer()).get(url);
      const routed = reached.length > 0;
      reached.length = 0;
      process.env[MAINTENANCE_WRITES_FROZEN_ENV] = '1';
      const on = await request(app.getHttpServer()).get(url);
      expect(reached).toEqual([]);
      if (routed) {
        expect(off.status).toBe(200);
        expect(on.status).toBe(503);
      }
      expect(routed).toBe(true);
    });

    it.each([
      '/tasks',
      '/tasks/update-offers/abc/status',
      '/involve/postback',
      '/involve/checkOfferDuplicate',
      '/user/rating/history',
      '/offer',
      '/go',
    ])(
      '%s is a read route and stays open when the switch is on',
      async (url) => {
        process.env[MAINTENANCE_WRITES_FROZEN_ENV] = '1';
        const res = await request(app.getHttpServer()).get(url);
        expect(res.status).toBe(200);
        expect(reached).toHaveLength(1);
      },
    );

    it('does not refuse OPTIONS to a listed route', async () => {
      process.env[MAINTENANCE_WRITES_FROZEN_ENV] = '1';
      const res = await request(app.getHttpServer()).options(
        '/tasks/update-offers/abc',
      );
      expect(res.status).not.toBe(503);
    });
  });

  describe('the matcher alone', () => {
    it.each([
      ['/tasks/update-offers/x', true],
      ['/tasks/update-offers/x?a=b', true],
      ['/tasks/update-offers/x#frag', true],
      ['/tasks/update-offers/x/', true],
      ['/tasks/update-offers/x//', true],
      ['/TASKS/UPDATE-OFFERS/X', true],
      ['//tasks/update-offers/x', true],
      ['/tasks//update-offers/x', true],
      ['/tasks/update-offers/a%2Fb', true],
      ['/tasks/update-offers/..', true],
      ['/tasks/other/../update-offers/x', true],
      ['/tasks/./update-offers/x', true],
      ['/tasks/update%2Doffers/x', true],
      ['/tasks/update-offers/%E0%A4%A', true],
      ['http://api.example.test/tasks/update-offers/x?a=b', true],
      ['\\tasks\\update-offers\\x', true],
      ['/involve', true],
      ['/involve/', true],
      ['/go/abc', true],
      ['/auth/siwe-nonce', true],
      ['/commerce/cart', true],
      ['/customer-billing/gogopass', true],
      ['/tasks/update-offers', false],
      ['/tasks/update-offers/', false],
      ['/tasks/update-offers/x/y', false],
      ['/tasks/update-offers-x/y', false],
      ['/tasks/update-offersx/y', false],
      ['/x/tasks/update-offers/y', false],
      ['/tasks/update-offers/x/../..', false],
      ['/tasks', false],
      ['/involve/postback', false],
      ['/involve/checkOfferDuplicate', false],
      ['/go', false],
      ['/go/abc/def', false],
      ['/auth/siwe-nonce/extra', false],
      ['/accesstrade/postback', false],
      ['/impact/postback', false],
      ['/optimise/postback', false],
      ['/ads/rewarded/ssv?token=1', false],
      ['/offer', false],
      ['/', false],
      ['', false],
    ])('%j is refused: %s', (url, expected) => {
      expect(isRefusedGetRoute(url)).toBe(expected);
    });

    it('does not throw on a missing or non-string URL', () => {
      expect(isRefusedGetRoute(undefined)).toBe(false);
      expect(isRefusedGetRoute(42 as unknown as string)).toBe(false);
    });
  });

  describe('with the switch off', () => {
    const fakeGate = () => {
      let middleware!: (req: unknown, res: unknown, next: () => void) => void;
      registerMaintenanceWritesGate(
        { use: (fn: typeof middleware) => (middleware = fn) } as never,
        new Set(),
      );
      return middleware;
    };
    const urlThrows = {
      method: 'GET',
      headers: {},
      get originalUrl(): string {
        throw new Error('the URL was read');
      },
      get url(): string {
        throw new Error('the URL was read');
      },
    };

    it.each([undefined, '', '0', 'true', ' 1'])(
      'passes a listed GET straight through without reading the URL (switch %p)',
      (value) => {
        if (value === undefined)
          delete process.env[MAINTENANCE_WRITES_FROZEN_ENV];
        else process.env[MAINTENANCE_WRITES_FROZEN_ENV] = value;
        const next = jest.fn();
        fakeGate()(urlThrows, {}, next);
        expect(next).toHaveBeenCalledTimes(1);
      },
    );

    it('does not read the URL of a plain write either: the method decides', () => {
      process.env[MAINTENANCE_WRITES_FROZEN_ENV] = '1';
      const res = {
        setHeader: jest.fn(),
        append: jest.fn(),
        status: jest.fn().mockReturnThis(),
        json: jest.fn(),
      };
      fakeGate()(
        Object.create(urlThrows, { method: { value: 'POST' } }),
        res,
        jest.fn(),
      );
      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: MAINTENANCE_WRITES_PAUSED_CODE }),
      );
    });
  });
});
