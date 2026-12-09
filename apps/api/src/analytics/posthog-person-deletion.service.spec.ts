import { actorKeyForUserId } from './actor-key';
import {
  PosthogPersonDeletionService,
  resolvePostHogApiHost,
} from './posthog-person-deletion.service';

jest.mock('src/common/legacy-cron-gate', () => ({
  isLegacyCronEnabled: jest.fn(() => true),
}));

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';

function buildPort() {
  return {
    enqueue: jest.fn(),
    suppress: jest.fn(),
    isSuppressed: jest.fn(),
    countQueued: jest.fn().mockResolvedValue(0),
    claimNext: jest.fn(),
    recordAttempt: jest.fn().mockResolvedValue('applied'),
    recordPersons: jest.fn().mockResolvedValue('applied'),
    recordRequest: jest.fn().mockResolvedValue('applied'),
    markPending: jest.fn().mockResolvedValue('applied'),
    markRetry: jest.fn().mockResolvedValue('applied'),
    markDone: jest.fn().mockResolvedValue('applied'),
    // The drain never gives a row up; any call to this fails the test.
    markFailed: jest.fn(),
  };
}

describe('resolvePostHogApiHost', () => {
  it('maps a US Cloud ingestion host to the app/API host', () => {
    expect(resolvePostHogApiHost('https://us.i.posthog.com')).toBe(
      'https://us.posthog.com',
    );
  });

  it('maps an EU Cloud ingestion host to the app/API host', () => {
    expect(resolvePostHogApiHost('https://eu.i.posthog.com')).toBe(
      'https://eu.posthog.com',
    );
  });

  it('passes through a self-hosted host unchanged', () => {
    expect(resolvePostHogApiHost('https://posthog.example.com')).toBe(
      'https://posthog.example.com',
    );
  });

  it('defaults to the US Cloud app host when unset', () => {
    expect(resolvePostHogApiHost(undefined)).toBe('https://us.posthog.com');
  });
});

