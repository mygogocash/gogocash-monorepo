import { BadRequestException, ConflictException } from '@nestjs/common';

import { MERGED_ACCOUNT_REFUSED_MESSAGE } from 'src/user/merged-account-lock';
import { PointService } from './point.service';
import {
  ADMIN_POINT_GRANT_ACTION_PREFIX,
  ADMIN_POINT_GRANT_CONVERSION_ID,
  adminPointLedgerKey,
} from './admin-point-grant';

/**
 * Unit-level guards on the admin points grant.
 *
 * These pin the safety decisions rather than the plumbing: exact recipient
 * resolution with no guessing, whole-unit amounts, the duplicate refusal that
 * is the double-credit fence, and the audit record committed with the credit.
 */
const MEMBER_ID = '507f1f77bcf86cd799439011';
const OTHER_MEMBER_ID = '507f1f77bcf86cd799439012';
const ACTOR = { id: 'admin-1', label: 'ops@example.co' };
const GRANT_ACTION = `${ADMIN_POINT_GRANT_ACTION_PREFIX}Loyalty top-up`;
const INPUT = {
  point_name: 'Loyalty top-up',
  point_amount: 500,
  user: 'member@example.co',
};

function ledgerRow(over: Record<string, unknown> = {}) {
  return {
    _id: 'point-1',
    user_id: MEMBER_ID,
    point: 500,
    type: 'add',
    action: GRANT_ACTION,
    conversion_id: ADMIN_POINT_GRANT_CONVERSION_ID,
    idempotency_key: adminPointLedgerKey({
      userId: MEMBER_ID,
      action: GRANT_ACTION,
      points: 500,
    }),
    ...over,
  };
}

function makeService(
  over: {
    byId?: unknown;
    contactMatches?: unknown[];
    existingLedgerRow?: unknown;
    create?: (docs: unknown[], options: unknown) => Promise<unknown[]>;
    append?: (input: unknown, session?: unknown) => Promise<void>;
    capture?: (...args: unknown[]) => Promise<void>;
    withTransaction?: (body: () => Promise<void>) => Promise<void>;
    /** The member row the in-transaction lock returns (#5124). */
    locked?: unknown;
  } = {},
) {
  const append = jest.fn<Promise<void>, [Record<string, unknown>, unknown?]>(
    over.append ?? (async () => undefined),
  );
  const capture = jest.fn<Promise<void>, unknown[]>(
    over.capture ?? (async () => undefined),
  );
  const endSession = jest.fn(async () => undefined);
  const withTransaction = jest.fn(
    over.withTransaction ?? (async (body: () => Promise<void>) => body()),
  );
  const session = { withTransaction, endSession };

  const findById = jest.fn((_id: string) => ({
    select: () => ({
      lean: () => ({
        exec: async () =>
          over.byId === undefined
            ? { _id: MEMBER_ID, email: 'member@example.co' }
            : over.byId,
      }),
    }),
  }));
  const find = jest.fn((_filter: Record<string, unknown>) => ({
    select: () => ({
      limit: () => ({
        lean: () => ({
          exec: async () =>
            over.contactMatches ?? [
              { _id: MEMBER_ID, email: 'member@example.co' },
            ],
        }),
      }),
    }),
  }));

  // #5124: the grant locks the member row inside its transaction and reads
  // the frozen and closed flags from it. An open member by default.
  // #4336: the lock filter `{ merged_into_user_id: null }` matches no row
  // that holds a merge pointer, as Mongo's does.
  const lockedRow = () =>
    over.locked === undefined ? { _id: MEMBER_ID } : over.locked;
  const hasPointer = (row: unknown) => {
    const pointer = (row as { merged_into_user_id?: unknown } | null)
      ?.merged_into_user_id;
    return pointer !== undefined && pointer !== null;
  };
  const findOneAndUpdate = jest.fn(
    (filter: unknown, _update: unknown, _options: unknown) => ({
      lean: () => ({
        exec: async () => {
          const row = lockedRow();
          const notMerged = (filter as { merged_into_user_id?: unknown })
            .merged_into_user_id;
          return notMerged === null && hasPointer(row) ? null : row;
        },
      }),
    }),
  );
  // The read after a lock that matched nothing (`refuseIfMerged`).
  const findOneUser = jest.fn(async () => lockedRow() ?? null);

  const created = {
    ...ledgerRow(),
    toObject() {
      return { ...this };
    },
  };
  const create = jest.fn<Promise<unknown[]>, [unknown[], unknown]>(
    over.create ?? (async () => [created]),
  );
  const findOne = jest.fn((_filter: Record<string, unknown>) => ({
    session: () => ({ exec: async () => over.existingLedgerRow ?? null }),
    exec: async () => over.existingLedgerRow ?? null,
  }));

  // Prototype instance with hand-stubbed collaborators: PointService takes 13
  // constructor arguments and pulls in the whole quest graph to exercise one
  // ledger insert. Indexed writes because the fields are private and readonly.
  const service = Object.create(PointService.prototype) as PointService;
  const stub = service as unknown as Record<string, unknown>;
  stub['userModel'] = {
    findById,
    find,
    findOneAndUpdate,
    findOne: findOneUser,
  };
  stub['pointModel'] = {
    findOne,
    create,
    db: { startSession: async () => session },
  };
  stub['adminActivity'] = { appendRequired: append };
  stub['analytics'] = { capture };
  // Class field initialisers do not run under Object.create.
  stub['logger'] = { error: jest.fn(), warn: jest.fn(), log: jest.fn() };

  return {
    service,
    session,
    findById,
    find,
    findOneAndUpdate,
    findOne,
    create,
    append,
    capture,
    withTransaction,
    endSession,
    created,
  };
}

