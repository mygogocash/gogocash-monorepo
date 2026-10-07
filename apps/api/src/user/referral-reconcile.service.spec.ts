import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { ReferralReconcileService } from './referral-reconcile.service';

/**
 * The nightly referral repair sets `referred_by`, which is what the bonus
 * engine pays from, and queues the inviter's join points. The pure passes it
 * orchestrates have their own specs; this one drives the SERVICE end to end
 * against an in-memory world, so it covers what only the service owns: the
 * mode gate, the two invite-code shapes `resolveCode` accepts, the
 * `friendState` reads, and the run-level guarantees — dry runs write nothing,
 * a re-run and a concurrent run credit nobody twice, and a failure part-way
 * never throws out of the scheduled job or undoes a credit.
 */

type Doc = Record<string, unknown>;

const FRIEND = new Types.ObjectId('6a78a0fa0b79a708a0801115');
const INVITER = new Types.ObjectId('6a78a0fa0b79a708a0801999');
const STRANGER = new Types.ObjectId('6a78a0fa0b79a708a0801777');
const JOINED = new Date('2026-09-10T00:00:00.000Z');
const OPENED = new Date('2026-09-09T23:50:00.000Z');
const INVITER_CODE = 'K7M2QX';

const ENV_KEYS = [
  'CRON_ENABLED',
  'REFERRAL_VIEW_TRACKING_ENABLED',
  'REFERRAL_RECONCILE_APPLY',
] as const;

function sameId(a: unknown, b: unknown): boolean {
  return a != null && b != null && String(a) === String(b);
}

function hasNoInviter(user: Doc): boolean {
  const value = user.referred_by;
  return value === undefined || value === null || value === '';
}

/** Only the filter shapes production sends; anything else fails loudly. */
function assertNoInviterFilter(or: unknown): void {
  if (!Array.isArray(or) || or.length !== 3) {
    throw new Error(`unexpected $or ${JSON.stringify(or)}`);
  }
}

function chain<T>(value: () => Promise<T>) {
  return {
    select: () => chain(value),
    lean: () => chain(value),
    limit: () => chain(value),
    exec: value,
  };
}

