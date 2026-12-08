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

import type { AdminGeoAccess } from '../scope/admin-geo-scope';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { MongoPartnerListsAdapter } from './partner-lists.mongo.adapter';
import { PartnerListsService } from './partner-lists.service';

/**
 * #3112: "accept this list". The short-list guard (#3837) refuses to hide
 * anything while a partner's list is under 80% of its last good list. When
 * the brands really left, a super admin accepts the refused list as the new
 * baseline; the next sync then hides through the normal guarded path.
 */

const GOOD_AT = new Date('2026-10-01T22:00:00.000Z');
const REFUSED_AT = new Date('2026-10-20T22:03:00.000Z');
const NOW = new Date('2026-10-21T03:00:00.000Z');
const ACTOR = { id: 'owner-1', label: 'owner@gogocash.co', role: 'superadmin' };
const COUNTRY_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', country: 'TH' } as never,
  countrySet: ['TH'],
};
const REASON = 'Involve confirmed 29 brands left the network on 20 Oct.';

type Doc = Record<string, unknown>;

function refusedDoc(overrides: Doc = {}): Doc {
  return {
    _id: 'involve',
    last_good_count: 141,
    last_good_at: GOOD_AT,
    last_refused_count: 112,
    last_refused_at: REFUSED_AT,
    last_refused_why: 'short_list',
    ...overrides,
  };
}

