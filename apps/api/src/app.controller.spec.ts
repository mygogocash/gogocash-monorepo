import { ServiceUnavailableException } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Connection } from 'mongoose';
import { API_ROBOTS_TXT, AppController } from './app.controller';
import { AppService } from './app.service';

type PingResult = Promise<unknown>;

function createConnectionStub(ping?: () => PingResult): Connection {
  if (!ping) return { db: undefined } as unknown as Connection;
  return { db: { admin: () => ({ ping }) } } as unknown as Connection;
}

async function createController(
  connection: Connection,
): Promise<AppController> {
  const app: TestingModule = await Test.createTestingModule({
    controllers: [AppController],
    providers: [
      AppService,
      { provide: getConnectionToken(), useValue: connection },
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
});
