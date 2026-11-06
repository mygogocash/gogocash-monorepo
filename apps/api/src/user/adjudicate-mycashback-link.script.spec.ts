import { Types } from 'mongoose';

import {
  adjudicate,
  type AdjudicationModels,
} from '../../scripts/adjudicate-mycashback-link';

/**
 * #4786 review round 1: the operator script records the same ownership
 * decision as the admin Contested screen, so it refuses the same members. A
 * member whose personal data the purge removed gets the contact edits' words,
 * a member who asked for deletion gets the admin MyCashback claim's words,
 * and the fence never writes onto either. The script's own path
 * (`adjudicate`) runs here on fakes that answer filters and projections as
 * Mongo does.
 */
const ERASED_MESSAGE =
  "This member's personal data was removed, so their profile and contacts can't be changed.";
const NOT_LINKABLE_MESSAGE = 'This user cannot be linked.';
const ACCOUNT = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const SUBJECT = 'aaaaaaaaaaaaaaaaaaaaaaa1';
const LIVE = 'aaaaaaaaaaaaaaaaaaaaaaa2';
const REASON = 'Verified against the MyCashback registration email';
/** What the purge writes (UserService.purgeDueAccountDeletions). */
const PURGE = {
  anonymized_at: new Date('2026-10-02T03:00:00.000Z'),
  disabled: true,
  mobile: undefined,
  mycashback_linked_ids: [],
};
const DELETION_REQUESTED = {
  deletion_requested_at: new Date('2026-10-28T05:00:00.000Z'),
  deletion_scheduled_for: new Date('2026-11-27T05:00:00.000Z'),
};

type Row = Record<string, unknown>;

function rowMatches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([field, condition]) => {
    if (field === '$or') {
      return (condition as Row[]).some((clause) => rowMatches(row, clause));
    }
    const value = row[field];
    if (field === '_id') {
      if (condition && typeof condition === 'object' && '$in' in condition) {
        return ((condition as { $in: unknown[] }).$in ?? []).some(
          (id) => String(id) === String(value),
        );
      }
      return String(value) === String(condition);
    }
    if (condition === null) return value === undefined || value === null;
    if (condition && typeof condition === 'object') {
      const c = condition as Row;
      if ('$size' in c) {
        return Array.isArray(value) && value.length === c.$size;
      }
      if ('$ne' in c && c.$ne === null) {
        return value !== undefined && value !== null;
      }
    }
    return value === condition;
  });
}

const project = (row: Row, projection: Row | null) =>
  projection
    ? Object.fromEntries(
        Object.entries(row).filter(([field]) => Boolean(projection[field])),
      )
    : { ...row };

/** A Mongoose-like query: chainable, awaitable, with `exec`. */
function query<T>(answer: (projection: Row | null) => T) {
  let projection: Row | null = null;
  const q = {
    select: (fields: Row) => {
      projection = fields;
      return q;
    },
    session: () => q,
    lean: () => q,
    exec: async () => answer(projection),
    then: (
      onFulfilled: (v: T) => unknown,
      onRejected?: (e: unknown) => unknown,
    ) =>
      Promise.resolve()
        .then(() => answer(projection))
        .then(onFulfilled, onRejected),
  };
  return q;
}

function world(options: {
  subject: Row;
  settledBy?: string[];
  /** Runs just before the fence write, as a write committing in between would. */
  beforeWrite?: (rows: Map<string, Row>) => void;
}) {
  const rows = new Map<string, Row>([
    [
      SUBJECT,
      {
        _id: new Types.ObjectId(SUBJECT),
        mycashback_linked_ids: [],
        ...options.subject,
      },
    ],
    [
      LIVE,
      {
        _id: new Types.ObjectId(LIVE),
        mobile: '0812345678',
        mycashback_linked_ids: [],
      },
    ],
  ]);
  const all = () => [...rows.values()];
  const updateOne = jest.fn((filter: Row, update: { $set: Row }) =>
    query(() => {
      options.beforeWrite?.(rows);
      const hit = all().find((row) => rowMatches(row, filter));
      if (hit) Object.assign(hit, update.$set);
      return { matchedCount: hit ? 1 : 0 };
    }),
  );
  const users = {
    findById: (id: unknown) =>
      query((p) => {
        const row = rows.get(String(id));
        return row ? project(row, p) : null;
      }),
    findOne: (filter: Row) =>
      query((p) => {
        const row = all().find((one) => rowMatches(one, filter));
        return row ? project(row, p) : null;
      }),
    find: (filter: Row) =>
      query((p) =>
        // The contact claimants read matches mobile/email variants; only LIVE
        // still has a phone after the purge.
        '$or' in filter
          ? all()
              .filter((row) => typeof row.mobile === 'string')
              .map((row) => project(row, p))
          : all()
              .filter((row) => rowMatches(row, filter))
              .map((row) => project(row, p)),
      ),
    updateOne,
  };
  const accounts = {
    findById: () =>
      query(() => ({
        _id: new Types.ObjectId(ACCOUNT),
        phoneNumber: '0812345678',
        balance: [{ amount: 220.87, currency: 'THB' }],
      })),
  };
  const withdraws = {
    aggregate: async () =>
      (options.settledBy ?? []).map((userId) => ({
        userId: new Types.ObjectId(userId),
        mycashbackId: new Types.ObjectId(ACCOUNT),
        currency: 'THB',
        statuses: ['approved'],
        withdrawCount: 1,
        amountNet: 100.1,
      })),
  };
  const log = { log: jest.fn(), error: jest.fn() };
  return {
    models: { users, accounts, withdraws } as unknown as AdjudicationModels,
    rows,
    updateOne,
    log,
    errors: () =>
      log.error.mock.calls.map((call) => String(call[0])).join('\n'),
  };
}