function harness(initial: Record<string, Doc | null> = {}) {
  const docs = new Map<string, Doc | null>(Object.entries(initial));
  const query = (value: unknown) => ({
    lean: () => ({ exec: async () => value }),
  });
  const baselines = {
    find: jest.fn((filter: { _id: { $in: string[] } }) =>
      query(
        filter._id.$in
          .map((id) => docs.get(id))
          .filter((doc): doc is Doc => Boolean(doc)),
      ),
    ),
    findOne: jest.fn((filter: { _id: string }) =>
      query(docs.get(filter._id) ?? null),
    ),
    updateOne: jest.fn(
      (
        filter: Record<string, unknown>,
        update: { $set: Doc },
        _options?: { session: unknown },
      ) => ({
        exec: async () => {
          const current = docs.get(filter._id as string);
          // The real filter is evaluated by Mongo; the spec models the one
          // condition that matters here: the refusal is still the one the
          // operator previewed and no good run has moved past it.
          const stillPending =
            current &&
            (current.last_refused_at as Date)?.getTime() ===
              (filter.last_refused_at as Date).getTime() &&
            current.last_refused_count === filter.last_refused_count &&
            (!current.last_good_at ||
              (current.last_good_at as Date).getTime() <
                (filter.last_refused_at as Date).getTime());
          if (!stillPending) return { matchedCount: 0, modifiedCount: 0 };
          docs.set(filter._id as string, { ...current, ...update.$set });
          return { matchedCount: 1, modifiedCount: 1 };
        },
      }),
    ),
  };
  const recordedSessions: unknown[] = [];
  const activity = {
    append: jest.fn().mockResolvedValue(undefined),
    appendRequiredInTx: jest.fn(async (_entry: unknown, tx: unknown) => {
      if (tx && typeof tx === 'object' && 'kind' in tx) {
        recordedSessions.push(mongoSessionOf(tx as never));
      }
    }),
  };
  const session = {
    withTransaction: jest.fn(async (fn: () => Promise<void>) => fn()),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
  const connection = { startSession: jest.fn().mockResolvedValue(session) };
  // #6402 Part 31: the service reads and writes through the port's MongoDB
  // adapter over the same model stand-in, and runs an accept in the
  // transaction port over the connection stand-in, so every expectation on
  // the model, the session and the connection holds as it did.
  const service = new PartnerListsService(
    new MongoPartnerListsAdapter(baselines as never),
    activity as never,
    new MongoTransactionAdapter(connection as never),
  );
  return {
    service,
    baselines,
    activity,
    session,
    connection,
    docs,
    recordedSessions,
  };
}

const confirmBody = (overrides: Record<string, unknown> = {}) => ({
  reason: REASON,
  confirm: true as const,
  refused_at: REFUSED_AT.toISOString(),
  refused_count: 112,
  ...overrides,
});

describe('PartnerListsService (#3112 accept this list)', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    jest.setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('status', () => {
    it('shows each partner: last good list, the refused list and when, and whether it can be accepted', async () => {
      const { service } = harness({
        involve: refusedDoc(),
        optimise: {
          _id: 'optimise',
          last_good_count: 40,
          last_good_at: REFUSED_AT,
          last_refused_count: 10,
          last_refused_at: GOOD_AT,
          last_refused_why: 'short_list',
        },
      });

      const { data } = await service.status();

      expect(data).toEqual([
        expect.objectContaining({
          source: 'involve',
          partner: 'Involve',
          last_good_count: 141,
          last_good_at: GOOD_AT.toISOString(),
          minimum_count: 113,
          refused: {
            count: 112,
            at: REFUSED_AT.toISOString(),
            why: 'short_list',
          },
          can_accept: true,
          cannot_accept_reason: null,
        }),
        // A refusal older than the last good run is history, not pending.
        expect.objectContaining({
          source: 'optimise',
          partner: 'Optimise',
          last_good_count: 40,
          minimum_count: 32,
          refused: null,
          can_accept: false,
          cannot_accept_reason: 'nothing_refused',
        }),
      ]);
    });

    it('lists a partner with no run on record as never checked', async () => {
      const { service } = harness({});
      const { data } = await service.status();
      expect(data.map((row) => [row.source, row.last_good_count])).toEqual([
        ['involve', null],
        ['optimise', null],
      ]);
      expect(data.every((row) => !row.can_accept)).toBe(true);
    });

    it('shows a list cut short at its page budget but does not offer to accept it', async () => {
      const { service } = harness({
        involve: refusedDoc({ last_refused_why: 'feed_incomplete' }),
      });
      const [involve] = (await service.status()).data;
      expect(involve.refused).toEqual(
        expect.objectContaining({ why: 'feed_incomplete' }),
      );
      expect(involve.can_accept).toBe(false);
      expect(involve.cannot_accept_reason).toBe('feed_incomplete');
    });

    it('drops a short-list refusal the current baseline would already let through', async () => {
      // A sync that read the old baseline just before an accept records its
      // refusal afterwards; against the accepted baseline it is not short.
      const { service } = harness({
        involve: refusedDoc({
          last_good_count: 112,
          last_good_at: GOOD_AT,
          last_refused_count: 112,
        }),
      });
      const [involve] = (await service.status()).data;
      expect(involve.refused).toBeNull();
      expect(involve.can_accept).toBe(false);
      expect(involve.cannot_accept_reason).toBe('nothing_refused');
    });

    it('never offers to accept an empty list', async () => {
      const { service } = harness({
        involve: refusedDoc({ last_refused_count: 0 }),
      });
      const [involve] = (await service.status()).data;
      expect(involve.can_accept).toBe(false);
      expect(involve.cannot_accept_reason).toBe('empty_list');
    });
  });

  describe('preview', () => {
    it('shows what accepting changes and writes nothing', async () => {
      const { service, baselines, activity, connection } = harness({
        involve: refusedDoc(),
      });

      const preview = await service.preview('involve', HQ_ACCESS);

      expect(preview).toEqual(
        expect.objectContaining({
          source: 'involve',
          last_good_count: 141,
          minimum_count: 113,
          can_accept: true,
          accept: {
            refused_count: 112,
            refused_at: REFUSED_AT.toISOString(),
            new_last_good_count: 112,
            new_minimum_count: 90,
          },
        }),
      );
      expect(baselines.updateOne).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
      expect(connection.startSession).not.toHaveBeenCalled();
    });

    it('offers nothing to confirm when nothing is pending', async () => {
      const { service } = harness({
        involve: refusedDoc({ last_good_at: REFUSED_AT }),
      });
      const preview = await service.preview('involve', HQ_ACCESS);
      expect(preview.can_accept).toBe(false);
      expect(preview.accept).toBeNull();
    });

    it('is HQ-only: a country admin is refused', async () => {
      const { service, baselines } = harness({ involve: refusedDoc() });
      await expect(
        service.preview('involve', COUNTRY_ACCESS),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(baselines.findOne).not.toHaveBeenCalled();
    });

    it('answers 404 for a partner with no short-list guard', async () => {
      const { service } = harness({});
      await expect(
        service.preview('accesstrade', HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('accept', () => {
    it('makes the refused list the last good list and audits who, when and why in the same transaction', async () => {
      const { service, baselines, activity, session, docs, recordedSessions } =
        harness({
          involve: refusedDoc(),
        });

      const result = await service.accept(
        'involve',
        confirmBody(),
        HQ_ACCESS,
        ACTOR,
      );

      expect(result).toEqual({
        status: 'accepted',
        source: 'involve',
        last_good_count: 112,
        previous_last_good_count: 141,
        accepted_at: NOW.toISOString(),
        accepted_by_label: ACTOR.label,
      });
      expect(baselines.updateOne).toHaveBeenCalledTimes(1);
      const [filter, update, options] = baselines.updateOne.mock.calls[0] as [
        Record<string, unknown>,
        { $set: Doc },
        { session: unknown },
      ];
      // Guarded on the exact refusal the operator previewed, still pending.
      expect(filter).toEqual({
        _id: 'involve',
        last_refused_at: REFUSED_AT,
        last_refused_count: 112,
        last_refused_why: 'short_list',
        $or: [{ last_good_at: null }, { last_good_at: { $lt: REFUSED_AT } }],
      });
      expect(options).toEqual({ session });
      expect(update.$set).toEqual({
        last_good_count: 112,
        last_good_at: REFUSED_AT,
        accepted_count: 112,
        accepted_previous_count: 141,
        accepted_refused_at: REFUSED_AT,
        accepted_at: NOW,
        accepted_by_id: ACTOR.id,
        accepted_by_label: ACTOR.label,
        accepted_reason: REASON,
      });
      expect(docs.get('involve')).toEqual(
        expect.objectContaining({ last_good_count: 112 }),
      );

      expect(activity.appendRequiredInTx).toHaveBeenCalledTimes(1);
      expect(activity.appendRequiredInTx).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'admin',
          actor_id: ACTOR.id,
          actor_label: ACTOR.label,
          action: 'catalogue.partner_list_accepted',
          entity_type: 'partner_feed_baseline',
          entity_id: 'involve',
          occurred_at: NOW,
          metadata: {
            source: 'involve',
            reason: REASON,
            previous_last_good_count: 141,
            new_last_good_count: 112,
            accepted_count: 112,
            refused_at: REFUSED_AT.toISOString(),
            previous_minimum_count: 113,
            new_minimum_count: 90,
          },
        }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(recordedSessions).toEqual([session]);
      expect(session.endSession).toHaveBeenCalled();
    });

    it('never hides or shows a programme: it writes only the partner baseline', async () => {
      const { service, baselines } = harness({ involve: refusedDoc() });
      await service.accept('involve', confirmBody(), HQ_ACCESS, ACTOR);
      const update = baselines.updateOne.mock.calls[0][1] as { $set: Doc };
      for (const key of Object.keys(update.$set)) {
        expect(key).toMatch(/^(last_good_|accepted_)/);
      }
      expect(JSON.stringify(update)).not.toMatch(
        /partner_availability|disabled|status|partner_hidden/,
      );
    });

    it('is idempotent: accepting the same list twice changes nothing more and writes no second audit row', async () => {
      const { service, baselines, activity } = harness({
        involve: refusedDoc(),
      });
      await service.accept('involve', confirmBody(), HQ_ACCESS, ACTOR);

      const again = await service.accept(
        'involve',
        confirmBody({ reason: 'Clicked twice by accident, same list.' }),
        HQ_ACCESS,
        { id: 'owner-2', label: 'second@gogocash.co' },
      );

      expect(again).toEqual({
        status: 'already_accepted',
        source: 'involve',
        last_good_count: 112,
        previous_last_good_count: 141,
        accepted_at: NOW.toISOString(),
        accepted_by_label: ACTOR.label,
      });
      expect(baselines.updateOne).toHaveBeenCalledTimes(1);
      expect(activity.appendRequiredInTx).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['missing', undefined],
      ['blank', '   '],
      ['too short', 'left'],
      ['too long', 'x'.repeat(501)],
    ])('requires a reason (%s)', async (_label, reason) => {
      const { service, baselines, activity } = harness({
        involve: refusedDoc(),
      });
      await expect(
        service.accept(
          'involve',
          confirmBody({ reason }) as never,
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(baselines.updateOne).not.toHaveBeenCalled();
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
    });

    it('requires an explicit confirm', async () => {
      const { service, baselines } = harness({ involve: refusedDoc() });
      await expect(
        service.accept(
          'involve',
          confirmBody({ confirm: false }) as never,
          HQ_ACCESS,
          ACTOR,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(baselines.updateOne).not.toHaveBeenCalled();
    });

    it('refuses a stale preview: a newer refused list arrived since', async () => {
      const { service, baselines, activity } = harness({
        involve: refusedDoc({
          last_refused_count: 98,
          last_refused_at: new Date('2026-10-21T22:03:00.000Z'),
        }),
      });
      await expect(
        service.accept('involve', confirmBody(), HQ_ACCESS, ACTOR),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(baselines.updateOne).not.toHaveBeenCalled();
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
    });

    it('refuses when a sync moved the baseline between the read and the guarded write', async () => {
      const { service, baselines, activity } = harness({
        involve: refusedDoc(),
      });
      // The read inside the transaction still sees the refusal, but the
      // guarded write no longer matches (a good run was recorded after it).
      baselines.updateOne.mockImplementationOnce(() => ({
        exec: async () => ({ matchedCount: 0, modifiedCount: 0 }),
      }));
      await expect(
        service.accept('involve', confirmBody(), HQ_ACCESS, ACTOR),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
    });

    it('refuses a list cut short at its page budget: accepting it would not let the next sync hide', async () => {
      const { service, baselines } = harness({
        involve: refusedDoc({ last_refused_why: 'feed_incomplete' }),
      });
      await expect(
        service.accept('involve', confirmBody(), HQ_ACCESS, ACTOR),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(baselines.updateOne).not.toHaveBeenCalled();
    });

    it('refuses when nothing is pending', async () => {
      const { service, baselines } = harness({
        involve: refusedDoc({ last_good_at: REFUSED_AT }),
      });
      await expect(
        service.accept('involve', confirmBody(), HQ_ACCESS, ACTOR),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(baselines.updateOne).not.toHaveBeenCalled();
    });

    it('is HQ-only: a country admin is refused before anything is read', async () => {
      const { service, baselines, connection } = harness({
        involve: refusedDoc(),
      });
      await expect(
        service.accept('involve', confirmBody(), COUNTRY_ACCESS, ACTOR),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(baselines.findOne).not.toHaveBeenCalled();
      expect(connection.startSession).not.toHaveBeenCalled();
    });

    it('leaves the baseline as it was when the audit row cannot be written', async () => {
      const { service, activity, session, docs } = harness({
        involve: refusedDoc(),
      });
      // A real transaction aborts the baseline write with the audit append.
      const before = { ...(docs.get('involve') as Doc) };
      session.withTransaction.mockImplementationOnce(
        async (fn: () => Promise<void>) => {
          try {
            await fn();
          } catch (error) {
            docs.set('involve', before);
            throw error;
          }
        },
      );
      activity.appendRequiredInTx.mockRejectedValueOnce(
        new Error('audit down'),
      );

      await expect(
        service.accept('involve', confirmBody(), HQ_ACCESS, ACTOR),
      ).rejects.toThrow('audit down');
      expect(docs.get('involve')).toEqual(before);
      expect(session.endSession).toHaveBeenCalled();
    });
  });
});
