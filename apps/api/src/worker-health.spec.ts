import type { AddressInfo } from 'node:net';

import {
  resolveWorkerHealthPort,
  startWorkerHealthServer,
} from './worker-health';

describe('worker-health', () => {
  describe('resolveWorkerHealthPort', () => {
    it('returns null on Railway or local environments without Cloudflare or explicit port', () => {
      expect(
        resolveWorkerHealthPort({ RAILWAY_ENVIRONMENT_NAME: 'production' }),
      ).toBeNull();
      expect(resolveWorkerHealthPort({ PORT: '8080' })).toBeNull();
    });

    it('defaults to 8080 on Cloudflare Containers and honors PORT when valid', () => {
      expect(
        resolveWorkerHealthPort({
          CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
        }),
      ).toBe(8080);
      expect(
        resolveWorkerHealthPort({
          CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
          PORT: '9090',
        }),
      ).toBe(9090);
      expect(
        resolveWorkerHealthPort({
          CLOUDFLARE_APPLICATION_ID: 'a03d0795-2895-4812-80e8-a6ebb07d4168',
          PORT: 'invalid',
        }),
      ).toBe(8080);
    });

    it('honors explicit WORKER_HEALTH_PORT and ignores invalid values outside Cloudflare', () => {
      expect(resolveWorkerHealthPort({ WORKER_HEALTH_PORT: '8181' })).toBe(
        8181,
      );
      expect(resolveWorkerHealthPort({ WORKER_HEALTH_PORT: '0' })).toBe(0);
      expect(
        resolveWorkerHealthPort({ WORKER_HEALTH_PORT: 'not-a-port' }),
      ).toBeNull();
      expect(
        resolveWorkerHealthPort({ WORKER_HEALTH_PORT: '70000' }),
      ).toBeNull();
    });
  });

  describe('startWorkerHealthServer', () => {
    it('serves 200 JSON on GET /health and 404 on every other route or method', async () => {
      const server = await startWorkerHealthServer(0, '127.0.0.1');
      try {
        const { port } = server.address() as AddressInfo;
        const ok = await fetch(`http://127.0.0.1:${port}/health`);
        expect(ok.status).toBe(200);
        expect(ok.headers.get('cache-control')).toBe('no-store');
        expect(await ok.json()).toEqual({ status: 'ok', role: 'worker' });

        const postHealth = await fetch(`http://127.0.0.1:${port}/health`, {
          method: 'POST',
        });
        expect(postHealth.status).toBe(404);

        const other = await fetch(`http://127.0.0.1:${port}/offer`);
        expect(other.status).toBe(404);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });
});
