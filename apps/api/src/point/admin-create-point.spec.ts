import { BadRequestException, ConflictException } from '@nestjs/common';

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
  stub['userModel'] = { findById, find };
  stub['pointModel'] = {
    findOne,
    create,
    db: { startSession: async () => ({ withTransaction, endSession }) },
  };
  stub['adminActivity'] = { appendRequired: append };
  stub['analytics'] = { capture };
  // Class field initialisers do not run under Object.create.
  stub['logger'] = { error: jest.fn(), warn: jest.fn(), log: jest.fn() };

  return {
    service,
    findById,
    find,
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

  it('looks the ledger key up with the index-served typed filter, in and after the transaction', async () => {
    // `uniq_point_idempotency_key` is partial on `$type: 'string'`; a bare
    // `{ idempotency_key }` equality cannot use it and scans the whole ledger.
    const harness = makeService({
      create: async () => {
        throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      },
      existingLedgerRow: null,
    });
    const key = adminPointLedgerKey({
      userId: MEMBER_ID,
      action: GRANT_ACTION,
      points: 500,
    });

    await expect(
      harness.service.adminCreatePoint(INPUT, ACTOR),
    ).rejects.toThrow('E11000 duplicate key');
    expect(harness.findOne.mock.calls.map(([filter]) => filter)).toEqual([
      { idempotency_key: { $eq: key, $type: 'string' } },
      { idempotency_key: { $eq: key, $type: 'string' } },
    ]);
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