const run = (w: ReturnType<typeof world>, userId: string, apply: boolean) =>
  adjudicate(
    w.models,
    { userId, accountId: ACCOUNT, reason: REASON, apply },
    w.log,
  );

describe('adjudicate-mycashback-link script (#4786)', () => {
  it.each([false, true])(
    'given an erased member (apply %p) > then it refuses in the contact edits words and writes nothing',
    async (apply) => {
      const w = world({ subject: PURGE });

      await expect(run(w, SUBJECT, apply)).resolves.toBe(1);
      expect(w.errors()).toContain(ERASED_MESSAGE);
      expect(w.updateOne).not.toHaveBeenCalled();
      expect(w.rows.get(SUBJECT)?.mycashback_linked_ids).toEqual([]);
    },
  );

  it.each([false, true])(
    'given a member who asked for deletion (apply %p) > then it refuses in the admin claim words and writes nothing',
    async (apply) => {
      const w = world({ subject: DELETION_REQUESTED });

      await expect(run(w, SUBJECT, apply)).resolves.toBe(1);
      expect(w.errors()).toContain(NOT_LINKABLE_MESSAGE);
      expect(w.updateOne).not.toHaveBeenCalled();
    },
  );

  it('given settled withdrawals that name only an erased member > then the erased member is refused and a live claimant is still refused, told the erased member cannot be linked either', async () => {
    const erased = world({ subject: PURGE, settledBy: [SUBJECT] });
    await expect(run(erased, SUBJECT, true)).resolves.toBe(1);
    expect(erased.errors()).toContain(ERASED_MESSAGE);

    const live = world({ subject: PURGE, settledBy: [SUBJECT] });
    await expect(run(live, LIVE, true)).resolves.toBe(1);
    expect(live.errors()).toContain(
      'REFUSED (settled_history_names_another_user)',
    );
    expect(live.errors()).toContain(
      `${SUBJECT} had their personal data removed, so this account cannot be linked to them either.`,
    );
    expect(live.updateOne).not.toHaveBeenCalled();
  });

  it('given the purge commits between the member read and the fence write > then the fence misses and it refuses in the contact edits words', async () => {
    const w = world({
      subject: {},
      beforeWrite: (rows) => Object.assign(rows.get(SUBJECT)!, PURGE),
    });

    await expect(run(w, SUBJECT, true)).resolves.toBe(1);
    expect(w.updateOne).toHaveBeenCalledTimes(1);
    expect(w.errors()).toContain(ERASED_MESSAGE);
    expect(w.rows.get(SUBJECT)?.mycashback_linked_ids).toEqual([]);
  });

  it('given a deletion request lands between the member read and the fence write > then the fence misses and it refuses in the admin claim words', async () => {
    const w = world({
      subject: {},
      beforeWrite: (rows) =>
        Object.assign(rows.get(SUBJECT)!, DELETION_REQUESTED),
    });

    await expect(run(w, SUBJECT, true)).resolves.toBe(1);
    expect(w.errors()).toContain(NOT_LINKABLE_MESSAGE);
    expect(w.rows.get(SUBJECT)?.mycashback_linked_ids).toEqual([]);
  });

  it('given a live member with no link > then the dry run permits and --apply links, as before', async () => {
    const dry = world({ subject: {} });
    await expect(run(dry, SUBJECT, false)).resolves.toBe(0);
    expect(dry.updateOne).not.toHaveBeenCalled();

    const w = world({ subject: {} });
    await expect(run(w, SUBJECT, true)).resolves.toBe(0);
    expect(
      (w.rows.get(SUBJECT)!.mycashback_linked_ids as unknown[]).map(String),
    ).toEqual([ACCOUNT]);
  });

  it('given a live member who gained a link before the fence write > then it still says so and writes nothing', async () => {
    const other = new Types.ObjectId();
    const w = world({
      subject: {},
      beforeWrite: (rows) => {
        rows.get(SUBJECT)!.mycashback_linked_ids = [other];
      },
    });

    await expect(run(w, SUBJECT, true)).resolves.toBe(1);
    expect(w.errors()).toContain('user gained a link mid-run');
    expect(w.rows.get(SUBJECT)?.mycashback_linked_ids).toEqual([other]);
  });
});
