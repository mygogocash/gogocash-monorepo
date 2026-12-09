import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import type {
  PartnerFeedBaselineRow,
  PartnerListAcceptance,
  PartnerListsPort,
} from './partner-lists.port';
import { PartnerListsService } from './partner-lists.service';

/**
 * #6402 Part 31: `PartnerListsService` on `PartnerListsPort`, in CI. The
 * service runs on a stub port that logs every call, and on the real MongoDB
 * transaction port over a session stand-in, so the run's token is a real one
 * and the activity row receives the run's own session. What the service
 * decides stays its own: the HQ check, the source, the confirm, which refusal
 * is pending, the outcome of each accept, and the activity row; the port is
 * asked only for rows and the one guarded write.
 */
const GOOD_AT = new Date('2026-11-10T00:00:00.000Z');
const REFUSED_AT = new Date('2026-11-12T00:00:00.000Z');
const NOW = new Date('2026-11-15T05:00:00.000Z');
const ACTOR = {
  id: 'synthetic-admin-1',
  label: 'synthetic-admin-1@example.invalid',
  role: 'superadmin',
};
const COUNTRY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', country: 'TH' } as never,
  countrySet: ['TH'],
};
const CONFIRM = {
  reason: 'Checked with the partner: the smaller list is real',
  confirm: true as const,
  refused_at: REFUSED_AT.toISOString(),
  refused_count: 300,
};

const pending = (
  extra: Record<string, unknown> = {},
): PartnerFeedBaselineRow => ({
  _id: 'optimise',
  last_good_count: 500,
  last_good_at: GOOD_AT,
  last_refused_count: 300,
  last_refused_at: REFUSED_AT,
  last_refused_why: 'short_list',
  ...extra,
});

