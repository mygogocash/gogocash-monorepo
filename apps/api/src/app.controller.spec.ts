import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Connection } from 'mongoose';
import type { Pool } from 'pg';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { API_ROBOTS_TXT, AppController } from './app.controller';
import { AppService } from './app.service';

type PingResult = Promise<unknown>;

function createConnectionStub(ping?: () => PingResult): Connection {
  if (!ping) return { db: undefined } as unknown as Connection;
  return { db: { admin: () => ({ ping }) } } as unknown as Connection;
}

async function createController(
  connection: Connection,
  pgPool: Pool | null = null,
): Promise<AppController> {
  const app: TestingModule = await Test.createTestingModule({
    controllers: [AppController],
    providers: [
      AppService,
      { provide: getConnectionToken(), useValue: connection },
      { provide: POSTGRES_POOL, useValue: pgPool },
    ],
  }).compile();

  return app.get<AppController>(AppController);
}

describe('AppController', () => {
  describe('root', () => {
    it('should return "Hello World!"', async () => {
      const appController = await createController(
        createConnectionStub(async () => ({ ok: 1 })),
      );
      expect(appController.getHello()).toBe('Hello World!');
    });
  });

  describe('robots.txt', () => {
    it('disallows Googlebot so Cloudflare Allow: / cannot leave the API crawlable', async () => {
      const appController = await createController(
        createConnectionStub(async () => ({ ok: 1 })),
      );
      expect(appController.getRobotsTxt()).toBe(API_ROBOTS_TXT);
      expect(API_ROBOTS_TXT).toContain('User-agent: Googlebot\nDisallow: /');
      expect(API_ROBOTS_TXT).toContain('Disallow: /*');
      expect(API_ROBOTS_TXT).not.toContain('Allow: /');
    });
  });

  describe('health (liveness)', () => {
    it('returns an ok status without touching the database', async () => {
      const ping = jest.fn();
      const appController = await createController(createConnectionStub(ping));

      expect(appController.getHealth()).toEqual({ status: 'ok' });
      expect(ping).not.toHaveBeenCalled();
    });
  });

  describe('getHealth', () => {
    const KEYS = [
      'ADMIN_FORWARDER_SECRET',
      'NODE_ENV',
      'RAILWAY_ENVIRONMENT',
      'RAILWAY_ENVIRONMENT_NAME',
      'RAILWAY_SERVICE_NAME',
      'RAILWAY_PROJECT_ID',
    ] as const;
    const ORIGINAL = Object.fromEntries(
      KEYS.map((key) => [key, process.env[key]]),
    );

    beforeEach(() => {
      for (const key of KEYS) delete process.env[key];
      process.env.NODE_ENV = 'test';
    });

    afterEach(() => {
      for (const key of KEYS) {
        if (ORIGINAL[key] === undefined) delete process.env[key];
        else process.env[key] = ORIGINAL[key];
      }
      jest.restoreAllMocks();
    });

    const refusalOf = (run: () => unknown): ServiceUnavailableException => {
      try {
        run();
      } catch (error) {
        return error as ServiceUnavailableException;
      }
      throw new Error('expected getHealth to refuse the request');
    };

    it('given Railway with the secret unset > then 503s with exactly { status: "error" } and no secret detail', async () => {
      process.env.RAILWAY_ENVIRONMENT = 'production';
      const appController = await createController(createConnectionStub());

      const refusal = refusalOf(() => appController.getHealth());

      expect(refusal).toBeInstanceOf(ServiceUnavailableException);
      expect(refusal.getStatus()).toBe(503);
      expect(refusal.getResponse()).toStrictEqual({ status: 'error' });
      expect(JSON.stringify(refusal.getResponse())).not.toMatch(
        /ADMIN_FORWARDER|SECRET/,
      );
    });

    it('given NODE_ENV=production with a blank secret > then 503s', async () => {
      process.env.NODE_ENV = 'production';
      process.env.ADMIN_FORWARDER_SECRET = '   ';
      const appController = await createController(createConnectionStub());

      expect(refusalOf(() => appController.getHealth())).toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('given Railway with the secret set > then reports ok', async () => {
      process.env.RAILWAY_ENVIRONMENT = 'production';
      process.env.ADMIN_FORWARDER_SECRET = 'forwarder-secret';
      const appController = await createController(createConnectionStub());

      expect(appController.getHealth()).toStrictEqual({ status: 'ok' });
    });

    it('given NODE_ENV=test with no Railway marker and the secret unset > then reports ok', async () => {
      const appController = await createController(createConnectionStub());

      expect(appController.getHealth()).toStrictEqual({ status: 'ok' });
    });

    it('given two failing calls > then logs the reason once', async () => {
      process.env.RAILWAY_ENVIRONMENT = 'production';
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const appController = await createController(createConnectionStub());

      refusalOf(() => appController.getHealth());
      refusalOf(() => appController.getHealth());

      expect(error).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining('ADMIN_FORWARDER_SECRET is not set'),
      );
    });
  });

  describe('health/ready (readiness, #2453)', () => {
    it('given Mongo answers the ping > then reports ok', async () => {
      const appController = await createController(
        createConnectionStub(async () => ({ ok: 1 })),
      );

      await expect(appController.getReadiness()).resolves.toEqual({
        status: 'ok',
        mongo: 'up',
      });
    });

    it('given Mongo rejects the ping > then 503s instead of reporting ok', async () => {
      const appController = await createController(
        createConnectionStub(() =>
          Promise.reject(new Error('connection refused')),
        ),
      );

      await expect(appController.getReadiness()).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });

    it('given the ping hangs > then it times out rather than hanging forever', async () => {
      jest.useFakeTimers();
      try {
        const appController = await createController(
          createConnectionStub(() => new Promise<never>(() => {})),
        );

        const readiness = appController.getReadiness();
        const assertion = expect(readiness).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );
        await jest.advanceTimersByTimeAsync(2_000);
        await assertion;
      } finally {
        jest.useRealTimers();
      }
    });

    it('given the connection has no db yet > then 503s rather than throwing', async () => {
      const appController = await createController(createConnectionStub());

      await expect(appController.getReadiness()).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });
  });

  describe('health/ready in postgres mode', () => {
    const KEYS = [
      'DATA_STORE',
      'POSTGRES_URL',
      'POSTGRES_PRODUCTION_ENABLED',
    ] as const;
    const ORIGINAL = Object.fromEntries(
      KEYS.map((key) => [key, process.env[key]]),
    );

    beforeEach(() => {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_PRODUCTION_ENABLED = '1';
      process.env.POSTGRES_URL =
        'postgres://user:pass@localhost:5432/gogocash?sslmode=verify-full&channel_binding=require';
    });

    afterEach(() => {
      for (const key of KEYS) {
        if (ORIGINAL[key] === undefined) delete process.env[key];
        else process.env[key] = ORIGINAL[key];
      }
    });

    it('pings POSTGRES_POOL without touching MongoDB and reports ok', async () => {
      const mongoPing = jest.fn();
      const query = jest.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] });
      const appController = await createController(
        createConnectionStub(mongoPing),
        { query } as unknown as Pool,
      );

      await expect(appController.getReadiness()).resolves.toEqual({
        status: 'ok',
        postgres: 'up',
      });
      expect(query).toHaveBeenCalledWith('SELECT 1');
      expect(mongoPing).not.toHaveBeenCalled();
    });

    it('returns 503 postgres:down when the pool query rejects or pool is null', async () => {
      const failing = await createController(createConnectionStub(), {
        query: jest.fn().mockRejectedValue(new Error('pg unreachable')),
      } as unknown as Pool);
      await expect(failing.getReadiness()).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );

      const missing = await createController(createConnectionStub(), null);
      await expect(missing.getReadiness()).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });
  });
});
