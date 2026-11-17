import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { Logger } from '@nestjs/common';

import { PosthogPersonDeletionService } from './posthog-person-deletion.service';

jest.mock('src/common/legacy-cron-gate', () => ({
  isLegacyCronEnabled: jest.fn(() => true),
}));

/**
 * #6645: the drain never follows a redirect with the key. A 302 from any of the
 * three provider calls ends the claim as a `redirect` error, retried like any
 * other, with a stored message that holds no URL, no location and no key. A
 * real server on 127.0.0.1 answers, so the real `fetch` decides.
 */
describe('PosthogPersonDeletionService and a redirect from the provider', () => {
  const ORIGINAL_ENV = process.env;
  const KEY = 'phx_redirect_secret_key';
  const UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
  const NOW = new Date('2026-11-17T12:00:00.000Z');
  const LOCATION = 'http://127.0.0.1:9/leaked-location?token=zzz';
  let server: Server;
  let requests: Array<{ url: string; authorization?: string }>;
  let redirectOn: 'persons' | 'bulk_delete' | 'deletion_status';
  let port: Record<string, jest.Mock>;
  let service: PosthogPersonDeletionService;
  let logs: string[];

  const row = (overrides: Record<string, unknown> = {}) => ({
    _id: 'row-1',
    distinct_id: 'member-secret-id',
    status: 'leased',
    attempts: 1,
    available_at: NOW,
    requested_at: new Date('2026-11-16T00:00:00.000Z'),
    ...overrides,
  });

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = req.url ?? '';
      requests.push({ url, authorization: req.headers.authorization });
      const kind = url.includes('deletion_status')
        ? 'deletion_status'
        : url.includes('bulk_delete')
          ? 'bulk_delete'
          : 'persons';
      if (kind === redirectOn) {
        res.writeHead(302, { Location: LOCATION });
        res.end();
        return;
      }
      res.writeHead(kind === 'bulk_delete' ? 202 : 200, {
        'Content-Type': 'application/json',
      });
      res.end(
        JSON.stringify(
          kind === 'persons'
            ? { results: [{ uuid: UUID }] }
            : { deletion_errors: [], persons_found: 1 },
        ),
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve()),
    );
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    process.env = ORIGINAL_ENV;
  });

  beforeEach(() => {
    requests = [];
    process.env = {
      ...ORIGINAL_ENV,
      POSTHOG_HOST: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    };
    port = {
      claimNext: jest.fn(),
      recordAttempt: jest.fn().mockResolvedValue('applied'),
      recordPersons: jest.fn().mockResolvedValue('applied'),
      recordRequest: jest.fn().mockResolvedValue('applied'),
      markPending: jest.fn().mockResolvedValue('applied'),
      markRetry: jest.fn().mockResolvedValue('applied'),
      markDone: jest.fn().mockResolvedValue('applied'),
    };
    service = new PosthogPersonDeletionService(port as never);
    logs = [];
    for (const level of ['error', 'warn', 'log', 'debug'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => {
          logs.push(args.map(String).join(' '));
        });
    }
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const cases: Array<
    ['persons' | 'bulk_delete' | 'deletion_status', () => unknown]
  > = [
    ['persons', () => row()],
    ['bulk_delete', () => row()],
    [
      'deletion_status',
      () =>
        row({
          vendor_job_id: 'job-1',
          vendor_person_uuids: [UUID],
          vendor_person_requested_at: new Date('2026-11-16T00:00:00.000Z'),
        }),
    ],
  ];

  it.each(cases)(
    'a 302 from the %s call ends the claim as a redirect error, retried, with no receipt and no URL stored',
    async (kind, makeRow) => {
      redirectOn = kind;
      port.claimNext.mockResolvedValue(makeRow());

      const result = await service.advanceOne(NOW, {
        apiKey: KEY,
        projectId: 'proj-1',
      });

      expect(result).toEqual({
        claimed: true,
        outcome: 'error',
        errorClass: 'redirect',
      });
      // Exactly one request went out, and nothing followed the Location.
      expect(requests.filter((r) => r.url.includes('leaked'))).toHaveLength(0);
      expect(port.recordRequest).not.toHaveBeenCalled();
      expect(port.markDone).not.toHaveBeenCalled();
      expect(port.markPending).not.toHaveBeenCalled();
      expect(port.markRetry).toHaveBeenCalledTimes(1);
      const stored = port.markRetry.mock.calls[0][2];
      expect(stored.message).toBe(
        'PostHog answered with a redirect, which is refused',
      );
      expect(stored.availableAt).toBeInstanceOf(Date);
      const everything = JSON.stringify([stored, logs, result]);
      expect(everything).not.toContain('127.0.0.1');
      expect(everything).not.toContain('leaked-location');
      expect(everything).not.toContain(KEY);
    },
  );

  it('a provider call that does not redirect is unchanged: it still asks', async () => {
    redirectOn = 'deletion_status';
    port.claimNext.mockResolvedValue(row());

    const result = await service.advanceOne(NOW, {
      apiKey: KEY,
      projectId: 'proj-1',
    });

    expect(result).toEqual({ claimed: true, outcome: 'asked' });
    expect(port.recordRequest).toHaveBeenCalledTimes(1);
  });

  it('also refuses a 3xx answer that reaches the code through a replaced fetch', async () => {
    const original = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 302,
      headers: new Headers({ Location: LOCATION }),
    }) as unknown as typeof fetch;
    try {
      port.claimNext.mockResolvedValue(row());
      const result = await service.advanceOne(NOW, {
        apiKey: KEY,
        projectId: 'proj-1',
      });
      expect(result).toEqual({
        claimed: true,
        outcome: 'error',
        errorClass: 'redirect',
      });
      expect(JSON.stringify(port.markRetry.mock.calls)).not.toContain(
        'leaked-location',
      );
    } finally {
      global.fetch = original;
    }
  });
});