function build(
  opts: {
    row?: PartnerFeedBaselineRow | null;
    written?: 'accepted' | 'stale';
    attempts?: number;
  } = {},
) {
  const log: string[] = [];
  const tokens: TransactionToken[] = [];
  const port = {
    listBaselines: jest.fn(async (sources: readonly string[]) => {
      log.push(`listBaselines ${sources.join(',')}`);
      return [opts.row ?? pending()];
    }),
    readBaseline: jest.fn(
      async (source: string, tx: TransactionToken | null) => {
        log.push(
          `readBaseline ${source} ${tx === null ? 'outside' : 'in run'}`,
        );
        if (tx) tokens.push(tx);
        return opts.row === undefined ? pending() : opts.row;
      },
    ),
    acceptRefusedList: jest.fn(
      async (
        source: string,
        _acceptance: PartnerListAcceptance,
        tx: TransactionToken,
      ) => {
        log.push(`acceptRefusedList ${source}`);
        tokens.push(tx);
        return opts.written ?? 'accepted';
      },
    ),
  };
  const session = {
    // A retried run calls the work again, as the driver does.
    withTransaction: jest.fn(async (fn: () => Promise<unknown>) => {
      let result: unknown;
      for (let i = 0; i < (opts.attempts ?? 1); i += 1) result = await fn();
      return result;
    }),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
  const connection = { startSession: jest.fn().mockResolvedValue(session) };
  const transactions = new MongoTransactionAdapter(connection as never);
  const activity = {
    appendRequiredInTx: jest.fn(
      async (entry: { action: string }, tx: TransactionToken) => {
        log.push(
          `appendRequired ${entry.action} ${(mongoSessionOf(tx) as unknown) === session ? 'in run' : 'outside'}`,
        );
      },
    ),
  };
  const service = new PartnerListsService(
    port as unknown as PartnerListsPort,
    activity as never,
    transactions,
  );
  return { service, port, activity, connection, session, log, tokens };
}

describe('PartnerListsService on PartnerListsPort (#6402 Part 31)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    jest.setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('status', () => {
    it("asks the port once for the guard's two partners, outside any run", async () => {
      const h = build();
      const { data } = await h.service.status();
      expect(h.log).toEqual(['listBaselines involve,optimise']);
      expect(h.connection.startSession).not.toHaveBeenCalled();
      expect(data.map((row) => row.source)).toEqual(['involve', 'optimise']);
      expect(data[1]).toMatchObject({ last_good_count: 500, can_accept: true });
    });

    it('reads a port answer that is not a list as no rows, as it read a missing answer before', async () => {
      const h = build();
      h.port.listBaselines.mockResolvedValueOnce(null as never);
      const { data } = await h.service.status();
      expect(data.every((row) => row.last_good_count === null)).toBe(true);
    });
  });

  describe('preview', () => {
    it('reads the partner outside any run and writes nothing', async () => {
      const h = build();
      const answer = await h.service.preview('optimise', HQ_ACCESS);
      expect(h.log).toEqual(['readBaseline optimise outside']);
      expect(h.connection.startSession).not.toHaveBeenCalled();
      expect(answer.accept).toEqual({
        refused_count: 300,
        refused_at: REFUSED_AT.toISOString(),
        new_last_good_count: 300,
        new_minimum_count: 240,
      });
    });

    it('refuses a country admin and an unknown partner before any read', async () => {
      const h = build();
      await expect(
        h.service.preview('optimise', COUNTRY_ACCESS),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(
        h.service.preview('accesstrade', HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(h.log).toEqual([]);
    });
  });

  describe('accept', () => {
    it("reads, writes and appends the activity row in one run, each with the run's own token or session", async () => {
      const h = build();
      const answer = await h.service.accept(
        'optimise',
        CONFIRM,
        HQ_ACCESS,
        ACTOR,
      );
      expect(answer).toEqual({
        status: 'accepted',
        source: 'optimise',
        last_good_count: 300,
        previous_last_good_count: 500,
        accepted_at: NOW.toISOString(),
        accepted_by_label: ACTOR.label,
      });
      expect(h.log).toEqual([
        'readBaseline optimise in run',
        'acceptRefusedList optimise',
        'appendRequired catalogue.partner_list_accepted in run',
      ]);
      expect(h.connection.startSession).toHaveBeenCalledTimes(1);
      expect(h.session.withTransaction).toHaveBeenCalledTimes(1);
      expect(h.session.endSession).toHaveBeenCalledTimes(1);
      // The read and the write carry the same token, the run's.
      expect(h.tokens).toHaveLength(2);
      expect(h.tokens[0]).toBe(h.tokens[1]);
    });

    it("hands the port the previewed refusal, the previous count and the admin's id and label whole (the store cuts them)", async () => {
      const h = build();
      const actor = { ...ACTOR, id: 'i'.repeat(200), label: 'l'.repeat(400) };
      await h.service.accept('optimise', CONFIRM, HQ_ACCESS, actor);
      expect(h.port.acceptRefusedList.mock.calls[0][1]).toEqual({
        refusedAt: REFUSED_AT,
        refusedCount: 300,
        previousCount: 500,
        acceptedAt: NOW,
        acceptedById: actor.id,
        acceptedByLabel: actor.label,
        reason: CONFIRM.reason,
      });
    });

    it('hands a previous count of null when the partner had no last good list', async () => {
      const h = build({
        row: pending({ last_good_count: undefined, last_good_at: undefined }),
      });
      await h.service.accept('optimise', CONFIRM, HQ_ACCESS, ACTOR);
      expect(
        h.port.acceptRefusedList.mock.calls[0][1].previousCount,
      ).toBeNull();
    });

    it('answers 409 and appends no row when the guarded write finds the refusal moved', async () => {
      const h = build({ written: 'stale' });
      await expect(
        h.service.accept('optimise', CONFIRM, HQ_ACCESS, ACTOR),
      ).rejects.toThrow(
        "Optimise's list changed since the preview. Preview again before accepting.",
      );
      expect(h.activity.appendRequiredInTx).not.toHaveBeenCalled();
    });

    it('answers already_accepted from the stored accept, with no write and no row', async () => {
      const h = build({
        row: pending({
          accepted_refused_at: REFUSED_AT,
          accepted_count: 300,
          accepted_previous_count: 500,
          last_good_count: 300,
          accepted_at: new Date('2026-11-14T00:00:00.000Z'),
          accepted_by_label: 'earlier@example.invalid',
        }),
      });
      await expect(
        h.service.accept('optimise', CONFIRM, HQ_ACCESS, ACTOR),
      ).resolves.toEqual({
        status: 'already_accepted',
        source: 'optimise',
        last_good_count: 300,
        previous_last_good_count: 500,
        accepted_at: '2026-11-14T00:00:00.000Z',
        accepted_by_label: 'earlier@example.invalid',
      });
      expect(h.port.acceptRefusedList).not.toHaveBeenCalled();
      expect(h.activity.appendRequiredInTx).not.toHaveBeenCalled();
    });

    it('answers no label for a stored accept whose label is not text', async () => {
      const h = build({
        row: pending({
          accepted_refused_at: REFUSED_AT,
          accepted_count: 300,
          last_good_count: 300,
          accepted_by_label: 42,
        }),
      });
      await expect(
        h.service.accept('optimise', CONFIRM, HQ_ACCESS, ACTOR),
      ).resolves.toMatchObject({
        status: 'already_accepted',
        accepted_by_label: null,
        accepted_at: null,
      });
    });

    it('refuses a reason that is not text (400) before any read, as the DTO does', async () => {
      const h = build();
      await expect(
        h.service.accept(
          'optimise',
          { ...CONFIRM, reason: 12345678901 as never },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(h.log).toEqual([]);
    });

    it.each([
      [
        'nothing is pending',
        pending({ last_good_at: REFUSED_AT }),
        CONFIRM,
        'Nothing from Optimise is waiting to be accepted. Preview again.',
      ],
      [
        'the pending refusal has another count',
        pending(),
        { ...CONFIRM, refused_count: 299 },
        "Optimise's list changed since the preview. Preview again before accepting.",
      ],
      [
        'the pending refusal is of another time',
        pending(),
        { ...CONFIRM, refused_at: '2026-11-12T00:00:00.001Z' },
        "Optimise's list changed since the preview. Preview again before accepting.",
      ],
      [
        'the pending list was cut short at its page budget',
        pending({ last_refused_why: 'feed_incomplete' }),
        CONFIRM,
        "Optimise's last list stopped before its last page, so it cannot be accepted. The next complete list is checked as usual.",
      ],
      [
        'the pending list is empty',
        pending({ last_refused_count: 0 }),
        { ...CONFIRM, refused_count: 1 },
        "Optimise's list changed since the preview. Preview again before accepting.",
      ],
    ])(
      'answers 409 with no write and no row when %s',
      async (_name, row, body, message) => {
        const h = build({ row });
        const error = await h.service
          .accept('optimise', body, HQ_ACCESS, ACTOR)
          .catch((thrown: unknown) => thrown);
        expect(error).toBeInstanceOf(ConflictException);
        expect((error as Error).message).toBe(message);
        expect(h.port.acceptRefusedList).not.toHaveBeenCalled();
        expect(h.activity.appendRequiredInTx).not.toHaveBeenCalled();
      },
    );

    it('refuses a refused count of 0 as a bad confirm (400) before any read, so an empty pending list can only read as changed', async () => {
      const h = build({ row: pending({ last_refused_count: 0 }) });
      await expect(
        h.service.accept(
          'optimise',
          { ...CONFIRM, refused_count: 0 },
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(h.log).toEqual([]);
      expect(h.connection.startSession).not.toHaveBeenCalled();
    });

    it("answers with the outcome of the run's last attempt", async () => {
      const h = build({ attempts: 2 });
      // The retried attempt finds the first attempt's write already there.
      h.port.readBaseline
        .mockResolvedValueOnce(pending())
        .mockResolvedValueOnce(
          pending({
            accepted_refused_at: REFUSED_AT,
            accepted_count: 300,
            accepted_previous_count: 500,
            last_good_count: 300,
          }),
        );
      await expect(
        h.service.accept('optimise', CONFIRM, HQ_ACCESS, ACTOR),
      ).resolves.toMatchObject({ status: 'already_accepted' });
    });

    it.each([
      ['the read', 'readBaseline'],
      ['the write', 'acceptRefusedList'],
    ] as const)(
      'rejects with the error of %s, and writes no activity row',
      async (_name, method) => {
        const h = build();
        const down = new Error('the store is down');
        h.port[method].mockRejectedValueOnce(down);
        await expect(
          h.service.accept('optimise', CONFIRM, HQ_ACCESS, ACTOR),
        ).rejects.toBe(down);
        expect(h.activity.appendRequiredInTx).not.toHaveBeenCalled();
        if (method === 'readBaseline') {
          expect(h.port.acceptRefusedList).not.toHaveBeenCalled();
        }
      },
    );

    it('rejects with the error of the activity row, which ends the run', async () => {
      const h = build();
      const refused = new Error('the activity row was refused');
      h.activity.appendRequiredInTx.mockRejectedValueOnce(refused);
      await expect(
        h.service.accept('optimise', CONFIRM, HQ_ACCESS, ACTOR),
      ).rejects.toBe(refused);
    });

    it('refuses a country admin before anything is read or a run is opened', async () => {
      const h = build();
      await expect(
        h.service.accept('optimise', CONFIRM, COUNTRY_ACCESS, ACTOR),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(h.log).toEqual([]);
      expect(h.connection.startSession).not.toHaveBeenCalled();
    });

    it('answers 409 nothing waiting for a partner with no row, with no write', async () => {
      const h = build({ row: null });
      await expect(
        h.service.accept('optimise', CONFIRM, HQ_ACCESS, ACTOR),
      ).rejects.toThrow(
        'Nothing from Optimise is waiting to be accepted. Preview again.',
      );
      expect(h.port.acceptRefusedList).not.toHaveBeenCalled();
    });

    // "The same list again" holds only when the accepted refusal's time AND
    // its count are the confirm's: each alone differing reads the row afresh.
    const accepted = pending({
      last_good_count: 300,
      last_good_at: REFUSED_AT,
      accepted_refused_at: REFUSED_AT,
      accepted_count: 300,
    });
    it.each([
      ['another count', { ...CONFIRM, refused_count: 299 }],
      ['another time', { ...CONFIRM, refused_at: '2026-11-12T00:00:00.001Z' }],
    ])(
      'does not read a confirm of %s as the list it accepted',
      async (_name, body) => {
        const h = build({ row: accepted });
        await expect(
          h.service.accept('optimise', body, HQ_ACCESS, ACTOR),
        ).rejects.toThrow(
          'Nothing from Optimise is waiting to be accepted. Preview again.',
        );
      },
    );

    it.each([
      ['10 characters', 'r'.repeat(10)],
      ['500 characters', 'r'.repeat(500)],
    ])(
      'takes a reason of %s, the bounds, and reads the partner',
      async (_name, reason) => {
        const h = build();
        await h.service.accept(
          'optimise',
          { ...CONFIRM, reason },
          HQ_ACCESS,
          ACTOR,
        );
        expect(h.port.acceptRefusedList.mock.calls[0][1].reason).toBe(reason);
      },
    );

    it.each([
      ['9 characters', 'r'.repeat(9)],
      ['501 characters', 'r'.repeat(501)],
    ])(
      'refuses a reason of %s (400) before any read',
      async (_name, reason) => {
        const h = build();
        await expect(
          h.service.accept(
            'optimise',
            { ...CONFIRM, reason },
            HQ_ACCESS,
            ACTOR,
          ),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(h.log).toEqual([]);
      },
    );
  });

  describe('which refusal is pending (the gates the reads sit behind)', () => {
    const statusOf = async (row: PartnerFeedBaselineRow) => {
      const h = build({ row });
      return (await h.service.preview('optimise', HQ_ACCESS)) as unknown as {
        refused: unknown;
        can_accept: boolean;
        cannot_accept_reason: unknown;
      };
    };

    it('shows no refusal for a refused count with no refusal time', async () => {
      const answer = await statusOf(pending({ last_refused_at: undefined }));
      expect(answer.refused).toBeNull();
      expect(answer.cannot_accept_reason).toBe('nothing_refused');
    });

    it('keeps a list cut short at its page budget pending even at or over the minimum, and blocks it', async () => {
      const answer = await statusOf(
        pending({
          last_refused_why: 'feed_incomplete',
          last_refused_count: 450,
        }),
      );
      expect(answer.refused).toEqual({
        count: 450,
        at: REFUSED_AT.toISOString(),
        why: 'feed_incomplete',
      });
      expect(answer.cannot_accept_reason).toBe('feed_incomplete');
    });

    it.each([
      [400, false],
      [399, true],
    ])(
      'reads a short list of %i of a good 500 as pending: %s (the minimum is 400)',
      async (count, waiting) => {
        const answer = await statusOf(pending({ last_refused_count: count }));
        expect(answer.refused !== null).toBe(waiting);
      },
    );

    it.each([
      [1, true, null],
      [0, false, 'empty_list'],
    ])(
      'can accept a pending short list of %i: %s',
      async (count, canAccept, reason) => {
        const answer = await statusOf(pending({ last_refused_count: count }));
        expect(answer.can_accept).toBe(canAccept);
        expect(answer.cannot_accept_reason).toBe(reason);
      },
    );
  });
});