describe('PosthogPersonDeletionService', () => {
  const ORIGINAL_ENV = process.env;
  let port: ReturnType<typeof buildPort>;
  let service: PosthogPersonDeletionService;
  let fetchMock: jest.Mock;
  let logs: Array<{ level: string; text: string }>;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...ORIGINAL_ENV };
    process.env.POSTHOG_PERSONAL_API_KEY = 'phx_test_secret';
    process.env.POSTHOG_PROJECT_ID = '214303';
    process.env.POSTHOG_HOST = 'https://us.i.posthog.com';
    (isLegacyCronEnabled as jest.Mock).mockReturnValue(true);
    port = buildPort();
    service = new PosthogPersonDeletionService(port as never);
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    logs = [];
    for (const level of ['error', 'warn', 'log', 'debug', 'verbose', 'fatal']) {
      jest
        .spyOn(require('@nestjs/common').Logger.prototype, level)
        .mockImplementation(((...args: unknown[]) => {
          logs.push({ level, text: args.map(String).join(' ') });
        }) as never);
    }
  });

  afterAll(() => {
    process.env = ORIGINAL_ENV;
  });

  describe('enqueueDeletion', () => {
    it('given a fresh distinct id > then upserts a pending row with a hashed user id', async () => {
      port.enqueue.mockResolvedValue({
        distinct_id: 'user-1',
        status: 'pending',
      });

      const result = await service.enqueueDeletion({
        distinctId: 'user-1',
        userId: 'user-1',
      });

      expect(port.enqueue).toHaveBeenCalledWith({
        distinctId: 'user-1',
        userIdHash: actorKeyForUserId('user-1'),
        now: expect.any(Date),
      });
      expect(result.status).toBe('pending');
    });

    it('given an empty distinct id > then throws instead of enqueueing an opaque row', async () => {
      await expect(
        service.enqueueDeletion({ distinctId: '   ' }),
      ).rejects.toThrow(/non-empty distinctId/);
      expect(port.enqueue).not.toHaveBeenCalled();
    });

    it('given a distinct id that already has a row > then the upsert never resets it to pending', async () => {
      // The port's enqueue only sets fields on insert (the adapter spec and the
      // contract pin that), so "never re-arm an existing row" holds as long as
      // enqueueDeletion asks for nothing but an enqueue.
      port.enqueue.mockResolvedValue({
        distinct_id: 'user-1',
        status: 'suppressed',
      });

      await service.enqueueDeletion({ distinctId: 'user-1' });

      expect(port.enqueue).toHaveBeenCalledTimes(1);
      expect(port.enqueue).toHaveBeenCalledWith({
        distinctId: 'user-1',
        userIdHash: undefined,
        now: expect.any(Date),
      });
      expect(port.suppress).not.toHaveBeenCalled();
      expect(port.markPending).not.toHaveBeenCalled();
      expect(port.markRetry).not.toHaveBeenCalled();
      expect(port.markDone).not.toHaveBeenCalled();
    });
  });

  describe('suppress', () => {
    it('given a distinct id > then marks it suppressed and stamps completed_at', async () => {
      port.suppress.mockResolvedValue({
        distinct_id: 'user-2',
        status: 'suppressed',
      });

      const result = await service.suppress('user-2', 'manual ops action');

      expect(port.suppress).toHaveBeenCalledWith(
        'user-2',
        expect.any(Date),
        'manual ops action',
      );
      expect(result.status).toBe('suppressed');
    });

    it('given no prior enqueue > then still creates the tombstone (upsert)', async () => {
      port.suppress.mockResolvedValue({
        distinct_id: 'user-3',
        status: 'suppressed',
      });

      await service.suppress('user-3');

      // The port's suppress is the upsert: it creates the row when none exists.
      expect(port.suppress).toHaveBeenCalledWith(
        'user-3',
        expect.any(Date),
        undefined,
      );
    });

    it('given a reason over 1000 characters > then passes only the first 1000', async () => {
      port.suppress.mockResolvedValue({ status: 'suppressed' });

      await service.suppress('user-3', 'x'.repeat(1_500));

      expect(port.suppress.mock.calls[0][2]).toBe('x'.repeat(1_000));
    });

    it('given a blank distinct id > then throws without touching the store', async () => {
      await expect(service.suppress('  ')).rejects.toThrow(
        /non-empty distinctId/,
      );
      expect(port.suppress).not.toHaveBeenCalled();
    });
  });

  describe('isSuppressed', () => {
    it('given a completed or suppressed row > then returns true', async () => {
      port.isSuppressed.mockResolvedValue(true);

      await expect(service.isSuppressed('user-4')).resolves.toBe(true);
      expect(port.isSuppressed).toHaveBeenCalledWith('user-4');
    });

    it('given no matching terminal row > then returns false', async () => {
      port.isSuppressed.mockResolvedValue(false);

      await expect(service.isSuppressed('user-5')).resolves.toBe(false);
    });
  });

  describe('processDue', () => {
    const leasedRow = (overrides: Record<string, unknown> = {}) => ({
      _id: 'row-1',
      distinct_id: 'user-6',
      attempts: 1,
      vendor_job_id: undefined,
      ...overrides,
    });

    it('given legacy cron disabled > then never leases a row', async () => {
      (isLegacyCronEnabled as jest.Mock).mockReturnValue(false);

      await expect(service.processDue()).resolves.toBe(false);
      expect(port.claimNext).not.toHaveBeenCalled();
    });

    it('given missing PostHog credentials > then never leases a row', async () => {
      delete process.env.POSTHOG_PERSONAL_API_KEY;

      await expect(service.processDue()).resolves.toBe(false);
      expect(port.claimNext).not.toHaveBeenCalled();
    });

    // The unconfigured skip used to be entirely silent, which is the worst
    // shape for a PDPA claim: erasure rows queue forever while every log stays
    // clean, so "deletion removes the PostHog person" reads true and is not.
    it('given missing credentials AND queued rows > then warns once, without consuming them', async () => {
      const warn = jest
        .spyOn(require('@nestjs/common').Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      delete process.env.POSTHOG_PERSONAL_API_KEY;
      port.countQueued.mockResolvedValue(3);

      await expect(service.processDue()).resolves.toBe(false);
      await expect(service.processDue()).resolves.toBe(false);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toMatch(/3 PostHog person-deletion row/);
      expect(warn.mock.calls[0][0]).toMatch(/POSTHOG_PERSONAL_API_KEY/);
      // Preserved, not consumed: no lease, no attempts increment, so they still
      // drain retroactively once the key is bound.
      expect(port.claimNext).not.toHaveBeenCalled();
    });

    it.each([
      ['POSTHOG_PERSONAL_API_KEY', '   '],
      ['POSTHOG_PERSONAL_API_KEY', '\n'],
      ['POSTHOG_PROJECT_ID', ' \t '],
    ])(
      'given %s holds only white space > then it is read as missing: no claim, and the same warning',
      async (name, value) => {
        const warn = jest
          .spyOn(require('@nestjs/common').Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const before = process.env[name];
        process.env[name] = value;
        port.countQueued.mockResolvedValue(2);
        try {
          await expect(service.processDue()).resolves.toBe(false);
          expect(port.claimNext).not.toHaveBeenCalled();
          expect(warn).toHaveBeenCalledTimes(1);
          expect(warn.mock.calls[0][0]).toMatch(/cannot drain/);
        } finally {
          if (before === undefined) delete process.env[name];
          else process.env[name] = before;
        }
      },
    );

    it('given missing credentials and an empty queue > then stays quiet', async () => {
      const warn = jest
        .spyOn(require('@nestjs/common').Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      delete process.env.POSTHOG_PERSONAL_API_KEY;
      port.countQueued.mockResolvedValue(0);

      await expect(service.processDue()).resolves.toBe(false);

      expect(warn).not.toHaveBeenCalled();
    });

    // An observability count must never be able to break the drain path.
    it('given the pending-count query throws > then still returns false quietly', async () => {
      jest
        .spyOn(require('@nestjs/common').Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      delete process.env.POSTHOG_PERSONAL_API_KEY;
      port.countQueued.mockRejectedValue(new Error('mongo down'));

      await expect(service.processDue()).resolves.toBe(false);
    });

    it('given no due row > then returns false', async () => {
      port.claimNext.mockResolvedValue(null);

      await expect(service.processDue()).resolves.toBe(false);
    });

    it('given a due row > then claims it with a fresh token, the caller now and a 60 s lease', async () => {
      port.claimNext.mockResolvedValue(null);
      const now = new Date('2026-11-16T12:00:00.000Z');

      await service.processDue(now);
      await service.processDue(now);

      const [first] = port.claimNext.mock.calls[0];
      const [second] = port.claimNext.mock.calls[1];
      expect(first).toEqual({
        leaseToken: expect.any(String),
        now,
        leaseExpiresAt: new Date('2026-11-16T12:01:00.000Z'),
      });
      expect(second.leaseToken).not.toBe(first.leaseToken);
    });

    // ---------------------------------------------------------------------
    // The provider, as documented (verified 16 Nov 2026). No network: `fetch`
    // is replaced.
    // ---------------------------------------------------------------------
    const BASE = 'https://us.posthog.com/api/projects/214303';
    const NOW = new Date('2026-11-16T12:00:00.000Z');
    const HOUR = 60 * 60_000;
    const REQUESTED = new Date('2026-11-16T10:00:00.000Z');
    const reply = (body: unknown, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      json: jest.fn().mockResolvedValue(body),
    });
    const notJson = (status = 202) => ({
      ok: true,
      status,
      json: jest.fn().mockRejectedValue(new SyntaxError('Unexpected token <')),
    });
    const persons = (...uuids: string[]) =>
      reply({
        results: uuids.map((uuid) => ({ uuid, id: 7, distinct_ids: ['x'] })),
        next: null,
        previous: null,
      });
    const accepted = (over: Record<string, unknown> = {}) =>
      reply(
        {
          persons_found: 1,
          persons_queued_for_deletion: 1,
          persons_deleted: 0,
          events_queued_for_deletion: true,
          recordings_queued_for_deletion: false,
          deletion_errors: [],
          ...over,
        },
        202,
      );
    // Rows are [uuid, status, created_at]; a row made after the request by default.
    const statusRows = (...rows: Array<[string, string, string?]>) =>
      reply({
        results: rows.map(([person_uuid, status, created_at]) => ({
          person_uuid,
          created_at: created_at ?? '2026-11-16T12:00:00Z',
          status,
          delete_verified_at: status === 'completed' ? 'x' : null,
        })),
      });
    const sentRow = (overrides: Record<string, unknown> = {}) =>
      leasedRow({
        vendor_job_id: 'requested:2026-11-16T10:00:00.000Z',
        vendor_person_uuids: ['uuid-a'],
        vendor_person_requested_at: REQUESTED,
        ...overrides,
      });
    const auth = { Authorization: 'Bearer phx_test_secret' };
    const token = () => port.claimNext.mock.calls[0][0].leaseToken;
    const noGiveUp = () => {
      expect(port.markFailed).not.toHaveBeenCalled();
      expect(port.suppress).not.toHaveBeenCalled();
    };

    describe('no request sent yet', () => {
      it('given the person is found and the deletion is accepted > then asks, records the request and checks again in 1 hour', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock
          .mockResolvedValueOnce(persons('uuid-a', 'uuid-b'))
          .mockResolvedValueOnce(accepted({ persons_found: 2 }));

        await expect(service.processDue(NOW)).resolves.toBe(true);

        expect(fetchMock).toHaveBeenCalledTimes(2);
        const [findUrl, findInit] = fetchMock.mock.calls[0];
        expect(findUrl).toBe(`${BASE}/persons/?distinct_id=user-6`);
        expect(findInit.method).toBeUndefined();
        expect(findInit.headers).toEqual(auth);
        expect(findInit.signal).toBeInstanceOf(AbortSignal);
        const [postUrl, postInit] = fetchMock.mock.calls[1];
        expect(postUrl).toBe(`${BASE}/persons/bulk_delete/`);
        expect(postInit.method).toBe('POST');
        expect(postInit.headers).toEqual({
          ...auth,
          'Content-Type': 'application/json',
        });
        expect(JSON.parse(postInit.body)).toEqual({
          distinct_ids: ['user-6'],
          delete_events: true,
        });
        expect(postInit.signal).toBeInstanceOf(AbortSignal);
        // What we are about to do is written before the request is sent.
        expect(port.recordAttempt).toHaveBeenCalledWith('row-1', token(), {
          personUuids: ['uuid-a', 'uuid-b'],
          personRequestedAt: NOW,
        });
        expect(port.recordRequest).toHaveBeenCalledWith('row-1', token(), {
          vendorJobId: 'requested:2026-11-16T12:00:00.000Z',
          receipt: {
            persons_found: 2,
            persons_queued_for_deletion: 1,
            events_queued_for_deletion: true,
          },
        });
        expect(port.markPending).toHaveBeenCalledWith(
          'row-1',
          token(),
          new Date(NOW.getTime() + HOUR),
        );
        expect(port.markDone).not.toHaveBeenCalled();
        expect(port.markRetry).not.toHaveBeenCalled();
        noGiveUp();
      });

      it('given the id has special characters > then it is URL-encoded in the find call', async () => {
        port.claimNext.mockResolvedValue(leasedRow({ distinct_id: 'a b&c=d' }));
        fetchMock
          .mockResolvedValueOnce(persons('uuid-a'))
          .mockResolvedValueOnce(accepted());
        await service.processDue(NOW);
        expect(fetchMock.mock.calls[0][0]).toBe(
          `${BASE}/persons/?distinct_id=a%20b%26c%3Dd`,
        );
      });

      it('given no person and persons_found 0 at the first look > then records the request and checks again in 24 hours, NOT verified', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock.mockResolvedValueOnce(persons()).mockResolvedValueOnce(
          accepted({
            persons_found: 0,
            persons_queued_for_deletion: 0,
            events_queued_for_deletion: false,
          }),
        );

        await service.processDue(NOW);

        // No person was found, so no time is recorded for the status filter.
        expect(port.recordAttempt).toHaveBeenCalledWith('row-1', token(), {
          personUuids: [],
        });
        expect(port.recordRequest).toHaveBeenCalledWith('row-1', token(), {
          vendorJobId: 'requested:2026-11-16T12:00:00.000Z',
          receipt: {
            persons_found: 0,
            persons_queued_for_deletion: 0,
            events_queued_for_deletion: false,
          },
        });
        expect(port.markPending).toHaveBeenCalledWith(
          'row-1',
          token(),
          new Date(NOW.getTime() + 24 * HOUR),
        );
        expect(port.markDone).not.toHaveBeenCalled();
        noGiveUp();
      });

      it('given no uuid in the list but persons_found above 0 > then pending, not verified', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock
          .mockResolvedValueOnce(persons())
          .mockResolvedValueOnce(accepted({ persons_found: 1 }))
          .mockResolvedValueOnce(persons());

        await service.processDue(NOW);

        // No uuid learned by either look: a day, not an hour.
        expect(port.markPending).toHaveBeenCalledWith(
          'row-1',
          token(),
          new Date(NOW.getTime() + 24 * HOUR),
        );
        expect(port.markDone).not.toHaveBeenCalled();
      });

      it('given the same uuid twice in the list > then it is kept once', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock
          .mockResolvedValueOnce(
            reply({ results: [{ uuid: 'uuid-a' }, { uuid: 'uuid-a' }] }),
          )
          .mockResolvedValueOnce(accepted());
        await service.processDue(NOW);
        expect(port.recordAttempt.mock.calls[0][2].personUuids).toEqual([
          'uuid-a',
        ]);
      });

      it('given deletion_errors with entries > then retries with a count and no entry in the message, and records nothing', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock
          .mockResolvedValueOnce(persons('uuid-a'))
          .mockResolvedValueOnce(
            accepted({
              deletion_errors: [
                { person_uuid: 'uuid-a', step: 'delete_person' },
                { person_uuid: 'uuid-secret-b', step: 'clickhouse' },
              ],
            }),
          );

        await service.processDue(NOW);

        expect(port.markRetry).toHaveBeenCalledWith('row-1', token(), {
          availableAt: new Date(NOW.getTime() + 30_000),
          message: 'PostHog persons bulk_delete reported 2 deletion error(s)',
        });
        const { message } = port.markRetry.mock.calls[0][2];
        expect(message).not.toContain('uuid-');
        expect(message).not.toContain('delete_person');
        expect(port.recordRequest).not.toHaveBeenCalled();
        expect(port.markDone).not.toHaveBeenCalled();
        expect(port.markPending).not.toHaveBeenCalled();
        noGiveUp();
      });

      it.each([
        ['a body that is not JSON', () => notJson()],
        ['a body that is an array', () => reply([], 202)],
        ['a body that is null', () => reply(null, 202)],
        [
          'a body without deletion_errors',
          () => reply({ persons_found: 1 }, 202),
        ],
        [
          'deletion_errors that is not an array',
          () => reply({ persons_found: 1, deletion_errors: 'none' }, 202),
        ],
      ])(
        'given %s from bulk_delete > then retries, never verified',
        async (_label, answer) => {
          port.claimNext.mockResolvedValue(leasedRow());
          fetchMock
            .mockResolvedValueOnce(persons())
            .mockResolvedValueOnce(answer());

          await service.processDue(NOW);

          expect(port.markRetry).toHaveBeenCalledWith('row-1', token(), {
            availableAt: new Date(NOW.getTime() + 30_000),
            message: 'unexpected answer from persons bulk_delete',
          });
          expect(port.markDone).not.toHaveBeenCalled();
          expect(port.recordRequest).not.toHaveBeenCalled();
          noGiveUp();
        },
      );

      it.each([
        ['persons_found missing', { deletion_errors: [] }],
        ['persons_found a string', { persons_found: '3', deletion_errors: [] }],
        ['persons_found null', { persons_found: null, deletion_errors: [] }],
        ['persons_found NaN-like', { persons_found: 'x', deletion_errors: [] }],
      ])('given %s > then retries and never verifies', async (_label, body) => {
        for (const found of [[], ['uuid-a']]) {
          port.claimNext.mockReset();
          port.markRetry.mockClear();
          port.claimNext.mockResolvedValue(leasedRow());
          fetchMock.mockReset();
          fetchMock
            .mockResolvedValueOnce(persons(...found))
            .mockResolvedValueOnce(reply(body, 202));

          await service.processDue(NOW);

          expect(port.markRetry).toHaveBeenCalledWith('row-1', token(), {
            availableAt: new Date(NOW.getTime() + 30_000),
            message: 'unexpected answer from persons bulk_delete',
          });
          expect(port.markDone).not.toHaveBeenCalled();
          expect(port.recordRequest).not.toHaveBeenCalled();
          expect(port.markPending).not.toHaveBeenCalled();
        }
      });

      it('given odd optional counts > then only those are coerced: a missing queued count is 0, a missing boolean false', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock
          .mockResolvedValueOnce(persons('uuid-a'))
          .mockResolvedValueOnce(
            reply(
              {
                persons_found: 1,
                persons_queued_for_deletion: null,
                events_queued_for_deletion: 'yes',
                deletion_errors: [],
              },
              202,
            ),
          );
        await service.processDue(NOW);
        expect(port.recordRequest.mock.calls[0][2].receipt).toEqual({
          persons_found: 1,
          persons_queued_for_deletion: 0,
          events_queued_for_deletion: false,
        });
      });

      it.each([
        ['entries with no uuid', { results: [{ id: 5 }] }],
        ['an entry with an empty uuid', { results: [{ uuid: '' }] }],
        ['entries that are not objects', { results: [null, 7, 'x'] }],
        ['a numeric uuid', { results: [{ uuid: 9 }] }],
      ])(
        'given a find answer with %s > then retries without asking for a deletion',
        async (_label, body) => {
          port.claimNext.mockResolvedValue(leasedRow());
          fetchMock.mockResolvedValueOnce(reply(body));

          await service.processDue(NOW);

          expect(fetchMock).toHaveBeenCalledTimes(1);
          expect(port.markRetry.mock.calls[0][2].message).toBe(
            'unexpected answer from persons list',
          );
          expect(port.markDone).not.toHaveBeenCalled();
          expect(port.recordRequest).not.toHaveBeenCalled();
        },
      );

      it('given the find call is not ok > then retries without asking for a deletion', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock.mockResolvedValueOnce(reply({}, 500));

        await service.processDue(NOW);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(port.markRetry.mock.calls[0][2].message).toBe(
          'PostHog persons list failed: HTTP 500',
        );
      });

      it.each([
        ['results that is not an array', { results: {} }],
        ['no results', {}],
        ['an array body', []],
      ])(
        'given a find answer with %s > then retries without asking for a deletion',
        async (_label, body) => {
          port.claimNext.mockResolvedValue(leasedRow());
          fetchMock.mockResolvedValueOnce(reply(body));

          await service.processDue(NOW);

          expect(fetchMock).toHaveBeenCalledTimes(1);
          expect(port.markRetry.mock.calls[0][2].message).toBe(
            'unexpected answer from persons list',
          );
          expect(port.markDone).not.toHaveBeenCalled();
        },
      );

      it('given bulk_delete is not ok > then retries with the HTTP status only', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock
          .mockResolvedValueOnce(persons('uuid-a'))
          .mockResolvedValueOnce(reply({ detail: 'nope' }, 403));

        await service.processDue(NOW);

        expect(port.markRetry.mock.calls[0][2].message).toBe(
          'PostHog persons bulk_delete failed: HTTP 403',
        );
        expect(port.recordRequest).not.toHaveBeenCalled();
      });

      it('given a row claimed with a token > then every write presents that same token', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock
          .mockResolvedValueOnce(persons('uuid-a'))
          .mockResolvedValueOnce(accepted());

        await service.processDue(NOW);

        expect(port.recordRequest.mock.calls[0][1]).toBe(token());
        expect(port.markPending.mock.calls[0][1]).toBe(token());
      });
    });

    describe('request already sent', () => {
      it('given every uuid has only completed rows > then verified as provider_completed', async () => {
        port.claimNext.mockResolvedValue(
          sentRow({ vendor_person_uuids: ['uuid-a', 'uuid-b'] }),
        );
        fetchMock
          .mockResolvedValueOnce(statusRows(['uuid-a', 'completed']))
          .mockResolvedValueOnce(
            statusRows(['uuid-b', 'completed'], ['uuid-b', 'completed']),
          );

        await service.processDue(NOW);

        expect(fetchMock).toHaveBeenCalledTimes(2);
        for (const [i, uuid] of ['uuid-a', 'uuid-b'].entries()) {
          const [url, init] = fetchMock.mock.calls[i];
          expect(url).toBe(
            `${BASE}/persons/deletion_status/?person_uuid=${uuid}`,
          );
          expect(init.method).toBeUndefined();
          expect(init.headers).toEqual(auth);
          expect(init.signal).toBeInstanceOf(AbortSignal);
        }
        expect(port.markDone).toHaveBeenCalledWith('row-1', token(), {
          at: NOW,
          verification: 'provider_completed',
        });
        expect(port.markPending).not.toHaveBeenCalled();
        expect(port.recordRequest).not.toHaveBeenCalled();
        noGiveUp();
      });

      it('polls deletion_status for multiple uuids concurrently via Promise.all', async () => {
        port.claimNext.mockResolvedValue(
          sentRow({ vendor_person_uuids: ['uuid-a', 'uuid-b'] }),
        );
        let releaseFirst: ((res: Response) => void) | undefined;
        let releaseSecond: ((res: Response) => void) | undefined;
        fetchMock
          .mockImplementationOnce(
            () =>
              new Promise<Response>((resolve) => {
                releaseFirst = resolve;
              }),
          )
          .mockImplementationOnce(
            () =>
              new Promise<Response>((resolve) => {
                releaseSecond = resolve;
              }),
          );

        const pending = service.processDue(NOW);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(fetchMock).toHaveBeenCalledTimes(2);
        releaseFirst!(
          statusRows(['uuid-a', 'completed']) as unknown as Response,
        );
        releaseSecond!(
          statusRows(['uuid-b', 'pending']) as unknown as Response,
        );
        await pending;

        expect(port.markPending).toHaveBeenCalledWith(
          'row-1',
          token(),
          new Date(NOW.getTime() + 6 * HOUR),
        );
        expect(port.markDone).not.toHaveBeenCalled();
      });

      it('given one pending row > then pending again in 6 hours', async () => {
        port.claimNext.mockResolvedValue(sentRow());
        fetchMock.mockResolvedValueOnce(statusRows(['uuid-a', 'pending']));

        await service.processDue(NOW);

        expect(port.markPending).toHaveBeenCalledWith(
          'row-1',
          token(),
          new Date(NOW.getTime() + 6 * HOUR),
        );
        expect(port.markDone).not.toHaveBeenCalled();
        noGiveUp();
      });

      it('given a completed and a pending row for the same uuid > then pending', async () => {
        port.claimNext.mockResolvedValue(sentRow());
        fetchMock.mockResolvedValueOnce(
          statusRows(['uuid-a', 'completed'], ['uuid-a', 'pending']),
        );
        await service.processDue(NOW);
        expect(port.markDone).not.toHaveBeenCalled();
        expect(port.markPending).toHaveBeenCalledTimes(1);
      });

      // The old code read a field the provider never sends, so an empty or
      // unrelated answer marked every request done at its first poll.
      it('given no status row for the uuid > then pending, NOT verified (the old bug)', async () => {
        port.claimNext.mockResolvedValue(sentRow());
        fetchMock.mockResolvedValueOnce(reply({ results: [] }));

        await service.processDue(NOW);

        expect(port.markDone).not.toHaveBeenCalled();
        expect(port.suppress).not.toHaveBeenCalled();
        expect(port.markPending).toHaveBeenCalledWith(
          'row-1',
          token(),
          new Date(NOW.getTime() + 6 * HOUR),
        );
      });

      it('given a status answer that lists other persons only > then pending', async () => {
        port.claimNext.mockResolvedValue(sentRow());
        fetchMock.mockResolvedValueOnce(
          statusRows(['uuid-other', 'completed'], ['uuid-third', 'completed']),
        );
        await service.processDue(NOW);
        expect(port.markDone).not.toHaveBeenCalled();
        expect(port.markPending).toHaveBeenCalledTimes(1);
      });

      it('given a row for the uuid with an unknown status > then pending', async () => {
        port.claimNext.mockResolvedValue(sentRow());
        fetchMock.mockResolvedValueOnce(statusRows(['uuid-a', 'weird']));
        await service.processDue(NOW);
        expect(port.markDone).not.toHaveBeenCalled();
      });

      describe('only status rows made by our request count', () => {
        const OLD = '2026-01-01T00:00:00Z';
        const pendingFor6h = () =>
          expect(port.markPending).toHaveBeenCalledWith(
            'row-1',
            token(),
            new Date(NOW.getTime() + 6 * HOUR),
          );

        it('given only an old completed row > then pending, not verified (a person deleted before and back)', async () => {
          port.claimNext.mockResolvedValue(sentRow());
          fetchMock.mockResolvedValueOnce(
            statusRows(['uuid-a', 'completed', OLD]),
          );
          await service.processDue(NOW);
          expect(port.markDone).not.toHaveBeenCalled();
          pendingFor6h();
          noGiveUp();
        });

        it('given an old completed row and a new pending row > then pending', async () => {
          port.claimNext.mockResolvedValue(sentRow());
          fetchMock.mockResolvedValueOnce(
            statusRows(
              ['uuid-a', 'completed', OLD],
              ['uuid-a', 'pending', '2026-11-16T12:00:00Z'],
            ),
          );
          await service.processDue(NOW);
          expect(port.markDone).not.toHaveBeenCalled();
          pendingFor6h();
        });

        it('given an old completed row and a new completed row > then verified', async () => {
          port.claimNext.mockResolvedValue(sentRow());
          fetchMock.mockResolvedValueOnce(
            statusRows(
              ['uuid-a', 'completed', OLD],
              ['uuid-a', 'completed', '2026-11-16T12:00:00Z'],
            ),
          );
          await service.processDue(NOW);
          expect(port.markDone).toHaveBeenCalledWith('row-1', token(), {
            at: NOW,
            verification: 'provider_completed',
          });
        });

        it('given an old pending row and a new completed row > then pending: a row that is not completed, of any age, is never proof', async () => {
          port.claimNext.mockResolvedValue(sentRow());
          fetchMock.mockResolvedValueOnce(
            statusRows(
              ['uuid-a', 'pending', OLD],
              ['uuid-a', 'completed', '2026-11-16T12:00:00Z'],
            ),
          );
          await service.processDue(NOW);
          expect(port.markDone).not.toHaveBeenCalled();
          pendingFor6h();
        });

        it.each([
          ['a status the provider does not document', 'failed'],
          ['an empty status', ''],
        ])(
          'given a counted row with %s > then pending, never verified',
          async (_name, status) => {
            port.claimNext.mockResolvedValue(sentRow());
            fetchMock.mockResolvedValueOnce(
              statusRows(['uuid-a', status, '2026-11-16T12:00:00Z']),
            );
            await service.processDue(NOW);
            expect(port.markDone).not.toHaveBeenCalled();
            pendingFor6h();
          },
        );

        it('given a row exactly 60 seconds before the request > then it counts; a millisecond earlier it does not', async () => {
          port.claimNext.mockResolvedValue(sentRow());
          fetchMock.mockResolvedValueOnce(
            statusRows(['uuid-a', 'completed', '2026-11-16T09:59:00.000Z']),
          );
          await service.processDue(NOW);
          expect(port.markDone).toHaveBeenCalledTimes(1);

          port.markDone.mockClear();
          port.markPending.mockClear();
          fetchMock.mockResolvedValueOnce(
            statusRows(['uuid-a', 'completed', '2026-11-16T09:58:59.999Z']),
          );
          await service.processDue(NOW);
          expect(port.markDone).not.toHaveBeenCalled();
          expect(port.markPending).toHaveBeenCalledTimes(1);
        });

        it.each([
          ['no created_at', undefined],
          ['an unparseable created_at', 'last tuesday'],
          ['a null created_at', null],
          ['a numeric created_at', 1763290000000],
        ])(
          'given a completed row with %s > then it does not count',
          async (_l, created_at) => {
            port.claimNext.mockResolvedValue(sentRow());
            fetchMock.mockResolvedValueOnce(
              reply({
                results: [
                  { person_uuid: 'uuid-a', status: 'completed', created_at },
                ],
              }),
            );
            await service.processDue(NOW);
            expect(port.markDone).not.toHaveBeenCalled();
            pendingFor6h();
          },
        );

        it('given a legacy request time on the job marker and no recorded time > then that time is used', async () => {
          port.claimNext.mockResolvedValue(
            sentRow({
              vendor_person_requested_at: undefined,
              vendor_job_id: 'requested:2026-11-16T11:00:00.000Z',
            }),
          );
          fetchMock.mockResolvedValueOnce(
            statusRows(['uuid-a', 'completed', '2026-11-16T10:30:00Z']),
          );
          await service.processDue(NOW);
          // 10:30 is before 11:00 minus the margin: not ours.
          expect(port.markDone).not.toHaveBeenCalled();

          port.claimNext.mockResolvedValue(
            sentRow({
              vendor_person_requested_at: undefined,
              vendor_job_id: 'requested:2026-11-16T11:00:00.000Z',
            }),
          );
          fetchMock.mockResolvedValueOnce(
            statusRows(['uuid-a', 'completed', '2026-11-16T10:59:30Z']),
          );
          await service.processDue(NOW);
          expect(port.markDone).toHaveBeenCalledTimes(1);
        });

        it('given uuids but no recorded time and no parseable marker > then pending, never verified', async () => {
          port.claimNext.mockResolvedValue(
            sentRow({
              vendor_person_requested_at: undefined,
              vendor_job_id: 'requested:garbage',
            }),
          );
          fetchMock.mockResolvedValueOnce(
            statusRows(['uuid-a', 'completed', '2030-01-01T00:00:00Z']),
          );
          await service.processDue(NOW);
          expect(port.markDone).not.toHaveBeenCalled();
          pendingFor6h();
        });
      });

      it('given several uuids and one not completed > then pending', async () => {
        port.claimNext.mockResolvedValue(
          sentRow({ vendor_person_uuids: ['uuid-a', 'uuid-b'] }),
        );
        fetchMock
          .mockResolvedValueOnce(statusRows(['uuid-a', 'completed']))
          .mockResolvedValueOnce(statusRows(['uuid-b', 'pending']));

        await service.processDue(NOW);

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(port.markDone).not.toHaveBeenCalled();
        expect(port.markPending).toHaveBeenCalledWith(
          'row-1',
          token(),
          new Date(NOW.getTime() + 6 * HOUR),
        );
      });

      it('given several uuids and the second has no row > then pending', async () => {
        port.claimNext.mockResolvedValue(
          sentRow({ vendor_person_uuids: ['uuid-a', 'uuid-b'] }),
        );
        fetchMock
          .mockResolvedValueOnce(statusRows(['uuid-a', 'completed']))
          .mockResolvedValueOnce(reply({ results: [] }));
        await service.processDue(NOW);
        expect(port.markDone).not.toHaveBeenCalled();
      });

      it.each([
        ['results that is not an array', { results: 'done' }],
        ['results that is an object', { results: {} }],
        ['no results', {}],
        ['a null body', null],
        ['an array body', [{ person_uuid: 'uuid-a', status: 'completed' }]],
      ])(
        'given a status answer with %s > then retries, never verified',
        async (_label, body) => {
          port.claimNext.mockResolvedValue(sentRow());
          fetchMock.mockResolvedValueOnce(reply(body));

          await service.processDue(NOW);

          expect(port.markRetry).toHaveBeenCalledWith('row-1', token(), {
            availableAt: new Date(NOW.getTime() + 30_000),
            message: 'unexpected answer from persons deletion_status',
          });
          expect(port.markDone).not.toHaveBeenCalled();
          expect(port.markPending).not.toHaveBeenCalled();
        },
      );

      it('given a status answer that is not JSON > then retries', async () => {
        port.claimNext.mockResolvedValue(sentRow());
        fetchMock.mockResolvedValueOnce(notJson(200));
        await service.processDue(NOW);
        expect(port.markRetry.mock.calls[0][2].message).toBe(
          'unexpected answer from persons deletion_status',
        );
      });

      it('given the status call is not ok > then retries with the HTTP status', async () => {
        port.claimNext.mockResolvedValue(sentRow());
        fetchMock.mockResolvedValueOnce(reply({}, 502));
        await service.processDue(NOW);
        expect(port.markRetry.mock.calls[0][2].message).toBe(
          'PostHog persons deletion_status failed: HTTP 502',
        );
        expect(port.markDone).not.toHaveBeenCalled();
      });
    });

    describe('the second look at a row whose first look found nobody', () => {
      const second = (overrides: Record<string, unknown> = {}) =>
        leasedRow({
          vendor_job_id: 'requested:2026-11-15T12:00:00.000Z',
          vendor_person_uuids: [],
          vendor_receipt: {
            persons_found: 0,
            persons_queued_for_deletion: 0,
            events_queued_for_deletion: false,
          },
          vendor_requests_sent: 1,
          vendor_answers_read: 1,
          ...overrides,
        });

      it('given nobody again > then verified as no_person_found, with no new request', async () => {
        port.claimNext.mockResolvedValue(second());
        fetchMock.mockResolvedValueOnce(persons());

        await service.processDue(NOW);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(port.markDone).toHaveBeenCalledWith('row-1', token(), {
          at: NOW,
          verification: 'no_person_found',
        });
        expect(port.recordRequest).not.toHaveBeenCalled();
        noGiveUp();
      });

      it('given a person is there now > then requests again, records the uuids and the time of this request, pending in 1 hour', async () => {
        port.claimNext.mockResolvedValue(second());
        fetchMock
          .mockResolvedValueOnce(persons('uuid-new'))
          .mockResolvedValueOnce(accepted());

        await service.processDue(NOW);

        expect(port.recordAttempt).toHaveBeenCalledWith('row-1', token(), {
          personUuids: ['uuid-new'],
          personRequestedAt: NOW,
        });
        expect(port.recordRequest).toHaveBeenCalledWith('row-1', token(), {
          vendorJobId: 'requested:2026-11-16T12:00:00.000Z',
          receipt: expect.objectContaining({ persons_found: 1 }),
        });
        expect(port.markPending).toHaveBeenCalledWith(
          'row-1',
          token(),
          new Date(NOW.getTime() + HOUR),
        );
        expect(port.markDone).not.toHaveBeenCalled();
      });

      it('given the delete call once reported a person the lookup did not return, and nobody now > then person_absent_events_unverified', async () => {
        port.claimNext.mockResolvedValue(
          second({
            vendor_receipt: {
              persons_found: 1,
              persons_queued_for_deletion: 1,
              events_queued_for_deletion: true,
            },
          }),
        );
        fetchMock.mockResolvedValueOnce(persons());
        await service.processDue(NOW);
        expect(port.markDone).toHaveBeenCalledWith('row-1', token(), {
          at: NOW,
          verification: 'person_absent_events_unverified',
        });
      });
    });

    describe('a row with no uuid recorded (the old code sent it)', () => {
      const legacy = (overrides: Record<string, unknown> = {}) =>
        leasedRow({
          vendor_job_id: 'requested:2026-07-01T00:00:00.000Z',
          ...overrides,
        });

      it('given the person is still there > then sends the request again with the uuids now known, and checks in 1 hour', async () => {
        port.claimNext.mockResolvedValue(legacy());
        fetchMock
          .mockResolvedValueOnce(persons('uuid-a'))
          .mockResolvedValueOnce(accepted());

        await service.processDue(NOW);

        expect(fetchMock.mock.calls[0][0]).toBe(
          `${BASE}/persons/?distinct_id=user-6`,
        );
        expect(fetchMock.mock.calls[1][0]).toBe(`${BASE}/persons/bulk_delete/`);
        // The old code's request time, from its marker, is the filter time.
        expect(port.recordAttempt).toHaveBeenCalledWith('row-1', token(), {
          personUuids: ['uuid-a'],
          personRequestedAt: new Date('2026-07-01T00:00:00.000Z'),
        });
        expect(port.recordRequest).toHaveBeenCalledWith('row-1', token(), {
          vendorJobId: 'requested:2026-11-16T12:00:00.000Z',
          receipt: expect.objectContaining({ persons_found: 1 }),
        });
        expect(port.markPending).toHaveBeenCalledWith(
          'row-1',
          token(),
          new Date(NOW.getTime() + HOUR),
        );
        expect(port.markDone).not.toHaveBeenCalled();
      });

      it('given an empty uuid list is recorded and the person is still there > the same', async () => {
        port.claimNext.mockResolvedValue(legacy({ vendor_person_uuids: [] }));
        fetchMock
          .mockResolvedValueOnce(persons('uuid-a'))
          .mockResolvedValueOnce(accepted());
        await service.processDue(NOW);
        expect(port.recordRequest).toHaveBeenCalledTimes(1);
        expect(port.markDone).not.toHaveBeenCalled();
      });

      it('given a marker that does not parse > then the row requested_at is the time', async () => {
        const requestedAt = new Date('2026-06-01T00:00:00.000Z');
        port.claimNext.mockResolvedValue(
          legacy({
            vendor_job_id: 'requested:nonsense',
            requested_at: requestedAt,
          }),
        );
        fetchMock
          .mockResolvedValueOnce(persons('uuid-a'))
          .mockResolvedValueOnce(accepted());
        await service.processDue(NOW);
        expect(port.recordAttempt.mock.calls[0][2].personRequestedAt).toEqual(
          requestedAt,
        );
      });

      it('given the person is gone > then verified as person_absent_events_unverified, with no new request', async () => {
        port.claimNext.mockResolvedValue(legacy());
        fetchMock.mockResolvedValueOnce(persons());

        await service.processDue(NOW);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(port.markDone).toHaveBeenCalledWith('row-1', token(), {
          at: NOW,
          verification: 'person_absent_events_unverified',
        });
        expect(port.recordRequest).not.toHaveBeenCalled();
        expect(port.markPending).not.toHaveBeenCalled();
        noGiveUp();
      });

      it('given the find call fails > then retries and verifies nothing', async () => {
        port.claimNext.mockResolvedValue(legacy());
        fetchMock.mockResolvedValueOnce(reply({}, 500));
        await service.processDue(NOW);
        expect(port.markRetry).toHaveBeenCalledTimes(1);
        expect(port.markDone).not.toHaveBeenCalled();
      });
    });

    describe('errors', () => {
      it('given an error_count of n > then the retry is 30 s times 2 to the n, capped at 6 hours', async () => {
        for (const [errorCount, backoffMs] of [
          [undefined, 30_000],
          [0, 30_000],
          [1, 60_000],
          [2, 120_000],
          [3, 240_000],
          [5, 960_000],
          [8, 7_680_000],
          [9, 15_360_000],
          [10, 21_600_000],
          [11, 21_600_000],
          [500, 21_600_000],
        ] as const) {
          port.markRetry.mockClear();
          port.claimNext.mockResolvedValue(
            leasedRow({ attempts: 99, error_count: errorCount }),
          );
          fetchMock.mockReset();
          fetchMock.mockResolvedValue(reply({}, 500));
          await service.processDue(NOW);
          expect(port.markRetry.mock.calls[0][2].availableAt).toEqual(
            new Date(NOW.getTime() + backoffMs),
          );
        }
      });

      it('given a row with many attempts that errors > then it is retried, never marked failed', async () => {
        port.claimNext.mockResolvedValue(leasedRow({ attempts: 8 }));
        fetchMock.mockResolvedValue(reply({}, 500));

        await expect(service.processDue(NOW)).resolves.toBe(true);

        expect(port.markRetry).toHaveBeenCalledTimes(1);
        expect(port.markFailed).not.toHaveBeenCalled();
        noGiveUp();
      });

      it('given attempts alone are high and the calls succeed > then attempts decide nothing', async () => {
        port.claimNext.mockResolvedValue(sentRow({ attempts: 500 }));
        fetchMock.mockResolvedValueOnce(statusRows(['uuid-a', 'pending']));
        await service.processDue(NOW);
        expect(port.markPending).toHaveBeenCalledTimes(1);
        expect(port.markRetry).not.toHaveBeenCalled();
      });

      it('given a timeout or a network error > then retries with that message', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock.mockRejectedValue(new Error('The operation timed out'));
        await service.processDue(NOW);
        expect(port.markRetry).toHaveBeenCalledWith('row-1', token(), {
          availableAt: new Date(NOW.getTime() + 30_000),
          message: 'The operation timed out',
        });
      });

      it('given a failure with a long message > then persists only its first 1000 characters', async () => {
        port.claimNext.mockResolvedValue(leasedRow({ attempts: 2 }));
        fetchMock.mockRejectedValue(new Error('x'.repeat(1_500)));

        await service.processDue();

        expect(port.markRetry.mock.calls[0][2].message).toBe('x'.repeat(1_000));
      });

      it('given a non-Error is thrown > then its string is the message', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock.mockRejectedValue('plain failure');
        await service.processDue(NOW);
        expect(port.markRetry.mock.calls[0][2].message).toBe('plain failure');
      });

      it('given an error that names the key or the id > then neither is stored or logged', async () => {
        port.claimNext.mockResolvedValue(leasedRow({ distinct_id: 'user-6' }));
        fetchMock.mockRejectedValue(
          new Error(
            `fetch failed for ${BASE}/persons/?distinct_id=user-6 with Bearer phx_test_secret and user-6`,
          ),
        );

        await service.processDue(NOW);

        const { message } = port.markRetry.mock.calls[0][2];
        expect(message).not.toContain('phx_test_secret');
        expect(message).not.toContain('user-6');
        for (const entry of logs) {
          expect(entry.text).not.toContain('phx_test_secret');
          expect(entry.text).not.toContain('user-6');
        }
      });

      it('given the first error > then warns with the count and does not log at error', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock.mockResolvedValue(reply({}, 500));

        await service.processDue(NOW);

        expect(logs.filter((l) => l.level === 'error')).toHaveLength(0);
        const warns = logs.filter((l) => l.level === 'warn');
        expect(warns).toHaveLength(1);
        expect(warns[0].text).toContain('error 1');
        expect(warns[0].text).toContain('HTTP 500');
      });

      it.each([
        [6, 'warn'],
        [7, 'error'],
        [8, 'warn'],
        [14, 'warn'],
        [15, 'error'],
        [23, 'error'],
      ])(
        'given an error_count of %i before this error > then it logs at %s',
        async (before, level) => {
          port.claimNext.mockResolvedValue(leasedRow({ error_count: before }));
          fetchMock.mockResolvedValue(reply({}, 500));

          await service.processDue(NOW);

          // However many errors, the row is retried and never given up on.
          expect(port.markRetry).toHaveBeenCalledTimes(1);
          expect(port.markFailed).not.toHaveBeenCalled();
          const entries = logs.filter(
            (l) => l.level === 'warn' || l.level === 'error',
          );
          expect(entries).toHaveLength(1);
          expect(entries[0].level).toBe(level);
          expect(entries[0].text).toContain(`${before + 1}`);
          if (level === 'error') {
            expect(entries[0].text).toContain('still being retried');
          }
        },
      );

      it('given recordAttempt answers lost > then the request is not sent and nothing else is written', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock.mockResolvedValueOnce(persons('uuid-a'));
        port.recordAttempt.mockResolvedValue('lost');
        await expect(service.processDue(NOW)).resolves.toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(port.recordRequest).not.toHaveBeenCalled();
        expect(port.markPending).not.toHaveBeenCalled();
        expect(port.markRetry).not.toHaveBeenCalled();
      });

      it('given recordPersons answers lost > then nothing else is written for the row', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock
          .mockResolvedValueOnce(persons())
          .mockResolvedValueOnce(accepted({ persons_found: 1 }))
          .mockResolvedValueOnce(persons('uuid-9'));
        port.recordPersons.mockResolvedValue('lost');
        await expect(service.processDue(NOW)).resolves.toBe(true);
        expect(port.markPending).not.toHaveBeenCalled();
        expect(port.markRetry).not.toHaveBeenCalled();
      });

      it('given recordRequest answers lost > then nothing else is written for the row', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock
          .mockResolvedValueOnce(persons('uuid-a'))
          .mockResolvedValueOnce(accepted());
        port.recordRequest.mockResolvedValue('lost');
        await expect(service.processDue(NOW)).resolves.toBe(true);
        expect(port.markPending).not.toHaveBeenCalled();
        expect(port.markDone).not.toHaveBeenCalled();
        expect(port.markRetry).not.toHaveBeenCalled();
      });

      it('given markPending answers lost > then nothing else is written for the row', async () => {
        port.claimNext.mockResolvedValue(sentRow());
        fetchMock.mockResolvedValueOnce(statusRows(['uuid-a', 'pending']));
        port.markPending.mockResolvedValue('lost');
        await expect(service.processDue(NOW)).resolves.toBe(true);
        expect(port.markPending).toHaveBeenCalledTimes(1);
        expect(port.markDone).not.toHaveBeenCalled();
        expect(port.markRetry).not.toHaveBeenCalled();
      });

      it('given markRetry answers lost > then it is the last write', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock.mockResolvedValue(reply({}, 500));
        port.markRetry.mockResolvedValue('lost');
        await expect(service.processDue(NOW)).resolves.toBe(true);
        expect(port.markRetry).toHaveBeenCalledTimes(1);
        expect(port.markPending).not.toHaveBeenCalled();
        expect(port.markDone).not.toHaveBeenCalled();
      });

      it('given a lost write after a successful call > then nothing else is written', async () => {
        port.claimNext.mockResolvedValue(sentRow());
        fetchMock.mockResolvedValueOnce(statusRows(['uuid-a', 'completed']));
        port.markDone.mockResolvedValue('lost');
        await expect(service.processDue(NOW)).resolves.toBe(true);
        expect(port.markRetry).not.toHaveBeenCalled();
      });
    });

    describe('error_count and success', () => {
      it('given a row with errors that now polls fine > then markPending is the write that clears the count', async () => {
        port.claimNext.mockResolvedValue(sentRow({ error_count: 4 }));
        fetchMock.mockResolvedValueOnce(statusRows(['uuid-a', 'pending']));
        await service.processDue(NOW);
        // The port's markPending sets error_count 0 and markDone too
        // (adapter spec and contract pin both): the service writes through them
        // and never through markRetry.
        expect(port.markPending).toHaveBeenCalledTimes(1);
        expect(port.markRetry).not.toHaveBeenCalled();
      });

      it('given a stored row after a success and an error > then the next error counts 1 again', async () => {
        port.claimNext.mockResolvedValue(leasedRow({ error_count: 0 }));
        fetchMock.mockResolvedValue(reply({}, 500));
        await service.processDue(NOW);
        expect(port.markRetry.mock.calls[0][2].availableAt).toEqual(
          new Date(NOW.getTime() + 30_000),
        );
      });
    });

    // ---------------------------------------------------------------------
    // Whole sequences, claim after claim, on a small in-memory store that
    // keeps what the port's adapter keeps (the contract pins the real one).
    // ---------------------------------------------------------------------
    describe('sequences over several claims', () => {
      const DAY = 24 * HOUR;
      const at = (n: number) => new Date(NOW.getTime() + n * DAY);
      const statusAfter = (uuid: string, status = 'completed') =>
        statusRows([uuid, status, '2026-11-16T12:01:00Z']);
      const timeout = () =>
        Promise.reject(new Error('The operation timed out'));

      function store(initial: Record<string, unknown> = {}) {
        const row: Record<string, any> = {
          _id: 'row-1',
          distinct_id: 'user-6',
          status: 'pending',
          attempts: 0,
          available_at: new Date(0),
          requested_at: new Date('2026-11-16T00:00:00.000Z'),
          ...initial,
        };
        const calls: string[] = [];
        let lostAt: string | undefined;
        const answer = (name: string, write: () => void) => {
          calls.push(name);
          if (name === lostAt) return 'lost';
          write();
          return 'applied';
        };
        const setPersons = (uuids: readonly string[], when?: Date) => {
          if (uuids.length > 0) row.vendor_person_uuids = [...uuids];
          if (when && !row.vendor_person_requested_at) {
            row.vendor_person_requested_at = when;
          }
        };
        const fake = {
          claimNext: jest.fn(async ({ now }: { now: Date }) => {
            if (row.status !== 'pending' || row.available_at > now) return null;
            row.status = 'leased';
            row.lease_token = 'tok';
            row.attempts += 1;
            return { ...row };
          }),
          recordAttempt: jest.fn(async (_id: unknown, _t: string, a: any) =>
            answer('recordAttempt', () => {
              setPersons(a.personUuids, a.personRequestedAt);
              row.vendor_requests_sent = (row.vendor_requests_sent ?? 0) + 1;
            }),
          ),
          recordPersons: jest.fn(async (_id: unknown, _t: string, a: any) =>
            answer('recordPersons', () =>
              setPersons(a.personUuids, a.personRequestedAt),
            ),
          ),
          recordRequest: jest.fn(async (_id: unknown, _t: string, a: any) =>
            answer('recordRequest', () => {
              row.vendor_job_id = a.vendorJobId;
              row.vendor_receipt = a.receipt;
              row.vendor_answers_read = (row.vendor_answers_read ?? 0) + 1;
            }),
          ),
          markPending: jest.fn(async (_id: unknown, _t: string, when: Date) =>
            answer('markPending', () => {
              row.status = 'pending';
              row.available_at = when;
              row.error_count = 0;
            }),
          ),
          markRetry: jest.fn(async (_id: unknown, _t: string, r: any) =>
            answer('markRetry', () => {
              row.status = 'pending';
              row.available_at = r.availableAt;
              row.error_count = (row.error_count ?? 0) + 1;
            }),
          ),
          markDone: jest.fn(async (_id: unknown, _t: string, d: any) =>
            answer('markDone', () => {
              row.status = 'suppressed';
              row.verification = d.verification;
              row.completed_at = d.at;
              if (d.verification === 'provider_completed') {
                row.verified_at = d.at;
              }
              delete row.vendor_person_uuids;
            }),
          ),
        };
        return {
          row,
          calls,
          fake,
          loseAt: (name: string) => {
            lostAt = name;
          },
        };
      }

      const use = (st: ReturnType<typeof store>) => {
        service = new PosthogPersonDeletionService(st.fake as never);
        return st;
      };
      const urls = () => fetchMock.mock.calls.map((c) => String(c[0]));
      const posts = () =>
        fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST');

      it('given a request accepted but never read, and then nobody and persons_found 0 > then the row polls the stored uuid and ends provider_completed only on a counted completed row', async () => {
        const st = use(store());
        // Claim 1: lookup u1, request accepted by PostHog but the call times out.
        fetchMock
          .mockResolvedValueOnce(persons('uuid-1'))
          .mockImplementationOnce(timeout);
        await service.processDue(at(0));
        expect(st.row.vendor_person_uuids).toEqual(['uuid-1']);
        expect(st.row.vendor_requests_sent).toBe(1);
        expect(st.row.vendor_job_id).toBeUndefined();

        // Claim 2: PostHog has deleted the person; lookup finds nobody and the
        // request answers persons_found 0.
        fetchMock
          .mockResolvedValueOnce(persons())
          .mockResolvedValueOnce(accepted({ persons_found: 0 }));
        await service.processDue(at(1));
        expect(st.row.status).toBe('pending');
        expect(st.row.verification).toBeUndefined();
        expect(st.row.vendor_person_uuids).toEqual(['uuid-1']);
        expect(st.row.vendor_requests_sent).toBe(2);
        expect(st.row.vendor_answers_read).toBe(1);
        // Not the 24 hour look: the stored uuid makes it 1 hour.
        expect(st.row.available_at).toEqual(new Date(at(1).getTime() + HOUR));

        // Claim 3: no status row yet, less than a day after the last request:
        // only polls, never ends.
        fetchMock.mockResolvedValueOnce(reply({ results: [] }));
        await service.processDue(new Date(at(1).getTime() + 2 * HOUR));
        expect(urls().pop()).toBe(
          `${BASE}/persons/deletion_status/?person_uuid=uuid-1`,
        );
        expect(st.row.status).toBe('pending');
        expect(st.row.verification).toBeUndefined();

        // Claim 4: a counted completed row: now it is proven.
        fetchMock.mockResolvedValueOnce(statusAfter('uuid-1'));
        await service.processDue(at(3));
        expect(st.row).toMatchObject({
          status: 'suppressed',
          verification: 'provider_completed',
          verified_at: at(3),
        });
        expect(st.fake.markDone).toHaveBeenCalledTimes(1);
      });

      it('given the lease is lost at recordAttempt > then no request is sent', async () => {
        const st = use(store());
        st.loseAt('recordAttempt');
        fetchMock.mockResolvedValueOnce(persons('uuid-1'));
        await service.processDue(at(0));
        expect(posts()).toHaveLength(0);
        expect(st.calls).toEqual(['recordAttempt']);
      });

      it('given recordAttempt is written before the request is sent', async () => {
        const st = use(store());
        const order: string[] = [];
        st.fake.recordAttempt.mockImplementationOnce(async () => {
          order.push('recordAttempt');
          return 'applied';
        });
        fetchMock
          .mockResolvedValueOnce(persons('uuid-1'))
          .mockImplementationOnce(() => {
            order.push('POST');
            return Promise.resolve(accepted());
          });
        await service.processDue(at(0));
        expect(order).toEqual(['recordAttempt', 'POST']);
      });

      it('given nobody, an unanswered request, then nobody and persons_found 0, then nobody 24 hours later > then person_absent_events_unverified (sent 2, read 1), no verified_at', async () => {
        const st = use(store());
        fetchMock
          .mockResolvedValueOnce(persons())
          .mockImplementationOnce(timeout);
        await service.processDue(at(0));
        fetchMock
          .mockResolvedValueOnce(persons())
          .mockResolvedValueOnce(accepted({ persons_found: 0 }));
        await service.processDue(at(1));
        expect(st.row.available_at).toEqual(new Date(at(1).getTime() + DAY));
        fetchMock.mockResolvedValueOnce(persons());
        await service.processDue(at(3));
        expect(st.row).toMatchObject({
          status: 'suppressed',
          verification: 'person_absent_events_unverified',
          vendor_requests_sent: 2,
          vendor_answers_read: 1,
        });
        expect(st.row).not.toHaveProperty('verified_at');
        expect(st.row.completed_at).toEqual(at(3));
      });

      it('given nobody, persons_found 0 answered, then nobody 24 hours later > then no_person_found (sent 1, read 1), no verified_at', async () => {
        const st = use(store());
        fetchMock
          .mockResolvedValueOnce(persons())
          .mockResolvedValueOnce(accepted({ persons_found: 0 }));
        await service.processDue(at(0));
        expect(st.row.available_at).toEqual(new Date(at(0).getTime() + DAY));
        fetchMock.mockResolvedValueOnce(persons());
        await service.processDue(at(2));
        expect(st.row).toMatchObject({
          status: 'suppressed',
          verification: 'no_person_found',
          vendor_requests_sent: 1,
          vendor_answers_read: 1,
        });
        expect(st.row).not.toHaveProperty('verified_at');
      });

      it('given nobody at the lookup, persons_found 1 and a second lookup that finds a person > then the uuids are stored, the row is polled and ends provider_completed on a counted row', async () => {
        const st = use(store());
        fetchMock
          .mockResolvedValueOnce(persons())
          .mockResolvedValueOnce(accepted({ persons_found: 1 }))
          .mockResolvedValueOnce(persons('uuid-9'));
        await service.processDue(at(0));
        expect(st.calls).toEqual([
          'recordAttempt',
          'recordRequest',
          'recordPersons',
          'markPending',
        ]);
        expect(st.fake.recordPersons).toHaveBeenCalledWith(
          'row-1',
          expect.any(String),
          {
            personUuids: ['uuid-9'],
            personRequestedAt: at(0),
          },
        );
        expect(st.row.vendor_person_uuids).toEqual(['uuid-9']);
        // Counted once: recordPersons is not a request.
        expect(st.row.vendor_requests_sent).toBe(1);
        expect(st.row.available_at).toEqual(new Date(at(0).getTime() + HOUR));

        fetchMock.mockResolvedValueOnce(statusAfter('uuid-9'));
        await service.processDue(at(1));
        expect(st.row).toMatchObject({
          status: 'suppressed',
          verification: 'provider_completed',
          verified_at: at(1),
        });
        expect(urls().pop()).toBe(
          `${BASE}/persons/deletion_status/?person_uuid=uuid-9`,
        );
      });

      it('given the same but the second lookup finds nobody > then the row ends person_absent_events_unverified, no verified_at', async () => {
        const st = use(store());
        fetchMock
          .mockResolvedValueOnce(persons())
          .mockResolvedValueOnce(accepted({ persons_found: 1 }))
          .mockResolvedValueOnce(persons());
        await service.processDue(at(0));
        expect(st.calls).not.toContain('recordPersons');
        // Nobody known and no uuid learned: a day, whatever the answer said.
        expect(st.row.available_at).toEqual(new Date(at(0).getTime() + DAY));
        fetchMock.mockResolvedValueOnce(persons());
        await service.processDue(at(1));
        expect(st.row).toMatchObject({
          status: 'suppressed',
          verification: 'person_absent_events_unverified',
        });
        expect(st.row).not.toHaveProperty('verified_at');
      });

      it('given a legacy row (marker, no receipt, no counters) and nobody > then person_absent_events_unverified, no verified_at', async () => {
        const st = use(
          store({ vendor_job_id: 'requested:2026-07-01T00:00:00.000Z' }),
        );
        fetchMock.mockResolvedValueOnce(persons());
        await service.processDue(at(0));
        expect(st.row.verification).toBe('person_absent_events_unverified');
        expect(st.row).not.toHaveProperty('verified_at');
      });

      it.each([
        [
          'an unanswered request',
          { vendor_requests_sent: 2, vendor_answers_read: 1 },
        ],
        ['no counters', {}],
        ['only one counter', { vendor_requests_sent: 1 }],
        [
          'more answers than requests',
          { vendor_requests_sent: 1, vendor_answers_read: 2 },
        ],
      ])(
        'given a receipt of 0 persons with %s > then not no_person_found',
        async (_l, counters) => {
          const st = use(
            store({
              vendor_job_id: 'requested:2026-11-15T12:00:00.000Z',
              vendor_receipt: {
                persons_found: 0,
                persons_queued_for_deletion: 0,
                events_queued_for_deletion: false,
              },
              ...counters,
            }),
          );
          fetchMock.mockResolvedValueOnce(persons());
          await service.processDue(at(0));
          expect(st.row.verification).toBe('person_absent_events_unverified');
        },
      );

      it('given a stored uuid and no answer read, and then the lookup finds nobody > then the row never ends through the nobody branch', async () => {
        const st = use(
          store({ vendor_person_uuids: ['uuid-1'], vendor_requests_sent: 1 }),
        );
        fetchMock
          .mockResolvedValueOnce(persons())
          .mockResolvedValueOnce(accepted({ persons_found: 0 }));
        await service.processDue(at(0));
        expect(st.row.status).toBe('pending');
        expect(st.row.vendor_person_uuids).toEqual(['uuid-1']);
      });

      it('given the lookup finds a uuid we already hold and a new one > then the stored one comes first, no duplicate', async () => {
        const st = use(
          store({ vendor_person_uuids: ['uuid-1'], vendor_requests_sent: 1 }),
        );
        fetchMock
          .mockResolvedValueOnce(persons('uuid-2', 'uuid-1'))
          .mockResolvedValueOnce(accepted({ persons_found: 2 }));
        await service.processDue(at(0));
        expect(st.fake.recordAttempt).toHaveBeenCalledWith(
          'row-1',
          expect.any(String),
          {
            personUuids: ['uuid-1', 'uuid-2'],
            personRequestedAt: at(0),
          },
        );
      });

      describe('a row the old code sent, sent back through the drain', () => {
        // What the re-arm leaves: pending, due now, the old marker, no receipt,
        // no counters and no uuids.
        const rearmed = () =>
          store({
            status: 'pending',
            attempts: 8,
            available_at: at(0),
            requested_at: new Date('2026-06-01T00:00:00.000Z'),
            vendor_job_id: 'requested:2026-07-01T00:00:00.000Z',
          });

        it('given the lookup finds nobody > then it closes as person_absent_events_unverified, with no new request', async () => {
          const st = use(rearmed());
          fetchMock.mockResolvedValueOnce(persons());
          await expect(
            service.advanceOne(at(0), {
              apiKey: 'phx_given_key',
              projectId: 'p',
            }),
          ).resolves.toEqual({
            claimed: true,
            outcome: 'closed_person_absent_events_unverified',
          });
          expect(st.row.status).toBe('suppressed');
          expect(st.row.verification).toBe('person_absent_events_unverified');
          expect(st.row.verified_at).toBeUndefined();
          expect(posts()).toHaveLength(0);
        });

        it('given the lookup finds a person > then it asks again and stores the old request time as the time status rows are compared with', async () => {
          const st = use(rearmed());
          fetchMock
            .mockResolvedValueOnce(persons('uuid-a'))
            .mockResolvedValueOnce(accepted());
          await service.processDue(at(0));
          expect(posts()).toHaveLength(1);
          expect(st.row.vendor_person_uuids).toEqual(['uuid-a']);
          expect(st.row.vendor_person_requested_at).toEqual(
            new Date('2026-07-01T00:00:00.000Z'),
          );
          expect(st.row.vendor_requests_sent).toBe(1);
          expect(st.row.vendor_job_id).toBe(`requested:${at(0).toISOString()}`);
          expect(st.row.status).toBe('pending');
        });
      });
    });

    describe('a status row time without an offset', () => {
      it.each([
        ['no offset, a day after the request', '2026-11-17T12:00:00'],
        ['a date only', '2026-11-17'],
        ['a space and no offset', '2026-11-17 12:00:00'],
        ['fractional seconds and no offset', '2026-11-17T12:00:00.123'],
      ])(
        'given a completed row with %s > then pending, whatever the time zone',
        async (_l, created_at) => {
          port.claimNext.mockResolvedValue(sentRow());
          fetchMock.mockResolvedValueOnce(
            statusRows(['uuid-a', 'completed', created_at]),
          );
          await service.processDue(NOW);
          expect(port.markDone).not.toHaveBeenCalled();
          expect(port.markPending).toHaveBeenCalledTimes(1);
        },
      );

      it.each([
        ['Z', '2026-11-16T12:00:00Z'],
        ['a lowercase z', '2026-11-16T12:00:00z'],
        ['+00:00', '2026-11-16T12:00:00+00:00'],
        ['+0700', '2026-11-16T19:00:00+0700'],
        ['-05:00', '2026-11-16T07:00:00.5-05:00'],
      ])(
        'given a completed row with the offset %s > then it counts',
        async (_l, created_at) => {
          port.claimNext.mockResolvedValue(sentRow());
          fetchMock.mockResolvedValueOnce(
            statusRows(['uuid-a', 'completed', created_at]),
          );
          await service.processDue(NOW);
          expect(port.markDone).toHaveBeenCalledTimes(1);
        },
      );
    });

    describe('a status row in the future, and the 60 second margin', () => {
      it('given a completed row dated far in the future > then pending, never verified', async () => {
        port.claimNext.mockResolvedValue(sentRow());
        fetchMock.mockResolvedValueOnce(
          statusRows(['uuid-a', 'completed', '2099-01-01T00:00:00Z']),
        );
        await service.processDue(NOW);
        expect(port.markDone).not.toHaveBeenCalled();
      });

      it('given a row exactly now plus 60 seconds > then it counts; 60.001 seconds it does not', async () => {
        port.claimNext.mockResolvedValue(sentRow());
        fetchMock.mockResolvedValueOnce(
          statusRows(['uuid-a', 'completed', '2026-11-16T12:01:00.000Z']),
        );
        await service.processDue(NOW);
        expect(port.markDone).toHaveBeenCalledTimes(1);

        port.markDone.mockClear();
        fetchMock.mockResolvedValueOnce(
          statusRows(['uuid-a', 'completed', '2026-11-16T12:01:00.001Z']),
        );
        await service.processDue(NOW);
        expect(port.markDone).not.toHaveBeenCalled();
      });

      it('given a completed row 61 seconds before the first request > then it does not count; 60 seconds before it does', async () => {
        port.claimNext.mockResolvedValue(sentRow());
        fetchMock.mockResolvedValueOnce(
          statusRows(['uuid-a', 'completed', '2026-11-16T09:58:59.000Z']),
        );
        await service.processDue(NOW);
        expect(port.markDone).not.toHaveBeenCalled();
        fetchMock.mockResolvedValueOnce(
          statusRows(['uuid-a', 'completed', '2026-11-16T09:59:00.000Z']),
        );
        await service.processDue(NOW);
        expect(port.markDone).toHaveBeenCalledTimes(1);
      });
    });

    describe('a lookup with an unusable entry among usable ones', () => {
      it('given one usable entry and one with no usable uuid > then retries and records nothing', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock.mockResolvedValueOnce(
          reply({ results: [{ uuid: 'uuid-a' }, { id: 5 }] }),
        );
        await service.processDue(NOW);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(port.markRetry.mock.calls[0][2].message).toBe(
          'unexpected answer from persons list',
        );
        expect(port.recordAttempt).not.toHaveBeenCalled();
        expect(port.recordRequest).not.toHaveBeenCalled();
        expect(port.markDone).not.toHaveBeenCalled();
      });
    });

    describe('redaction is case-insensitive', () => {
      it('given an upper-cased distinct id and key in an error > then neither is stored or logged', async () => {
        port.claimNext.mockResolvedValue(sentRow({ distinct_id: 'user-6' }));
        fetchMock.mockResolvedValueOnce(statusRows(['uuid-a', 'pending']));
        port.markPending.mockRejectedValueOnce(
          new Error('failed for USER-6 with key PHX_TEST_SECRET and User-6'),
        );
        await service.processDue(NOW);
        const { message } = port.markRetry.mock.calls[0][2];
        for (const secret of ['user-6', 'phx_test_secret']) {
          expect(message.toLowerCase()).not.toContain(secret);
          for (const entry of logs) {
            expect(entry.text.toLowerCase()).not.toContain(secret);
          }
        }
      });

      it('given a distinct id with regex characters > then it is matched literally', async () => {
        port.claimNext.mockResolvedValue(
          sentRow({ distinct_id: 'a.b+c(d)[e]*' }),
        );
        fetchMock.mockResolvedValueOnce(statusRows(['uuid-a', 'pending']));
        port.markPending.mockRejectedValueOnce(
          new Error('bad A.B+C(D)[E]* and aXb'),
        );
        await service.processDue(NOW);
        expect(port.markRetry.mock.calls[0][2].message).toBe(
          'bad [redacted] and aXb',
        );
      });
    });

    describe('the 24 hour rule and the repeat request', () => {
      const DAY = 24 * HOUR;
      const marker = (d: Date) => `requested:${d.toISOString()}`;
      const nobody = (overrides: Record<string, unknown> = {}) =>
        leasedRow({
          vendor_job_id: marker(NOW),
          vendor_person_uuids: [],
          vendor_receipt: {
            persons_found: 0,
            persons_queued_for_deletion: 0,
            events_queued_for_deletion: false,
          },
          vendor_requests_sent: 1,
          vendor_answers_read: 1,
          ...overrides,
        });
      const later = (ms: number) => new Date(NOW.getTime() + ms);

      it('given the request was answered 61 seconds ago and nobody is known > then pending until the marker time plus 24 hours, with no provider call', async () => {
        port.claimNext.mockResolvedValue(nobody());
        await service.processDue(later(61_000));
        expect(fetchMock).not.toHaveBeenCalled();
        expect(port.markPending).toHaveBeenCalledWith(
          'row-1',
          token(),
          later(DAY),
        );
        expect(port.markDone).not.toHaveBeenCalled();
        expect(port.recordAttempt).not.toHaveBeenCalled();
      });

      it('given 24 hours less a millisecond > then still waiting; at 24 hours it closes no_person_found', async () => {
        port.claimNext.mockResolvedValue(nobody());
        await service.processDue(later(DAY - 1));
        expect(port.markDone).not.toHaveBeenCalled();
        fetchMock.mockResolvedValueOnce(persons());
        await service.processDue(later(DAY));
        expect(port.markDone).toHaveBeenCalledWith(
          'row-1',
          expect.any(String),
          {
            at: later(DAY),
            verification: 'no_person_found',
          },
        );
      });

      it('given the same with a receipt of 1 person > then waits 24 hours and closes person_absent_events_unverified', async () => {
        const row = nobody({
          vendor_receipt: {
            persons_found: 1,
            persons_queued_for_deletion: 1,
            events_queued_for_deletion: true,
          },
        });
        port.claimNext.mockResolvedValue(row);
        await service.processDue(later(61_000));
        expect(fetchMock).not.toHaveBeenCalled();
        expect(port.markPending).toHaveBeenCalledWith(
          'row-1',
          token(),
          later(DAY),
        );
        fetchMock.mockResolvedValueOnce(persons());
        await service.processDue(later(DAY));
        expect(port.markDone).toHaveBeenCalledWith(
          'row-1',
          expect.any(String),
          {
            at: later(DAY),
            verification: 'person_absent_events_unverified',
          },
        );
      });

      it('given a legacy row with an old marker > then it closes at once', async () => {
        port.claimNext.mockResolvedValue(
          leasedRow({ vendor_job_id: 'requested:2026-07-01T00:00:00.000Z' }),
        );
        fetchMock.mockResolvedValueOnce(persons());
        await service.processDue(NOW);
        expect(port.markDone).toHaveBeenCalledWith('row-1', token(), {
          at: NOW,
          verification: 'person_absent_events_unverified',
        });
      });

      it('given a marker that does not parse > then requested_at is the time', async () => {
        const requestedAt = later(-2 * HOUR);
        port.claimNext.mockResolvedValue(
          nobody({
            vendor_job_id: 'requested:nonsense',
            requested_at: requestedAt,
          }),
        );
        await service.processDue(NOW);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(port.markPending).toHaveBeenCalledWith(
          'row-1',
          token(),
          new Date(requestedAt.getTime() + DAY),
        );
      });

      it('given the answer said 1 person and the second lookup learned none > then the wait is 24 hours', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock
          .mockResolvedValueOnce(persons())
          .mockResolvedValueOnce(accepted({ persons_found: 1 }))
          .mockResolvedValueOnce(persons());
        await service.processDue(NOW);
        expect(port.markPending).toHaveBeenCalledWith(
          'row-1',
          token(),
          new Date(NOW.getTime() + DAY),
        );
      });

      describe('a stored uuid', () => {
        const stored = (overrides: Record<string, unknown> = {}) =>
          leasedRow({
            vendor_job_id: marker(NOW),
            vendor_person_uuids: ['uuid-a'],
            vendor_person_requested_at: NOW,
            vendor_requests_sent: 1,
            vendor_answers_read: 1,
            vendor_receipt: {
              persons_found: 0,
              persons_queued_for_deletion: 0,
              events_queued_for_deletion: false,
            },
            ...overrides,
          });
        const statusCalls = () =>
          fetchMock.mock.calls.filter((c) =>
            String(c[0]).includes('deletion_status'),
          );

        it('given no counted status row within 24 hours > then it only polls', async () => {
          port.claimNext.mockResolvedValue(stored());
          fetchMock.mockResolvedValueOnce(reply({ results: [] }));
          await service.processDue(later(DAY - 1));
          expect(fetchMock).toHaveBeenCalledTimes(1);
          expect(port.recordAttempt).not.toHaveBeenCalled();
          expect(port.markPending).toHaveBeenCalledWith(
            'row-1',
            token(),
            new Date(later(DAY - 1).getTime() + 6 * HOUR),
          );
        });

        it('given no counted status row after 24 hours > then it looks up, writes the attempt, sends the delete again and ends provider_completed once a counted completed row appears', async () => {
          port.claimNext.mockResolvedValue(stored());
          fetchMock
            .mockResolvedValueOnce(reply({ results: [] }))
            .mockResolvedValueOnce(persons('uuid-a'))
            .mockResolvedValueOnce(accepted({ persons_found: 1 }));
          await service.processDue(later(DAY));
          expect(
            fetchMock.mock.calls.map(
              (c) => String(c[0]).split('/api/projects/214303/')[1],
            ),
          ).toEqual([
            'persons/deletion_status/?person_uuid=uuid-a',
            'persons/?distinct_id=user-6',
            'persons/bulk_delete/',
          ]);
          expect(port.recordAttempt).toHaveBeenCalledWith('row-1', token(), {
            personUuids: ['uuid-a'],
            personRequestedAt: later(DAY),
          });
          expect(port.markPending).toHaveBeenCalledWith(
            'row-1',
            token(),
            new Date(later(DAY).getTime() + HOUR),
          );
          expect(port.markDone).not.toHaveBeenCalled();

          // Later a counted completed row appears.
          port.markPending.mockClear();
          port.claimNext.mockResolvedValue(
            stored({ vendor_job_id: marker(later(DAY)) }),
          );
          fetchMock.mockReset();
          fetchMock.mockResolvedValueOnce(
            statusRows([
              'uuid-a',
              'completed',
              later(DAY + 5 * HOUR).toISOString(),
            ]),
          );
          await service.processDue(later(DAY + 6 * HOUR));
          expect(port.markDone).toHaveBeenCalledWith(
            'row-1',
            expect.any(String),
            {
              at: later(DAY + 6 * HOUR),
              verification: 'provider_completed',
            },
          );
        });

        it.each([1, 3, 14, 15, 60])(
          'given a counted pending row after %i days > then no repeat request, ever',
          async (days) => {
            port.claimNext.mockResolvedValue(stored());
            fetchMock.mockResolvedValueOnce(
              statusRows(['uuid-a', 'pending', later(HOUR).toISOString()]),
            );
            await service.processDue(later(days * DAY));
            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(statusCalls()).toHaveLength(1);
            expect(port.recordAttempt).not.toHaveBeenCalled();
            expect(port.markPending).toHaveBeenCalledWith(
              'row-1',
              token(),
              new Date(later(days * DAY).getTime() + 6 * HOUR),
            );
          },
        );

        it('given the lease is lost at the repeat attempt > then no delete is sent', async () => {
          port.claimNext.mockResolvedValue(stored());
          fetchMock
            .mockResolvedValueOnce(reply({ results: [] }))
            .mockResolvedValueOnce(persons('uuid-a'));
          port.recordAttempt.mockResolvedValue('lost');
          await service.processDue(later(DAY));
          expect(
            fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST'),
          ).toHaveLength(0);
          expect(port.recordRequest).not.toHaveBeenCalled();
          expect(port.markPending).not.toHaveBeenCalled();
        });

        it('given one stored uuid completed and one unseen > then unseen: the repeat happens after 24 hours and not before', async () => {
          const two = stored({ vendor_person_uuids: ['uuid-a', 'uuid-b'] });
          port.claimNext.mockResolvedValue(two);
          fetchMock
            .mockResolvedValueOnce(
              statusRows(['uuid-a', 'completed', later(HOUR).toISOString()]),
            )
            .mockResolvedValueOnce(reply({ results: [] }));
          await service.processDue(later(DAY - 1));
          expect(port.recordAttempt).not.toHaveBeenCalled();
          expect(port.markDone).not.toHaveBeenCalled();

          fetchMock.mockReset();
          fetchMock
            .mockResolvedValueOnce(
              statusRows(['uuid-a', 'completed', later(HOUR).toISOString()]),
            )
            .mockResolvedValueOnce(reply({ results: [] }))
            .mockResolvedValueOnce(persons('uuid-a', 'uuid-b'))
            .mockResolvedValueOnce(accepted({ persons_found: 2 }));
          await service.processDue(later(DAY));
          expect(port.recordAttempt).toHaveBeenCalledTimes(1);
          expect(port.markDone).not.toHaveBeenCalled();
        });

        it.each([1, 14, 60])(
          'given one uuid with a counted pending row and one with none, after %i days > then it waits: no request while any status row is pending',
          async (days) => {
            port.claimNext.mockResolvedValue(
              stored({ vendor_person_uuids: ['uuid-a', 'uuid-b'] }),
            );
            fetchMock
              .mockResolvedValueOnce(
                statusRows(['uuid-a', 'pending', later(HOUR).toISOString()]),
              )
              .mockResolvedValueOnce(reply({ results: [] }));
            await service.processDue(later(days * DAY));
            // Both status rows are read, and nothing else is called.
            expect(statusCalls()).toHaveLength(2);
            expect(fetchMock).toHaveBeenCalledTimes(2);
            expect(port.recordAttempt).not.toHaveBeenCalled();
            expect(port.markDone).not.toHaveBeenCalled();
            expect(port.markPending).toHaveBeenCalledWith(
              'row-1',
              token(),
              new Date(later(days * DAY).getTime() + 6 * HOUR),
            );
          },
        );

        it('given the uuid with no status row is read first and a later one is pending > then it still waits', async () => {
          port.claimNext.mockResolvedValue(
            stored({ vendor_person_uuids: ['uuid-b', 'uuid-a'] }),
          );
          fetchMock
            .mockResolvedValueOnce(reply({ results: [] }))
            .mockResolvedValueOnce(
              statusRows(['uuid-a', 'pending', later(HOUR).toISOString()]),
            );
          await service.processDue(later(3 * DAY));
          expect(statusCalls()).toHaveLength(2);
          expect(fetchMock).toHaveBeenCalledTimes(2);
          expect(port.recordAttempt).not.toHaveBeenCalled();
          expect(port.markPending).toHaveBeenCalledWith(
            'row-1',
            token(),
            new Date(later(3 * DAY).getTime() + 6 * HOUR),
          );
        });

        it.each([
          ['made long before the request', '2026-01-01T00:00:00Z'],
          ['made 61 seconds before the request', '2026-11-16T11:58:59.000Z'],
          ['dated in the future', '2099-01-01T00:00:00Z'],
          ['with no offset on its time', '2026-11-16T13:00:00'],
          ['with a time that is not a date', 'soon'],
        ])(
          'given a pending row %s, a week on > then no repeat request: a pending row of any age blocks it',
          async (_name, createdAt) => {
            port.claimNext.mockResolvedValue(stored());
            fetchMock.mockResolvedValueOnce(
              statusRows(['uuid-a', 'pending', createdAt]),
            );
            await service.processDue(later(7 * DAY));
            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(port.recordAttempt).not.toHaveBeenCalled();
            expect(port.markDone).not.toHaveBeenCalled();
            expect(port.markPending).toHaveBeenCalledWith(
              'row-1',
              token(),
              new Date(later(7 * DAY).getTime() + 6 * HOUR),
            );
          },
        );

        it('given two uuids, each with a pending row from before the request > then no repeat request', async () => {
          port.claimNext.mockResolvedValue(
            stored({ vendor_person_uuids: ['uuid-a', 'uuid-b'] }),
          );
          fetchMock
            .mockResolvedValueOnce(
              statusRows(['uuid-a', 'pending', '2026-01-01T00:00:00Z']),
            )
            .mockResolvedValueOnce(
              statusRows(['uuid-b', 'pending', '2026-01-01T00:00:00Z']),
            );
          await service.processDue(later(2 * DAY));
          expect(fetchMock).toHaveBeenCalledTimes(2);
          expect(port.recordAttempt).not.toHaveBeenCalled();
        });

        it('given a completed row from before the request and nothing pending > then the repeat still goes out after a day (an old completed row is not ours)', async () => {
          port.claimNext.mockResolvedValue(stored());
          fetchMock
            .mockResolvedValueOnce(
              statusRows(['uuid-a', 'completed', '2026-01-01T00:00:00Z']),
            )
            .mockResolvedValueOnce(persons('uuid-a'))
            .mockResolvedValueOnce(accepted({ persons_found: 1 }));
          await service.processDue(later(DAY));
          expect(port.recordAttempt).toHaveBeenCalledTimes(1);
          expect(port.markDone).not.toHaveBeenCalled();
        });

        it('given a pending row that belongs to another person > then it does not block: the repeat goes out', async () => {
          port.claimNext.mockResolvedValue(stored());
          fetchMock
            .mockResolvedValueOnce(
              statusRows(['uuid-z', 'pending', later(HOUR).toISOString()]),
            )
            .mockResolvedValueOnce(persons('uuid-a'))
            .mockResolvedValueOnce(accepted({ persons_found: 1 }));
          await service.processDue(later(DAY));
          expect(port.recordAttempt).toHaveBeenCalledTimes(1);
        });

        it('given four answered requests and still no counted row > then a fifth request goes out', async () => {
          port.claimNext.mockResolvedValue(
            stored({ vendor_requests_sent: 4, vendor_answers_read: 4 }),
          );
          fetchMock
            .mockResolvedValueOnce(reply({ results: [] }))
            .mockResolvedValueOnce(persons('uuid-a'))
            .mockResolvedValueOnce(accepted({ persons_found: 1 }));
          await service.processDue(later(DAY));
          expect(port.recordAttempt).toHaveBeenCalledTimes(1);
          expect(
            fetchMock.mock.calls.filter((c) => c[1]?.method === 'POST'),
          ).toHaveLength(1);
        });

        it.each([5, 6, 40])(
          'given %i answered requests and still no counted row > then no further request: it only polls, and the row stays open',
          async (answered) => {
            port.claimNext.mockResolvedValue(
              stored({
                vendor_requests_sent: answered,
                vendor_answers_read: answered,
              }),
            );
            fetchMock.mockResolvedValueOnce(reply({ results: [] }));
            await service.processDue(later(30 * DAY));
            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(statusCalls()).toHaveLength(1);
            expect(port.recordAttempt).not.toHaveBeenCalled();
            expect(port.markDone).not.toHaveBeenCalled();
            expect(port.markPending).toHaveBeenCalledWith(
              'row-1',
              token(),
              new Date(later(30 * DAY).getTime() + 6 * HOUR),
            );
          },
        );

        it('given a row the old code sent, with no counters > then the repeat is allowed', async () => {
          port.claimNext.mockResolvedValue(
            stored({
              vendor_requests_sent: undefined,
              vendor_answers_read: undefined,
            }),
          );
          fetchMock
            .mockResolvedValueOnce(reply({ results: [] }))
            .mockResolvedValueOnce(persons('uuid-a'))
            .mockResolvedValueOnce(accepted({ persons_found: 1 }));
          await service.processDue(later(DAY));
          expect(port.recordAttempt).toHaveBeenCalledTimes(1);
        });

        it('given a stored uuid and no time to compare with > then it only waits, never asks again', async () => {
          port.claimNext.mockResolvedValue(
            stored({
              vendor_person_requested_at: undefined,
              vendor_job_id: 'requested:garbage',
              requested_at: new Date(0),
            }),
          );
          await service.processDue(later(60 * DAY));
          expect(fetchMock).not.toHaveBeenCalled();
          expect(port.recordAttempt).not.toHaveBeenCalled();
          expect(port.markPending).toHaveBeenCalledTimes(1);
        });
      });

      it('given the answer is applied, markPending throws once, and the row is reclaimed 61 seconds later > then it is not closed and no provider call is made', async () => {
        // The stateful sequence: see the sequences block for the store.
        const row: Record<string, any> = {
          _id: 'row-1',
          distinct_id: 'user-6',
          status: 'pending',
          attempts: 0,
          available_at: new Date(0),
          requested_at: new Date('2026-11-16T00:00:00.000Z'),
        };
        const applied = jest.fn(async () => 'applied');
        const fake = {
          claimNext: jest.fn(async ({ now }: { now: Date }) =>
            row.status === 'pending' && row.available_at <= now
              ? ((row.status = 'leased'), { ...row })
              : null,
          ),
          recordAttempt: jest.fn(async (_i: unknown, _t: string, a: any) => {
            row.vendor_requests_sent = (row.vendor_requests_sent ?? 0) + 1;
            void a;
            return 'applied';
          }),
          recordPersons: applied,
          recordRequest: jest.fn(async (_i: unknown, _t: string, a: any) => {
            row.vendor_job_id = a.vendorJobId;
            row.vendor_receipt = a.receipt;
            row.vendor_answers_read = (row.vendor_answers_read ?? 0) + 1;
            return 'applied';
          }),
          markPending: jest
            .fn()
            .mockRejectedValueOnce(new Error('store down'))
            .mockImplementation(async (_i: unknown, _t: string, when: Date) => {
              row.status = 'pending';
              row.available_at = when;
              return 'applied';
            }),
          markRetry: jest.fn(async (_i: unknown, _t: string, r: any) => {
            row.status = 'pending';
            row.available_at = r.availableAt;
            return 'applied';
          }),
          markDone: jest.fn(async (_i: unknown, _t: string, d: any) => {
            row.status = 'suppressed';
            row.verification = d.verification;
            return 'applied';
          }),
        };
        service = new PosthogPersonDeletionService(fake as never);
        fetchMock
          .mockResolvedValueOnce(persons())
          .mockResolvedValueOnce(accepted({ persons_found: 0 }));
        await service.processDue(NOW);
        // markPending threw: the row came back via markRetry (30 s).
        expect(row.vendor_job_id).toBe(marker(NOW));

        fetchMock.mockClear();
        await service.processDue(later(61_000));
        expect(fetchMock).not.toHaveBeenCalled();
        expect(row.status).toBe('pending');
        expect(row.verification).toBeUndefined();
        expect(row.available_at).toEqual(later(DAY));

        fetchMock.mockResolvedValueOnce(persons());
        await service.processDue(later(DAY));
        expect(row).toMatchObject({
          status: 'suppressed',
          verification: 'no_person_found',
        });
      });
    });

    describe('advanceOne (one claim with a given key)', () => {
      const GIVEN = { apiKey: 'phx_given_key', projectId: 'given-project' };
      const GIVEN_BASE = 'https://us.posthog.com/api/projects/given-project';
      const UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
      /** Nothing a caller counts on may hold an id, a person uuid or the key. */
      const expectNoIdentifier = (result: unknown) => {
        const text = JSON.stringify(result);
        for (const forbidden of [
          'user-6',
          'phx_given_key',
          'phx_test_secret',
          'given-project',
          '214303',
          'row-1',
          UUID,
        ]) {
          expect(text).not.toContain(forbidden);
        }
        expect(text).not.toMatch(
          /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
        );
      };

      it('given the cron gate is off and no key is in the environment > then it still makes one claim with the given key', async () => {
        (isLegacyCronEnabled as jest.Mock).mockReturnValue(false);
        delete process.env.POSTHOG_PERSONAL_API_KEY;
        delete process.env.POSTHOG_PROJECT_ID;
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock
          .mockResolvedValueOnce(persons(UUID))
          .mockResolvedValueOnce(accepted());

        const result = await service.advanceOne(NOW, GIVEN);

        expect(result).toEqual({ claimed: true, outcome: 'asked' });
        expect(isLegacyCronEnabled).not.toHaveBeenCalled();
        expect(port.claimNext).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe(
          `${GIVEN_BASE}/persons/?distinct_id=user-6`,
        );
      });

      it('given a different key and project in the environment > then every request carries the given ones', async () => {
        process.env.POSTHOG_PERSONAL_API_KEY = 'phx_env_other_key';
        process.env.POSTHOG_PROJECT_ID = '999999';
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock
          .mockResolvedValueOnce(persons(UUID))
          .mockResolvedValueOnce(accepted());

        await service.advanceOne(NOW, GIVEN);

        expect(fetchMock).toHaveBeenCalledTimes(2);
        for (const [url, init] of fetchMock.mock.calls) {
          expect(init.headers.Authorization).toBe('Bearer phx_given_key');
          expect(String(url)).toContain('/projects/given-project/');
          expect(String(url)).not.toContain('999999');
        }
      });

      it('given an empty key or an empty project id > then it is refused before any claim, with no key in the error', async () => {
        const refused = async (auth: { apiKey: string; projectId: string }) => {
          const error = await service.advanceOne(NOW, auth).then(
            () => null,
            (e: Error) => e,
          );
          expect(error).toBeInstanceOf(Error);
          return (error as Error).message;
        };
        await refused({ apiKey: '', projectId: 'p' });
        const noProject = await refused({
          apiKey: 'phx_given_key',
          projectId: '',
        });
        expect(noProject).not.toContain('phx_given_key');
        expect(port.claimNext).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it.each([
        ['a key of spaces', { apiKey: '   ', projectId: 'p' }],
        ['a key that is only a line break', { apiKey: '\n', projectId: 'p' }],
        [
          'a project id of spaces',
          { apiKey: 'phx_given_key', projectId: ' \t' },
        ],
      ])(
        'given %s > then it is refused before any claim, with no key in the error',
        async (_name, auth) => {
          const error = await service.advanceOne(NOW, auth).then(
            () => null,
            (e: Error) => e,
          );
          expect(error).toBeInstanceOf(Error);
          expect((error as Error).message).not.toContain('phx_given_key');
          expect(port.claimNext).not.toHaveBeenCalled();
          expect(fetchMock).not.toHaveBeenCalled();
        },
      );

      it('given no row is due > then answers claimed false', async () => {
        port.claimNext.mockResolvedValue(null);
        await expect(service.advanceOne(NOW, GIVEN)).resolves.toEqual({
          claimed: false,
        });
      });

      describe('one test per outcome', () => {
        it('asked: a request was sent and answered', async () => {
          port.claimNext.mockResolvedValue(leasedRow());
          fetchMock
            .mockResolvedValueOnce(persons(UUID))
            .mockResolvedValueOnce(accepted());
          const result = await service.advanceOne(NOW, GIVEN);
          expect(result).toEqual({ claimed: true, outcome: 'asked' });
          expectNoIdentifier(result);
        });

        it('asked: the repeat request after a day with a stored uuid and no status row', async () => {
          port.claimNext.mockResolvedValue(
            sentRow({
              vendor_job_id: 'requested:2026-11-15T10:00:00.000Z',
              vendor_answers_read: 1,
            }),
          );
          fetchMock
            .mockResolvedValueOnce(statusRows())
            .mockResolvedValueOnce(persons('uuid-a'))
            .mockResolvedValueOnce(accepted());
          const result = await service.advanceOne(NOW, GIVEN);
          expect(result).toEqual({ claimed: true, outcome: 'asked' });
        });

        it('waiting: a status row is pending', async () => {
          port.claimNext.mockResolvedValue(sentRow());
          fetchMock.mockResolvedValueOnce(statusRows(['uuid-a', 'pending']));
          const result = await service.advanceOne(NOW, GIVEN);
          expect(result).toEqual({ claimed: true, outcome: 'waiting' });
          expectNoIdentifier(result);
          expect(port.markPending).toHaveBeenCalledTimes(1);
        });

        it('waiting: the row only waits for its 24 hours, with no call to the provider', async () => {
          port.claimNext.mockResolvedValue(
            leasedRow({ vendor_job_id: 'requested:2026-11-16T11:00:00.000Z' }),
          );
          const result = await service.advanceOne(NOW, GIVEN);
          expect(result).toEqual({ claimed: true, outcome: 'waiting' });
          expect(fetchMock).not.toHaveBeenCalled();
        });

        it('proven: the provider completed', async () => {
          port.claimNext.mockResolvedValue(sentRow());
          fetchMock.mockResolvedValueOnce(statusRows(['uuid-a', 'completed']));
          const result = await service.advanceOne(NOW, GIVEN);
          expect(result).toEqual({ claimed: true, outcome: 'proven' });
          expect(port.markDone).toHaveBeenCalledWith(
            'row-1',
            expect.any(String),
            {
              at: NOW,
              verification: 'provider_completed',
            },
          );
          expectNoIdentifier(result);
        });

        it('closed_no_person_found: two looks found nobody and every request was answered', async () => {
          port.claimNext.mockResolvedValue(
            leasedRow({
              vendor_job_id: 'requested:2026-11-15T12:00:00.000Z',
              vendor_receipt: {
                persons_found: 0,
                persons_queued_for_deletion: 0,
                events_queued_for_deletion: false,
              },
              vendor_requests_sent: 1,
              vendor_answers_read: 1,
            }),
          );
          fetchMock.mockResolvedValueOnce(persons());
          const result = await service.advanceOne(NOW, GIVEN);
          expect(result).toEqual({
            claimed: true,
            outcome: 'closed_no_person_found',
          });
          expectNoIdentifier(result);
        });

        it('closed_person_absent_events_unverified: an old row and the person is gone', async () => {
          port.claimNext.mockResolvedValue(
            leasedRow({ vendor_job_id: 'requested:2026-07-01T00:00:00.000Z' }),
          );
          fetchMock.mockResolvedValueOnce(persons());
          const result = await service.advanceOne(NOW, GIVEN);
          expect(result).toEqual({
            claimed: true,
            outcome: 'closed_person_absent_events_unverified',
          });
          expectNoIdentifier(result);
        });

        it('lost: the lease was lost when the attempt was written, so no request is sent', async () => {
          port.claimNext.mockResolvedValue(leasedRow());
          port.recordAttempt.mockResolvedValueOnce('lost');
          fetchMock.mockResolvedValueOnce(persons(UUID));
          const result = await service.advanceOne(NOW, GIVEN);
          expect(result).toEqual({ claimed: true, outcome: 'lost' });
          expect(fetchMock).toHaveBeenCalledTimes(1);
          expectNoIdentifier(result);
        });

        it('lost: the lease was lost when the closing write was made', async () => {
          port.claimNext.mockResolvedValue(sentRow());
          fetchMock.mockResolvedValueOnce(statusRows(['uuid-a', 'completed']));
          port.markDone.mockResolvedValueOnce('lost');
          await expect(service.advanceOne(NOW, GIVEN)).resolves.toEqual({
            claimed: true,
            outcome: 'lost',
          });
        });

        it('lost: the lease was lost when the answer was recorded', async () => {
          port.claimNext.mockResolvedValue(leasedRow());
          fetchMock
            .mockResolvedValueOnce(persons(UUID))
            .mockResolvedValueOnce(accepted());
          port.recordRequest.mockResolvedValueOnce('lost');
          await expect(service.advanceOne(NOW, GIVEN)).resolves.toEqual({
            claimed: true,
            outcome: 'lost',
          });
          expect(port.markPending).not.toHaveBeenCalled();
        });
      });

      describe('error: the class comes from the error raised, never its text', () => {
        const failing =
          (arrange: () => void, errorClass: string) => async () => {
            port.claimNext.mockResolvedValue(leasedRow({ error_count: 2 }));
            arrange();
            const result = await service.advanceOne(NOW, GIVEN);
            expect(result).toEqual({
              claimed: true,
              outcome: 'error',
              errorClass,
            });
            expect(Object.keys(result).sort()).toEqual([
              'claimed',
              'errorClass',
              'outcome',
            ]);
            expectNoIdentifier(result);
            // The claim was set to retry, as the scheduled path does.
            expect(port.markRetry).toHaveBeenCalledTimes(1);
            expect(port.markRetry.mock.calls[0][2].message).not.toContain(
              'phx_given_key',
            );
          };
        const timeoutError = () => {
          const e = new Error('The operation was aborted due to timeout');
          e.name = 'TimeoutError';
          return e;
        };

        it(
          'HTTP 400',
          failing(
            () => fetchMock.mockResolvedValueOnce(reply({}, 400)),
            'http_4xx',
          ),
        );
        it(
          'HTTP 404',
          failing(
            () => fetchMock.mockResolvedValueOnce(reply({}, 404)),
            'http_4xx',
          ),
        );
        it(
          'HTTP 429',
          failing(
            () => fetchMock.mockResolvedValueOnce(reply({}, 429)),
            'http_429',
          ),
        );
        it(
          'HTTP 500',
          failing(
            () => fetchMock.mockResolvedValueOnce(reply({}, 500)),
            'http_5xx',
          ),
        );
        it(
          'HTTP 503 on the delete call',
          failing(
            () =>
              fetchMock
                .mockResolvedValueOnce(persons(UUID))
                .mockResolvedValueOnce(reply({}, 503)),
            'http_5xx',
          ),
        );
        it(
          'a timeout (the name fetch gives it)',
          failing(
            () => fetchMock.mockRejectedValueOnce(timeoutError()),
            'timeout',
          ),
        );
        it(
          'a timeout (a plain error that says so)',
          failing(
            () =>
              fetchMock.mockRejectedValueOnce(
                new Error('The operation timed out'),
              ),
            'timeout',
          ),
        );
        it(
          'a body that is not JSON',
          failing(
            () => fetchMock.mockResolvedValueOnce(notJson(200)),
            'unexpected_answer',
          ),
        );
        it(
          'an answer of the wrong shape from the delete call',
          failing(
            () =>
              fetchMock
                .mockResolvedValueOnce(persons(UUID))
                .mockResolvedValueOnce(accepted({ persons_found: 'many' })),
            'unexpected_answer',
          ),
        );
        it(
          'deletion_errors with entries',
          failing(
            () =>
              fetchMock
                .mockResolvedValueOnce(persons(UUID))
                .mockResolvedValueOnce(
                  accepted({ deletion_errors: [{ person: UUID }] }),
                ),
            'deletion_errors',
          ),
        );
        it(
          'a store failure in a write, whatever its text says',
          failing(() => {
            fetchMock
              .mockResolvedValueOnce(persons(UUID))
              .mockResolvedValueOnce(accepted());
            port.markPending.mockRejectedValueOnce(
              new Error(`HTTP 500 timeout phx_given_key user-6 ${UUID}`),
            );
          }, 'store'),
        );
        it(
          'a store failure in the attempt write',
          failing(() => {
            fetchMock.mockResolvedValueOnce(persons(UUID));
            port.recordAttempt.mockRejectedValueOnce(new Error('mongo down'));
          }, 'store'),
        );
        it(
          'anything else',
          failing(
            () =>
              fetchMock.mockRejectedValueOnce(
                new TypeError('fetch failed: phx_given_key'),
              ),
            'other',
          ),
        );
      });

      it('given the claim itself throws > then the error leaves, as for the scheduled path, with nothing to retry', async () => {
        port.claimNext.mockRejectedValue(new Error('mongo down'));
        await expect(service.advanceOne(NOW, GIVEN)).rejects.toThrow(
          'mongo down',
        );
        expect(port.markRetry).not.toHaveBeenCalled();
      });
    });

    describe('processDue still answers a boolean and keeps its gate and its environment read', () => {
      it('given the gate is off > then no claim, and advanceOne is not called', async () => {
        (isLegacyCronEnabled as jest.Mock).mockReturnValue(false);
        const spy = jest.spyOn(service, 'advanceOne');
        await expect(service.processDue(NOW)).resolves.toBe(false);
        expect(spy).not.toHaveBeenCalled();
        expect(port.claimNext).not.toHaveBeenCalled();
      });

      it('given no key > then false, one warning, and advanceOne is not called', async () => {
        delete process.env.POSTHOG_PERSONAL_API_KEY;
        port.countQueued.mockResolvedValue(2);
        const spy = jest.spyOn(service, 'advanceOne');
        await expect(service.processDue(NOW)).resolves.toBe(false);
        await expect(service.processDue(NOW)).resolves.toBe(false);
        expect(spy).not.toHaveBeenCalled();
        expect(logs.filter((l) => l.level === 'warn')).toHaveLength(1);
      });

      it('given a due row > then true, through advanceOne with the key and project of the environment', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock
          .mockResolvedValueOnce(persons('uuid-a'))
          .mockResolvedValueOnce(accepted());
        const spy = jest.spyOn(service, 'advanceOne');
        await expect(service.processDue(NOW)).resolves.toBe(true);
        expect(spy).toHaveBeenCalledWith(NOW, {
          apiKey: 'phx_test_secret',
          projectId: '214303',
        });
      });

      it('given an error > then true, and the claim is set to retry', async () => {
        port.claimNext.mockResolvedValue(leasedRow());
        fetchMock.mockResolvedValueOnce(reply({}, 500));
        await expect(service.processDue(NOW)).resolves.toBe(true);
        expect(port.markRetry).toHaveBeenCalledTimes(1);
      });
    });

    describe('what a store error may not carry', () => {
      it('given an error with a person uuid, the key and the distinct id > then none is stored or logged', async () => {
        port.claimNext.mockResolvedValue(sentRow());
        fetchMock.mockResolvedValueOnce(statusRows(['uuid-a', 'pending']));
        port.markPending.mockRejectedValueOnce(
          new Error(
            'E11000 dup key { person: 3F2504E0-4F89-41D3-9A0C-0305E82C3301, k: phx_test_secret, id: user-6, other: 3f2504e0-4f89-41d3-9a0c-0305e82c3302 }',
          ),
        );
        await service.processDue(NOW);
        const { message } = port.markRetry.mock.calls[0][2];
        for (const secret of [
          'phx_test_secret',
          'user-6',
          '3F2504E0',
          '3f2504e0',
        ]) {
          expect(message).not.toContain(secret);
          for (const entry of logs) expect(entry.text).not.toContain(secret);
        }
        expect(message).toContain('[redacted]');
      });
    });

    describe('what is never logged', () => {
      it('given every branch > then no log line holds the key or the distinct id', async () => {
        const runs: Array<() => void> = [
          () =>
            fetchMock
              .mockResolvedValueOnce(persons('uuid-a'))
              .mockResolvedValueOnce(accepted()),
          () => fetchMock.mockResolvedValueOnce(reply({}, 500)),
          () =>
            fetchMock
              .mockResolvedValueOnce(persons('uuid-a'))
              .mockResolvedValueOnce(accepted({ deletion_errors: [{}] })),
        ];
        for (const arrange of runs) {
          fetchMock.mockReset();
          port.claimNext.mockResolvedValue(leasedRow({ error_count: 7 }));
          arrange();
          await service.processDue(NOW);
        }
        for (const entry of logs) {
          expect(entry.text).not.toContain('phx_test_secret');
          expect(entry.text).not.toContain('user-6');
        }
      });
    });
  });
});