describe('adminCreatePoint', () => {
  it('rejects a fractional amount before touching the ledger', async () => {
    const { service, create, find } = makeService();
    await expect(
      service.adminCreatePoint({ ...INPUT, point_amount: 12.5 }, ACTOR),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(create).not.toHaveBeenCalled();
    expect(find).not.toHaveBeenCalled();
  });

  it('credits the resolved member with a namespaced, whole-unit ledger row', async () => {
    const { service, create, find } = makeService();
    const result = await service.adminCreatePoint(INPUT, ACTOR);

    expect(find).toHaveBeenCalledWith({
      email: { $in: ['member@example.co'] },
    });
    const [docs] = create.mock.calls[0];
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({
      point: 500,
      type: 'add',
      action: GRANT_ACTION,
      conversion_id: ADMIN_POINT_GRANT_CONVERSION_ID,
      idempotency_key: adminPointLedgerKey({
        userId: MEMBER_ID,
        action: GRANT_ACTION,
        points: 500,
      }),
    });
    // Mock-compatible response shape, so the web form rewires unchanged.
    expect(result).toMatchObject({
      point_id: 'point-1',
      point_name: 'Loyalty top-up',
      point: 500,
      user_id: MEMBER_ID,
      duplicate: false,
    });
  });

  it('resolves a member id directly, without a contact query', async () => {
    const { service, findById, find } = makeService();
    await service.adminCreatePoint({ ...INPUT, user: MEMBER_ID }, ACTOR);

    expect(findById).toHaveBeenCalledWith(MEMBER_ID);
    expect(find).not.toHaveBeenCalled();
  });

  it('queries both stored Thai mobile shapes', async () => {
    const { service, find } = makeService({
      contactMatches: [{ _id: MEMBER_ID, mobile: '0812345678' }],
    });
    await service.adminCreatePoint({ ...INPUT, user: '081-234-5678' }, ACTOR);

    const [filter] = find.mock.calls[0];
    const candidates = (filter.mobile as { $in: string[] }).$in;
    expect([...candidates].sort()).toEqual(['+66812345678', '0812345678']);
  });

  it('REFUSES a contact that matches two members', async () => {
    // Guessing which account to credit is the failure mode user.schema.ts
    // warns about: a recycled mobile silently re-targets whose balance moves.
    const { service, create } = makeService({
      contactMatches: [
        { _id: MEMBER_ID, email: 'member@example.co' },
        { _id: OTHER_MEMBER_ID, email: 'MEMBER@example.co' },
      ],
    });

    await expect(service.adminCreatePoint(INPUT, ACTOR)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('re-checks returned rows and ignores one the query matched too loosely', async () => {
    // The query is written to be exact. This second gate exists because a
    // widened query must be able to produce nothing worse than a refusal.
    const { service, create } = makeService({
      contactMatches: [{ _id: OTHER_MEMBER_ID, email: 'someone.else@x.co' }],
    });

    await expect(service.adminCreatePoint(INPUT, ACTOR)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects an unknown member and an unknown contact before writing', async () => {
    const missingById = makeService({ byId: null });
    await expect(
      missingById.service.adminCreatePoint(
        { ...INPUT, user: MEMBER_ID },
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(missingById.create).not.toHaveBeenCalled();

    const missingContact = makeService({ contactMatches: [] });
    await expect(
      missingContact.service.adminCreatePoint(INPUT, ACTOR),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(missingContact.create).not.toHaveBeenCalled();
  });

  it('REFUSES an identical repeat grant — the double-credit vector', async () => {
    // No client sends an Idempotency-Key, so the effect IS the key. Reporting
    // success on a repeat would be the mock's false-success behaviour again;
    // reporting the earlier grant is the honest answer.
    const { service, create, append } = makeService({
      existingLedgerRow: ledgerRow(),
    });

    await expect(service.adminCreatePoint(INPUT, ACTOR)).rejects.toMatchObject({
      response: expect.objectContaining({ point_id: 'point-1' }),
    });
    expect(create).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  it('REPLAYS the first grant when the same request key is retried', async () => {
    const requestKey = 'grant-cmd-1';
    const { service, create, append } = makeService({
      existingLedgerRow: ledgerRow({
        idempotency_key: adminPointLedgerKey({
          userId: MEMBER_ID,
          action: GRANT_ACTION,
          points: 500,
          requestKey,
        }),
      }),
    });

    const result = await service.adminCreatePoint(INPUT, ACTOR, requestKey);
    expect(result).toMatchObject({ point_id: 'point-1', duplicate: true });
    expect(create).not.toHaveBeenCalled();
    // The first transaction already owns the audit record.
    expect(append).not.toHaveBeenCalled();
  });

  it('reports a conflict when one request key is reused for a different amount', async () => {
    const requestKey = 'grant-cmd-1';
    const { service, create } = makeService({
      existingLedgerRow: ledgerRow({
        point: 9999,
        idempotency_key: adminPointLedgerKey({
          userId: MEMBER_ID,
          action: GRANT_ACTION,
          points: 500,
          requestKey,
        }),
      }),
    });

    await expect(
      service.adminCreatePoint(INPUT, ACTOR, requestKey),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects a malformed request key rather than silently downgrading', async () => {
    const { service, create } = makeService();
    await expect(
      service.adminCreatePoint(INPUT, ACTOR, 'has space'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(create).not.toHaveBeenCalled();
  });

  it('appends a durable activity record inside the crediting transaction', async () => {
    const { service, append, withTransaction } = makeService();
    await service.adminCreatePoint(INPUT, ACTOR);

    expect(withTransaction).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledTimes(1);
    expect(append.mock.calls[0][0]).toMatchObject({
      actor_type: 'admin',
      actor_id: 'admin-1',
      actor_label: 'ops@example.co',
      action: 'point.admin_granted',
      entity_type: 'point',
      entity_id: 'point-1',
    });
    expect(append.mock.calls[0][0].summary).toContain('500');
    expect(append.mock.calls[0][0].metadata).toMatchObject({
      user_id: MEMBER_ID,
      points: 500,
      point_name: 'Loyalty top-up',
    });
    expect(append.mock.calls[0][1]).toBeDefined();
  });

  it('aborts the credit when required activity persistence fails', async () => {
    const { service } = makeService({
      append: async () => {
        throw new Error('audit unavailable');
      },
    });

    await expect(service.adminCreatePoint(INPUT, ACTOR)).rejects.toThrow(
      'audit unavailable',
    );
  });

  it('treats a unique-index race as the duplicate it is', async () => {
    // Two concurrent identical grants: one insert wins, the loser gets 11000.
    // The loser must not report a fresh credit.
    const harness = makeService({
      create: async () => {
        throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      },
      existingLedgerRow: null,
    });
    const winnerRow = ledgerRow();
    let call = 0;
    (
      harness.service as unknown as { pointModel: Record<string, unknown> }
    ).pointModel.findOne = jest.fn(() => ({
      session: () => ({ exec: async () => (call++ === 0 ? null : winnerRow) }),
      exec: async () => winnerRow,
    }));

    await expect(
      harness.service.adminCreatePoint(INPUT, ACTOR),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('surfaces the original write error when no winner row can be read', async () => {
    // Defensive: `points` has one unique index, so an 11000 here should always
    // be findable. If it is not, the honest answer is the driver's own error —
    // never a TypeError from comparing against a missing row, and never a
    // success.
    const harness = makeService({
      create: async () => {
        throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      },
      existingLedgerRow: null,
    });

    await expect(
      harness.service.adminCreatePoint(INPUT, ACTOR),
    ).rejects.toThrow('E11000 duplicate key');
  });

  it('ends the session even when the transaction throws', async () => {
    const { service, endSession } = makeService({
      withTransaction: async () => {
        throw new Error('transient transaction abort');
      },
    });

    await expect(service.adminCreatePoint(INPUT, ACTOR)).rejects.toThrow(
      'transient transaction abort',
    );
    expect(endSession).toHaveBeenCalledTimes(1);
  });

  it('emits points_granted once, and only for a fresh credit', async () => {
    const fresh = makeService();
    await fresh.service.adminCreatePoint(INPUT, ACTOR);
    expect(fresh.capture).toHaveBeenCalledTimes(1);
    expect(fresh.capture.mock.calls[0][0]).toBe('points_granted');

    const replay = makeService({
      existingLedgerRow: ledgerRow({
        idempotency_key: adminPointLedgerKey({
          userId: MEMBER_ID,
          action: GRANT_ACTION,
          points: 500,
          requestKey: 'grant-cmd-1',
        }),
      }),
    });
    await replay.service.adminCreatePoint(INPUT, ACTOR, 'grant-cmd-1');
    expect(replay.capture).not.toHaveBeenCalled();
  });

  it('never fails a committed credit because analytics is unavailable', async () => {
    const { service, capture } = makeService({
      capture: async () => {
        throw new Error('posthog unreachable');
      },
    });

    // The ledger row and its audit record are already committed. Returning 500
    // here would send the operator into a retry that then reports a duplicate.
    await expect(service.adminCreatePoint(INPUT, ACTOR)).resolves.toMatchObject(
      { duplicate: false },
    );
    expect(capture).toHaveBeenCalledTimes(1);
  });
});

/**
 * #5124: "Give points now" refuses a frozen wallet (decision A on #3504) and a
 * closed account (anonymized, or deletion scheduled), and writes nothing. The
 * flags are read from the member row locked inside the grant's transaction, so
 * a freeze or a closure that lands after the recipient lookup is still refused.
 */
describe('adminCreatePoint on a frozen wallet or a closed account (#5124)', () => {
  const FROZEN = {
    code: 'MEMBER_WALLET_FROZEN',
    message:
      "This member's wallet is frozen. Unfreeze it before giving points. No points were given.",
  };
  const CLOSED = {
    code: 'MEMBER_ACCOUNT_CLOSED',
    message:
      "This member's account is closed or is being deleted. No points were given.",
  };

  function expectNothingWritten(h: ReturnType<typeof makeService>) {
    expect(h.create).not.toHaveBeenCalled();
    expect(h.append).not.toHaveBeenCalled();
    expect(h.capture).not.toHaveBeenCalled();
  }

  it('given a frozen wallet > refused with a plain message, and nothing is written', async () => {
    const h = makeService({ locked: { _id: MEMBER_ID, wallet_frozen: true } });

    await expect(
      h.service.adminCreatePoint(INPUT, ACTOR),
    ).rejects.toMatchObject({ status: 403, response: FROZEN });
    expectNothingWritten(h);
  });

  it.each([
    ['anonymized', { anonymized_at: new Date('2026-10-01T00:00:00.000Z') }],
    [
      'deletion scheduled',
      { deletion_scheduled_for: new Date('2026-11-30T00:00:00.000Z') },
    ],
  ])(
    'given a closed account (%s) > refused with a plain message, and nothing is written',
    async (_label, closed) => {
      const h = makeService({ locked: { _id: MEMBER_ID, ...closed } });

      await expect(
        h.service.adminCreatePoint({ ...INPUT, user: MEMBER_ID }, ACTOR),
      ).rejects.toMatchObject({ status: 403, response: CLOSED });
      expectNothingWritten(h);
    },
  );

  it('reads the flags from the member row it locks inside the transaction, after the lookup', async () => {
    // The lookup by id sees an open member; the lock sees the freeze.
    const h = makeService({
      byId: { _id: MEMBER_ID },
      locked: { _id: MEMBER_ID, wallet_frozen: true },
    });

    await expect(
      h.service.adminCreatePoint({ ...INPUT, user: MEMBER_ID }, ACTOR),
    ).rejects.toMatchObject({ status: 403, response: FROZEN });
    expectNothingWritten(h);
    expect(h.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter, update, options] = h.findOneAndUpdate.mock.calls[0];
    expect(String((filter as { _id: unknown })._id)).toBe(MEMBER_ID);
    expect(update).toEqual({ $inc: { withdraw_lock_seq: 1 } });
    expect(options).toMatchObject({ session: h.session });
  });

  it('given the member row is gone by the time of the write > refused as a missing member, nothing written', async () => {
    const h = makeService({ locked: null });

    await expect(
      h.service.adminCreatePoint(INPUT, ACTOR),
    ).rejects.toBeInstanceOf(BadRequestException);
    expectNothingWritten(h);
  });

  // #4336 (#5199 review M2): the lock matches only an account with no merge
  // pointer, so a grant that waited out a merge is refused, never credited
  // to the closed account. A malformed pointer is refused the same way.
  it.each([
    ['an id', () => '507f1f77bcf86cd7994390aa'],
    ['a malformed value', () => ''],
  ])(
    'given an account merged into another (pointer: %s) > refused 409, nothing written',
    async (_label, pointer) => {
      const h = makeService({
        byId: { _id: MEMBER_ID },
        locked: { _id: MEMBER_ID, merged_into_user_id: pointer() },
      });

      await expect(
        h.service.adminCreatePoint({ ...INPUT, user: MEMBER_ID }, ACTOR),
      ).rejects.toEqual(new ConflictException(MERGED_ACCOUNT_REFUSED_MESSAGE));
      expectNothingWritten(h);
      const [filter] = h.findOneAndUpdate.mock.calls[0];
      expect(filter).toMatchObject({ merged_into_user_id: null });
    },
  );

  it('given a grant committed before the freeze > a retry with the same request key replays it', async () => {
    const requestKey = 'grant-cmd-frozen';
    const h = makeService({
      locked: { _id: MEMBER_ID, wallet_frozen: true },
      existingLedgerRow: ledgerRow({
        idempotency_key: adminPointLedgerKey({
          userId: MEMBER_ID,
          action: GRANT_ACTION,
          points: 500,
          requestKey,
        }),
      }),
    });

    await expect(
      h.service.adminCreatePoint(INPUT, ACTOR, requestKey),
    ).resolves.toMatchObject({ point_id: 'point-1', duplicate: true });
    expectNothingWritten(h);
  });

  it('control: given an open member with every flag false or null > the points are granted as before', async () => {
    const h = makeService({
      locked: {
        _id: MEMBER_ID,
        wallet_frozen: false,
        anonymized_at: null,
        deletion_scheduled_for: null,
      },
    });

    await expect(
      h.service.adminCreatePoint(INPUT, ACTOR),
    ).resolves.toMatchObject({ point: 500, duplicate: false });
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.append).toHaveBeenCalledTimes(1);
  });
});

/**
 * #5325: founder decision, 2 Nov 2026 (second batch, item 1): "Give points
 * now" refuses a disabled account too. A disabled member cannot sign in
 * (`auth.service.ts` refuses every sign-in on `disabled`), so points sent
 * there are stranded. The flag is read from the same locked member row as
 * #5124's checks, in the order missing, closed, disabled, frozen.
 */
describe('adminCreatePoint on a disabled account (#5325)', () => {
  const DISABLED = {
    code: 'MEMBER_ACCOUNT_DISABLED',
    message:
      "This member's account is disabled, so they cannot sign in. No points were given.",
  };
  const CLOSED_CODE = 'MEMBER_ACCOUNT_CLOSED';

  function expectNothingWritten(h: ReturnType<typeof makeService>) {
    expect(h.create).not.toHaveBeenCalled();
    expect(h.append).not.toHaveBeenCalled();
    expect(h.capture).not.toHaveBeenCalled();
  }

  it('given a disabled account > refused 403 with an allowlisted code and plain words, and nothing is written', async () => {
    const h = makeService({ locked: { _id: MEMBER_ID, disabled: true } });

    await expect(
      h.service.adminCreatePoint(INPUT, ACTOR),
    ).rejects.toMatchObject({ status: 403, response: DISABLED });
    expectNothingWritten(h);
  });

  it('reads the disabled flag from the member row it locks inside the transaction, after the lookup', async () => {
    // The lookup by id sees an enabled member; the lock sees it disabled.
    const h = makeService({
      byId: { _id: MEMBER_ID },
      locked: { _id: MEMBER_ID, disabled: true },
    });

    await expect(
      h.service.adminCreatePoint({ ...INPUT, user: MEMBER_ID }, ACTOR),
    ).rejects.toMatchObject({ status: 403, response: DISABLED });
    expectNothingWritten(h);
    expect(h.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [, update, options] = h.findOneAndUpdate.mock.calls[0];
    expect(update).toEqual({ $inc: { withdraw_lock_seq: 1 } });
    // The lock must project the flag, or a real row never carries it and the
    // check passes every disabled member.
    expect(options).toMatchObject({
      session: h.session,
      projection: expect.objectContaining({ disabled: 1 }),
    });
  });

  it('given an anonymized account (anonymizing also sets disabled) > still refused as closed', async () => {
    const h = makeService({
      locked: {
        _id: MEMBER_ID,
        disabled: true,
        anonymized_at: new Date('2026-10-01T00:00:00.000Z'),
      },
    });

    await expect(
      h.service.adminCreatePoint(INPUT, ACTOR),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: CLOSED_CODE },
    });
    expectNothingWritten(h);
  });

  it('given a disabled account with a frozen wallet > refused as disabled (disabled before frozen)', async () => {
    const h = makeService({
      locked: { _id: MEMBER_ID, disabled: true, wallet_frozen: true },
    });

    await expect(
      h.service.adminCreatePoint(INPUT, ACTOR),
    ).rejects.toMatchObject({ status: 403, response: DISABLED });
    expectNothingWritten(h);
  });

  it('given a grant committed before the account was disabled > a retry with the same request key replays it', async () => {
    const requestKey = 'grant-cmd-disabled';
    const h = makeService({
      locked: { _id: MEMBER_ID, disabled: true },
      existingLedgerRow: ledgerRow({
        idempotency_key: adminPointLedgerKey({
          userId: MEMBER_ID,
          action: GRANT_ACTION,
          points: 500,
          requestKey,
        }),
      }),
    });

    await expect(
      h.service.adminCreatePoint(INPUT, ACTOR, requestKey),
    ).resolves.toMatchObject({ point_id: 'point-1', duplicate: true });
    expectNothingWritten(h);
  });

  it.each([
    ['disabled: false', { disabled: false }],
    ['disabled missing (an older row)', {}],
  ])(
    'control: given a member who was never disabled (%s) > the points are granted as before',
    async (_label, flag) => {
      const h = makeService({ locked: { _id: MEMBER_ID, ...flag } });

      await expect(
        h.service.adminCreatePoint(INPUT, ACTOR),
      ).resolves.toMatchObject({ point: 500, duplicate: false });
      expect(h.create).toHaveBeenCalledTimes(1);
      expect(h.append).toHaveBeenCalledTimes(1);
    },
  );
});

/**
 * #5862 R-M1: "Give points now" refuses the acting admin's own member
 * account, matched by the admin's sign-in email against the email on the
 * member row the grant locks, after a spent key replays and before the
 * ledger row is written.
 */
describe('adminCreatePoint to the admin own member account (#5862 R-M1)', () => {
  const ADMIN = { ...ACTOR, email: 'ops@example.co' };

  it('given the member row carries the admin email > 403 ADMIN_SELF_CREDIT_REFUSED, and no ledger row, no activity row and no analytics', async () => {
    const h = makeService({
      locked: { _id: MEMBER_ID, email: ' OPS@example.co ' },
    });

    await expect(
      h.service.adminCreatePoint({ ...INPUT, user: MEMBER_ID }, ADMIN),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'ADMIN_SELF_CREDIT_REFUSED' },
    });
    expect(h.create).not.toHaveBeenCalled();
    expect(h.append).not.toHaveBeenCalled();
    expect(h.capture).not.toHaveBeenCalled();
    const [, , options] = h.findOneAndUpdate.mock.calls[0];
    expect((options as { projection?: unknown }).projection).toMatchObject({
      email: 1,
    });
  });

  it('given another member > the points are granted as before', async () => {
    const h = makeService({
      locked: { _id: MEMBER_ID, email: 'member@example.co' },
    });

    await expect(
      h.service.adminCreatePoint(INPUT, ADMIN),
    ).resolves.toMatchObject({ point: 500, duplicate: false });
    expect(h.create).toHaveBeenCalledTimes(1);
    expect(h.append).toHaveBeenCalledTimes(1);
  });

  it('given a grant committed before > a retry with the same request key replays it, before the refusal', async () => {
    const requestKey = 'grant-cmd-own';
    const h = makeService({
      locked: { _id: MEMBER_ID, email: 'ops@example.co' },
      existingLedgerRow: ledgerRow({
        idempotency_key: adminPointLedgerKey({
          userId: MEMBER_ID,
          action: GRANT_ACTION,
          points: 500,
          requestKey,
        }),
      }),
    });

    await expect(
      h.service.adminCreatePoint(INPUT, ADMIN, requestKey),
    ).resolves.toMatchObject({ point_id: 'point-1', duplicate: true });
    expect(h.create).not.toHaveBeenCalled();
  });
});