function world(opts?: {
  users?: Doc[];
  visits?: Doc[];
  reservations?: Doc[];
  conversions?: Doc[];
  withDb?: boolean;
  withOutbox?: boolean;
  withOptionalModels?: boolean;
}) {
  const users: Doc[] = (
    opts?.users ?? [
      { _id: FRIEND, createdAt: JOINED, referred_by: '' },
      { _id: INVITER, createdAt: JOINED, referral_code: INVITER_CODE },
    ]
  ).map((u) => ({ ...u }));
  const visits: Doc[] = (
    opts?.visits ?? [
      {
        _id: new Types.ObjectId(),
        converted_at: JOINED,
        converted_user_id: FRIEND,
        first_seen_at: OPENED,
        last_seen_at: OPENED,
        referral_code: INVITER_CODE,
      },
    ]
  ).map((v) => ({ ...v }));
  const reservations = opts?.reservations ?? [];
  const conversions = opts?.conversions ?? [];
  const claims: Doc[] = [];
  const outbox = new Map<string, Doc>();
  const funnelWrites: Doc[] = [];

  const userModel = {
    find: jest.fn((filter: Doc) => {
      assertNoInviterFilter(filter.$or);
      const ids = (filter._id as { $in: unknown[] }).$in;
      return chain(async () =>
        users
          .filter((u) => ids.some((id) => sameId(id, u._id)))
          .filter(hasNoInviter)
          .map((u) => ({ ...u })),
      );
    }),
    findById: jest.fn((id: unknown) =>
      chain(async () => {
        const hit = users.find((u) => sameId(u._id, id));
        return hit ? { ...hit } : null;
      }),
    ),
    findOne: jest.fn((filter: Doc) =>
      chain(async () => {
        const hit = users.find((u) => u.referral_code === filter.referral_code);
        return hit ? { ...hit } : null;
      }),
    ),
    // Conditional write, atomic per call like Mongo's single-document update.
    updateOne: jest.fn(async (filter: Doc, update: Doc) => {
      assertNoInviterFilter(filter.$or);
      await Promise.resolve();
      const user = users.find((u) => sameId(u._id, filter._id));
      if (!user || !hasNoInviter(user)) {
        return { matchedCount: 0, modifiedCount: 0 };
      }
      Object.assign(user, (update as { $set: Doc }).$set);
      return { matchedCount: 1, modifiedCount: 1 };
    }),
  };

  const visitModel = {
    find: jest.fn((filter: Doc) => {
      const rows = () =>
        visits.filter((v) =>
          filter.converted_user_id &&
          !(filter.converted_user_id as Doc).$ne &&
          filter.converted_user_id instanceof Types.ObjectId
            ? sameId(v.converted_user_id, filter.converted_user_id)
            : v.converted_user_id != null &&
              typeof v.referral_code === 'string' &&
              v.referral_code > '',
        );
      return chain(async () => rows().map((v) => ({ ...v })));
    }),
    distinct: jest.fn(async (field: string) => {
      const seen = new Map<string, unknown>();
      for (const v of visits) {
        if (v[field] != null) seen.set(String(v[field]), v[field]);
      }
      return [...seen.values()];
    }),
    updateMany: jest.fn(async (filter: Doc, update: Doc) => {
      for (const v of visits) {
        if (!sameId(v.converted_user_id, filter.converted_user_id)) continue;
        if (filter.consent_granted && v.consent_granted !== true) continue;
        const add = (update.$addToSet as Doc | undefined)?.steps_reached;
        if (add) {
          const reached = (v.steps_reached as string[] | undefined) ?? [];
          if (!reached.includes(add as string)) reached.push(add as string);
          v.steps_reached = reached;
        }
      }
      return { modifiedCount: 1 };
    }),
  };

  const claimModel = {
    create: jest.fn(async (doc: Doc) => {
      claims.push(doc);
      return doc;
    }),
  };

  const funnelModel = {
    updateOne: jest.fn(async (filter: Doc, update: Doc) => {
      funnelWrites.push({ filter, update });
      return {};
    }),
  };

  const questOutboxModel = {
    updateOne: jest.fn(
      async (filter: Doc, update: { $setOnInsert: Doc }, options: Doc) => {
        expect(options).toEqual({ upsert: true });
        const key = String(filter.source_event_id);
        if (!outbox.has(key)) outbox.set(key, update.$setOnInsert);
        return {};
      },
    ),
  };

  const collections: Record<string, Doc[]> = {
    affiliate_mint_reservations: reservations,
    conversions,
  };
  const collectionFindOne = jest.fn(async (name: string, filter: Doc) => {
    return (
      (collections[name] ?? []).find((row) => {
        if (!sameId(row.user_id, filter.user_id)) return false;
        // #3107 — Confirmed = paid (or legacy approved + raw.status=paid).
        if (name === 'conversions') {
          const status = String(row.conversion_status ?? '');
          if (status === 'paid') return true;
          const rawStatus = String(
            (row.raw as { status?: unknown } | undefined)?.status ?? '',
          );
          return status === 'approved' && rawStatus === 'paid';
        }
        const statuses = (filter.status as { $in: string[] }).$in;
        return statuses.includes(String(row.status));
      }) ?? null
    );
  });
  const connection = {
    db:
      opts?.withDb === false
        ? undefined
        : {
            collection: (name: string) => ({
              findOne: (filter: Doc) => collectionFindOne(name, filter),
            }),
          },
  };

  const optional = opts?.withOptionalModels !== false;
  const service = new ReferralReconcileService(
    connection as never,
    userModel as never,
    (optional ? visitModel : undefined) as never,
    (optional ? claimModel : undefined) as never,
    (optional ? funnelModel : undefined) as never,
    (opts?.withOutbox === false ? undefined : questOutboxModel) as never,
  );

  return {
    claimModel,
    claims,
    collectionFindOne,
    funnelModel,
    funnelWrites,
    outbox,
    questOutboxModel,
    service,
    userModel,
    users,
    visitModel,
    visits,
    friend: () => users.find((u) => sameId(u._id, FRIEND)) as Doc,
  };
}

describe('ReferralReconcileService', () => {
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};
  let logSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
    process.env.CRON_ENABLED = 'true';
    process.env.REFERRAL_VIEW_TRACKING_ENABLED = 'true';
    logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    jest.restoreAllMocks();
  });

  const apply = () => {
    process.env.REFERRAL_RECONCILE_APPLY = 'true';
  };
  const summaryLine = () => {
    const calls = logSpy.mock.calls;
    return String(calls[calls.length - 1]?.[0] ?? '');
  };

  describe('mode()', () => {
    it('is dry by default: deploying the job is not turning money on', () => {
      expect(world().service.mode()).toBe('dry');
    });

    it.each([
      ['true', 'apply'],
      [' TRUE ', 'apply'],
      ['1', 'dry'],
      ['yes', 'dry'],
      ['"true"', 'dry'],
      ['', 'dry'],
    ])('REFERRAL_RECONCILE_APPLY=%j → %s', (value, expected) => {
      process.env.REFERRAL_RECONCILE_APPLY = value;
      expect(world().service.mode()).toBe(expected);
    });

    it('is off when this stack does not own scheduled work', () => {
      process.env.CRON_ENABLED = 'false';
      apply();
      expect(world().service.mode()).toBe('off');
    });

    it('stays on when the retired view-tracking env is unset (#3101 always on)', () => {
      delete process.env.REFERRAL_VIEW_TRACKING_ENABLED;
      apply();
      expect(world().service.mode()).toBe('apply');
    });

    it('is off when a funnel model is not registered', () => {
      apply();
      expect(world({ withOptionalModels: false }).service.mode()).toBe('off');
    });

    it('stays on without the quest outbox (counted, not a reason to stop)', () => {
      apply();
      expect(world({ withOutbox: false }).service.mode()).toBe('apply');
    });
  });

  describe('run() when off', () => {
    it('reads nothing and writes nothing', async () => {
      process.env.CRON_ENABLED = 'false';
      const w = world();
      await w.service.run();
      expect(w.visitModel.find).not.toHaveBeenCalled();
      expect(w.userModel.updateOne).not.toHaveBeenCalled();
      expect(logSpy).not.toHaveBeenCalled();
    });
  });

  describe('dry run', () => {
    it('reports what it would credit and writes nothing at all', async () => {
      const w = world({
        users: [
          {
            _id: FRIEND,
            createdAt: JOINED,
            referred_by: '',
            verified_phone_e164: '+66812345678',
          },
          { _id: INVITER, createdAt: JOINED, referral_code: INVITER_CODE },
        ],
      });

      await w.service.run();

      expect(w.friend().referred_by).toBe('');
      expect(w.userModel.updateOne).not.toHaveBeenCalled();
      expect(w.claimModel.create).not.toHaveBeenCalled();
      expect(w.questOutboxModel.updateOne).not.toHaveBeenCalled();
      expect(w.visitModel.updateMany).not.toHaveBeenCalled();
      expect(w.funnelModel.updateOne).not.toHaveBeenCalled();
      expect(summaryLine()).toContain('Referral reconcile (dry)');
      expect(summaryLine()).toContain('creditable=1 credited=0');
      expect(summaryLine()).toContain('stepsClaimed=1');
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('1 inviter(s) would be credited'),
      );
    });

    it('does not nag when there is nothing to credit', async () => {
      const w = world({ visits: [] });
      await w.service.run();
      expect(warnSpy).not.toHaveBeenCalled();
    });
  });

  describe('apply: happy path', () => {
    it('credits the inviter, files the audit row, queues the join points once', async () => {
      apply();
      const w = world();

      await w.service.run();

      expect(w.friend().referred_by).toBe(INVITER.toHexString());
      expect(w.claims).toHaveLength(1);
      expect(w.claims[0]).toMatchObject({
        claimant_id: FRIEND,
        decided_by: 'auto',
        inviter_id: INVITER,
        referral_code: INVITER_CODE,
        status: 'approved',
      });
      expect([...w.outbox.keys()]).toEqual([
        `account:${FRIEND.toHexString()}:attribution_repaired:v1`,
      ]);
      expect(summaryLine()).toContain('Referral reconcile (apply)');
      expect(summaryLine()).toContain('credited=1');
      expect(summaryLine()).toContain('pointsQueued=1');
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('normalises a code typed in lowercase with stray spaces', async () => {
      apply();
      const w = world({
        visits: [
          {
            converted_at: JOINED,
            converted_user_id: FRIEND,
            first_seen_at: OPENED,
            last_seen_at: OPENED,
            referral_code: '  k7m2qx ',
          },
        ],
      });
      await w.service.run();
      expect(w.friend().referred_by).toBe(INVITER.toHexString());
    });

    it('accepts the older ?referral_id= links that carry the raw inviter id', async () => {
      apply();
      const w = world({
        visits: [
          {
            converted_at: JOINED,
            converted_user_id: FRIEND,
            first_seen_at: OPENED,
            last_seen_at: OPENED,
            referral_code: INVITER.toHexString(),
          },
        ],
      });

      await w.service.run();

      expect(w.userModel.findById).toHaveBeenCalledWith(INVITER.toHexString());
      expect(w.userModel.findOne).not.toHaveBeenCalled();
      expect(w.friend().referred_by).toBe(INVITER.toHexString());
    });

    it('advances the friend’s funnel steps from the systems that own them', async () => {
      apply();
      const w = world({
        users: [
          {
            _id: FRIEND,
            createdAt: JOINED,
            referred_by: '',
            verified_phone_e164: '+66812345678',
          },
          { _id: INVITER, createdAt: JOINED, referral_code: INVITER_CODE },
        ],
        reservations: [{ user_id: FRIEND, status: 'committed' }],
        conversions: [{ user_id: FRIEND, conversion_status: 'paid' }],
      });

      await w.service.run();

      expect(w.visits[0].steps_reached).toEqual([
        'phone_verified',
        'first_activation',
        'first_conversion_approved',
      ]);
      expect(summaryLine()).toContain('friends=1 stepsClaimed=3');
      // Asked about the friend by ObjectId, as the owning collections store it.
      for (const [, filter] of w.collectionFindOne.mock.calls) {
        expect(filter.user_id).toBeInstanceOf(Types.ObjectId);
        expect(String(filter.user_id)).toBe(FRIEND.toHexString());
      }
    });

    it.each([
      ['a reservation that never reached the provider', 'reserved'],
      ['a rejected reservation', 'provider_rejected'],
    ])('does not count %s as an activation', async (_label, status) => {
      apply();
      const w = world({
        reservations: [{ user_id: FRIEND, status }],
        conversions: [{ user_id: FRIEND, conversion_status: 'pending' }],
      });
      await w.service.run();
      expect(w.visits[0].steps_reached).toBeUndefined();
      expect(summaryLine()).toContain('stepsClaimed=0');
    });

    it('reads no steps when the raw connection is not up yet', async () => {
      apply();
      const w = world({
        withDb: false,
        users: [
          {
            _id: FRIEND,
            createdAt: JOINED,
            referred_by: '',
            verified_phone_e164: '+66812345678',
          },
          { _id: INVITER, createdAt: JOINED, referral_code: INVITER_CODE },
        ],
      });
      await w.service.run();
      expect(summaryLine()).toContain('stepsClaimed=0');
      // The credit itself does not depend on the raw connection.
      expect(w.friend().referred_by).toBe(INVITER.toHexString());
    });
  });

  describe('apply: refusals', () => {
    it('counts a code nobody owns and credits nobody', async () => {
      apply();
      const w = world({
        visits: [
          {
            converted_at: JOINED,
            converted_user_id: FRIEND,
            first_seen_at: OPENED,
            last_seen_at: OPENED,
            referral_code: 'ZZZZZZ',
          },
        ],
      });
      await w.service.run();
      expect(w.friend().referred_by).toBe('');
      expect(summaryLine()).toContain('unknownCode=1');
    });

    it('counts a raw id for a deleted account as unknown', async () => {
      apply();
      const w = world({
        visits: [
          {
            converted_at: JOINED,
            converted_user_id: FRIEND,
            first_seen_at: OPENED,
            last_seen_at: OPENED,
            referral_code: STRANGER.toHexString(),
          },
        ],
      });
      await w.service.run();
      expect(w.friend().referred_by).toBe('');
      expect(summaryLine()).toContain('unknownCode=1');
    });

    it('treats a failing code lookup as unknown instead of failing the run', async () => {
      apply();
      const w = world();
      w.userModel.findOne.mockImplementation(() =>
        chain(() => Promise.reject(new Error('mongo down'))),
      );
      await w.service.run();
      expect(w.friend().referred_by).toBe('');
      expect(summaryLine()).toContain('unknownCode=1');
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('refuses a friend who opened their own invite link', async () => {
      apply();
      const w = world({
        users: [
          {
            _id: FRIEND,
            createdAt: JOINED,
            referred_by: '',
            referral_code: 'S3F22X',
          },
        ],
        visits: [
          {
            converted_at: JOINED,
            converted_user_id: FRIEND,
            first_seen_at: OPENED,
            last_seen_at: OPENED,
            referral_code: 'S3F22X',
          },
        ],
      });
      await w.service.run();
      expect(w.friend().referred_by).toBe('');
      expect(w.claims).toHaveLength(0);
      expect(summaryLine()).toContain('selfReferral=1');
    });

    /*
     * #2608 — the route names somebody this friend invited. Crediting it would
     * make the two each other's inviter; the nightly line says it was refused.
     */
    it("refuses a route that would make two members each other's inviter", async () => {
      apply();
      const w = world({
        users: [
          { _id: FRIEND, createdAt: JOINED, referred_by: '' },
          {
            _id: INVITER,
            createdAt: JOINED,
            referral_code: INVITER_CODE,
            referred_by: FRIEND.toHexString(),
          },
        ],
      });
      await w.service.run();
      expect(w.friend().referred_by).toBe('');
      expect(w.claims).toHaveLength(0);
      expect(w.outbox.size).toBe(0);
      expect(summaryLine()).toContain('referralCycle=1');
      expect(summaryLine()).toContain('credited=0');
    });

    it('never replaces an inviter the friend gained between the read and the write', async () => {
      apply();
      const w = world();
      const realFind = w.userModel.find.getMockImplementation()!;
      w.userModel.find.mockImplementationOnce((filter: Doc) => {
        const result = realFind(filter);
        // The ordinary sign-up route credits someone else after the read.
        return chain(async () => {
          const rows = await result.exec();
          w.friend().referred_by = STRANGER.toHexString();
          return rows;
        });
      });

      await w.service.run();

      expect(w.friend().referred_by).toBe(STRANGER.toHexString());
      expect(w.claims).toHaveLength(0);
      expect(w.outbox.size).toBe(0);
      expect(summaryLine()).toContain('alreadyReferred=1');
    });
  });

  describe('idempotency', () => {
    it('a second run credits nobody again and writes no second audit or points row', async () => {
      apply();
      const w = world();

      await w.service.run();
      await w.service.run();

      expect(w.friend().referred_by).toBe(INVITER.toHexString());
      expect(w.userModel.updateOne).toHaveBeenCalledTimes(1);
      expect(w.claims).toHaveLength(1);
      expect(w.outbox.size).toBe(1);
      expect(summaryLine()).toContain('examined=0');
      expect(summaryLine()).toContain('credited=0');
    });

    it('re-running the funnel adds no duplicate steps', async () => {
      apply();
      const w = world({
        reservations: [{ user_id: FRIEND, status: 'provider_succeeded' }],
      });
      await w.service.run();
      await w.service.run();
      expect(w.visits[0].steps_reached).toEqual(['first_activation']);
    });
  });

  describe('concurrency', () => {
    it('two overlapping runs credit the friend exactly once', async () => {
      apply();
      const w = world();

      await Promise.all([w.service.run(), w.service.run()]);

      expect(w.friend().referred_by).toBe(INVITER.toHexString());
      const modified = await Promise.all(
        w.userModel.updateOne.mock.results.map((r) => r.value),
      );
      expect(
        modified.filter((m: { modifiedCount: number }) => m.modifiedCount),
      ).toHaveLength(1);
      expect(w.claims).toHaveLength(1);
      expect(w.outbox.size).toBe(1);
      const lines = logSpy.mock.calls.map((c) => String(c[0]));
      expect(lines.filter((l) => l.includes('credited=1'))).toHaveLength(1);
    });
  });

  describe('partial failure never throws out of the scheduled job', () => {
    it('keeps the credit when the audit row cannot be written', async () => {
      apply();
      const w = world();
      w.claimModel.create.mockRejectedValue(new Error('claims unavailable'));

      await expect(w.service.run()).resolves.toBeUndefined();

      expect(w.friend().referred_by).toBe(INVITER.toHexString());
      expect(summaryLine()).toContain('credited=1');
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it('keeps the credit when the points queue refuses the row, and shows the gap', async () => {
      apply();
      const w = world();
      w.questOutboxModel.updateOne.mockRejectedValue(new Error('outbox down'));

      await w.service.run();

      expect(w.friend().referred_by).toBe(INVITER.toHexString());
      expect(summaryLine()).toContain('pointsQueued=0');
      expect(summaryLine()).toContain('credited=1');
    });

    it('still credits without a quest outbox registered, showing pointsQueued=0', async () => {
      apply();
      const w = world({ withOutbox: false });
      await w.service.run();
      expect(w.friend().referred_by).toBe(INVITER.toHexString());
      expect(summaryLine()).toContain('pointsQueued=0');
    });

    it('logs and swallows a failure in the step pass after credits are written', async () => {
      apply();
      const w = world();
      w.collectionFindOne.mockRejectedValue(new Error('conversions down'));

      await expect(w.service.run()).resolves.toBeUndefined();

      expect(w.friend().referred_by).toBe(INVITER.toHexString());
      expect(errorSpy).toHaveBeenCalledWith(
        'Referral reconcile failed.',
        expect.stringContaining('conversions down'),
      );
    });

    it('logs and swallows a failure of the very first read, writing nothing', async () => {
      apply();
      const w = world();
      w.visitModel.find.mockImplementationOnce(() =>
        chain(() => Promise.reject(new Error('visits down'))),
      );

      await expect(w.service.run()).resolves.toBeUndefined();

      expect(w.userModel.updateOne).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith(
        'Referral reconcile failed.',
        expect.stringContaining('visits down'),
      );
    });

    it('logs a non-Error rejection as text', async () => {
      apply();
      const w = world();
      w.visitModel.find.mockImplementationOnce(() =>
        chain(() => Promise.reject('plain string failure')),
      );
      await w.service.run();
      expect(errorSpy).toHaveBeenCalledWith(
        'Referral reconcile failed.',
        'plain string failure',
      );
    });
  });
});
