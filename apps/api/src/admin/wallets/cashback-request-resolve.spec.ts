import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { WalletsService } from './wallets.service';
import { EXTRA_CASHBACK_OFFER_NAME } from './cashback-request-scope';

const OWNER_ID = '507f1f77bcf86cd799439011';

/**
 * Unit-level guards on resolving a pending "Extra cashback" request.
 *
 * These pin the safety decisions rather than the plumbing: the offer-name
 * scope that stops this route approving arbitrary affiliate conversions, the
 * conditional pending predicate that is simultaneously the concurrency fence
 * and the retry fence, the ambiguity refusal, and the transactional audit.
 */
function makeService(
  over: {
    updated?: unknown;
    existing?: unknown;
    /** The pending row the approve reads; defaults to `updated`, still pending. */
    pending?: unknown;
    /** The member row the approve locks; `null` when the lock matches nothing. */
    owner?: Record<string, unknown> | null;
    /** Per member id: the row the lock returns for that member. */
    owners?: Record<string, Record<string, unknown> | null>;
    /** The unlocked member read after a lock that matched nothing. */
    ownerRow?: Record<string, unknown> | null;
    pendingMatches?: number;
    append?: (input: unknown, session?: unknown) => Promise<void>;
    withTransaction?: (body: () => Promise<void>) => Promise<void>;
  } = {},
) {
  const append = jest.fn<Promise<void>, [Record<string, unknown>, unknown?]>(
    over.append ?? (async () => undefined),
  );
  const endSession = jest.fn(async () => undefined);
  const withTransaction = jest.fn(
    over.withTransaction ?? (async (body: () => Promise<void>) => body()),
  );

  const defaultUpdated = {
    conversion_id: 4242,
    conversion_status: 'approved',
    offer_name: EXTRA_CASHBACK_OFFER_NAME,
    payout: 125.5,
    currency: 'THB',
    user_id: OWNER_ID,
  };
  const findOneAndUpdate = jest.fn(
    (_filter: Record<string, unknown>, _update: Record<string, unknown>) => ({
      lean: () => ({
        exec: async () =>
          over.updated === undefined ? defaultUpdated : over.updated,
      }),
    }),
  );
  const updatedRow = () =>
    over.updated === undefined ? defaultUpdated : over.updated;
  // The approve's read of the pending row: the row before its update, so
  // still pending. A replay (`updated: null`) finds no pending row.
  const pendingRow = () => {
    if (over.pending !== undefined) return over.pending;
    const row = updatedRow();
    return row === null
      ? null
      : { ...(row as Record<string, unknown>), conversion_status: 'pending' };
  };
  const findOne = jest.fn((filter: Record<string, unknown>) => ({
    select: () => ({
      session: () => ({
        lean: () => ({ exec: async () => over.existing ?? null }),
      }),
      lean: () => ({ exec: async () => over.existing ?? null }),
    }),
    session: () => ({
      lean: () => ({
        exec: async () =>
          filter.conversion_status === 'pending' ? pendingRow() : updatedRow(),
      }),
    }),
    lean: () => ({
      exec: async () => updatedRow(),
    }),
  }));
  // #5602: the pending rows the market check reads when several share the id.
  const find = jest.fn((_filter: Record<string, unknown>) => ({
    session: () => ({
      lean: () => ({
        exec: async () =>
          Array.from({ length: over.pendingMatches ?? 1 }, pendingRow).filter(
            (row) => row !== null,
          ),
      }),
    }),
  }));
  const countDocuments = jest.fn((_filter: Record<string, unknown>) => ({
    session: () => ({ exec: async () => over.pendingMatches ?? 1 }),
    exec: async () => over.pendingMatches ?? 1,
  }));

  // Prototype instance with hand-stubbed collaborators: constructing the real
  // WalletsService would require six models plus WithdrawService to exercise a
  // single conditional update. Indexed writes because the fields are private.
  const service = Object.create(WalletsService.prototype) as WalletsService;
  const stub = service as unknown as Record<string, unknown>;
  stub['conversionModel'] = {
    findOneAndUpdate,
    findOne,
    find,
    countDocuments,
  };
  // #5559: the member lock (`$inc withdraw_lock_seq`) the approve takes, and
  // the merge read a lock that matched nothing makes.
  const lockOwner = jest.fn(
    (
      filter: Record<string, unknown>,
      _update: Record<string, unknown>,
      _options: Record<string, unknown>,
    ) => ({
      lean: () => ({
        exec: async () => {
          const id = String(filter._id);
          if (over.owners && id in over.owners) return over.owners[id];
          return over.owner === undefined
            ? { _id: new Types.ObjectId(id) }
            : over.owner;
        },
      }),
    }),
  );
  const findOwner = jest.fn(async () => over.ownerRow ?? null);
  const session = { withTransaction, endSession };
  stub['userModel'] = {
    findOneAndUpdate: lockOwner,
    findOne: findOwner,
    findById: jest.fn(() => ({
      session: () => ({
        lean: () => ({
          exec: async () => ({ market: 'TH' }),
        }),
      }),
      lean: () => ({
        exec: async () => ({ market: 'TH' }),
      }),
    })),
  };
  stub['adminActivity'] = { appendRequired: append };
  stub['connection'] = {
    startSession: async () => session,
  };

  return {
    service,
    session,
    lockOwner,
    findOwner,
    findOneAndUpdate,
    findOne,
    countDocuments,
    append,
    withTransaction,
    endSession,
    defaultUpdated,
  };
}

const ACTOR = { id: 'admin-1', label: 'ops@example.co' };

describe('resolveCashbackRequest', () => {
  it('rejects a conversion id that is not a usable numeric identity', async () => {
    for (const invalid of ['abc', '', '1.5', 'NaN', '0', '1e400']) {
      const { service, findOneAndUpdate, findOne } = makeService();
      await expect(
        service.resolveCashbackRequest(invalid, { action: 'approve' }, ACTOR),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(findOneAndUpdate).not.toHaveBeenCalled();
      expect(findOne).not.toHaveBeenCalled();
    }
  });

  it('rejects any action other than approve or reject before database work', async () => {
    for (const action of ['paid', '', 'APPROVE ', undefined, null, 1]) {
      const { service, findOneAndUpdate } = makeService();
      await expect(
        service.resolveCashbackRequest('4242', { action } as never, ACTOR),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(findOneAndUpdate).not.toHaveBeenCalled();
    }
  });

  it('APPROVES by flipping pending to approved — the flip IS the credit', async () => {
    const { service, findOneAndUpdate } = makeService();
    const result = await service.resolveCashbackRequest(
      '4242',
      { action: 'approve' },
      ACTOR,
    );

    // checkWithdraw aggregates approved conversions as balance, so no money
    // arithmetic happens here at all: the status transition is the credit.
    const [filter, update] = findOneAndUpdate.mock.calls[0];
    expect(filter).toMatchObject({
      conversion_id: 4242,
      offer_name: EXTRA_CASHBACK_OFFER_NAME,
      conversion_status: 'pending',
    });
    expect(
      ((update as Record<string, unknown>).$set as Record<string, unknown>)
        .conversion_status,
    ).toBe('approved');
    expect(result.conversion_status).toBe('approved');
  });

  it('never touches the stored payout, currency or recipient', async () => {
    const { service, findOneAndUpdate } = makeService();
    await service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR);

    const update = findOneAndUpdate.mock.calls[0][1] as Record<string, unknown>;
    const written = Object.keys(update.$set as Record<string, unknown>);
    for (const immutable of [
      'payout',
      'base_payout',
      'bonus_payout',
      'sale_amount',
      'currency',
      'user_id',
      'aff_sub1',
    ]) {
      expect(written).not.toContain(immutable);
    }
    expect(update.$inc).toBeUndefined();
    expect(update.$mul).toBeUndefined();
  });

  it('REJECTS without crediting and records the operator reason', async () => {
    const { service, findOneAndUpdate } = makeService({
      updated: {
        conversion_id: 4242,
        conversion_status: 'rejected',
        offer_name: EXTRA_CASHBACK_OFFER_NAME,
        payout: 125.5,
        currency: 'THB',
      },
    });
    const result = await service.resolveCashbackRequest(
      '4242',
      { action: 'reject', reason: '  duplicate of ticket 88  ' },
      ACTOR,
    );

    const update = findOneAndUpdate.mock.calls[0][1] as Record<string, unknown>;
    const set = update.$set as Record<string, unknown>;
    expect(set.conversion_status).toBe('rejected');
    expect(set['raw.cashback_request_decision']).toMatchObject({
      action: 'reject',
      reason: 'duplicate of ticket 88',
      admin_actor_id: 'admin-1',
      admin_actor_label: 'ops@example.co',
    });
    expect(result.conversion_status).toBe('rejected');
  });

  it('stamps the approving admin on the row even with no reason given', async () => {
    const { service, findOneAndUpdate } = makeService();
    await service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR);

    const set = (findOneAndUpdate.mock.calls[0][1] as Record<string, unknown>)
      .$set as Record<string, unknown>;
    expect(set['raw.cashback_request_decision']).toMatchObject({
      action: 'approve',
      admin_actor_id: 'admin-1',
      admin_actor_label: 'ops@example.co',
    });
    expect(
      (set['raw.cashback_request_decision'] as Record<string, unknown>).reason,
    ).toBe('');
  });

  it('rejects a reason longer than the audit field allows', async () => {
    const { service, findOneAndUpdate } = makeService();
    await expect(
      service.resolveCashbackRequest(
        '4242',
        { action: 'reject', reason: 'x'.repeat(501) },
        ACTOR,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('REFUSES a conversion that is not an Extra cashback request', async () => {
    // Without the offer-name scope this route is a general-purpose
    // "approve any pending affiliate conversion" button for a superadmin,
    // which mints balance that no operator ever filed a request for.
    const { service, findOneAndUpdate, append } = makeService({
      updated: null,
      existing: {
        conversion_id: 4242,
        conversion_status: 'pending',
        offer_name: 'Starbucks TH',
      },
    });

    await expect(
      service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(append).not.toHaveBeenCalled();
  });

  it('reports the already-resolved status instead of success on a retry', async () => {
    const { service, append } = makeService({
      updated: null,
      existing: {
        conversion_id: 4242,
        conversion_status: 'approved',
        offer_name: EXTRA_CASHBACK_OFFER_NAME,
      },
    });

    // A retried approve must never look like a second credit. The conditional
    // pending predicate matched nothing, so this is a replay, not a mutation.
    await expect(
      service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ conversion_status: 'approved' }),
    });
    expect(append).not.toHaveBeenCalled();
  });

  it('reports a missing conversion as not found, not as a conflict', async () => {
    const { service } = makeService({ updated: null, existing: null });
    await expect(
      service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('REFUSES when one conversion id has several pending cashback rows', async () => {
    // conversion_id is NOT unique after the provider-identity migration, so a
    // findOneAndUpdate would credit an arbitrary one of them. Which amount got
    // approved would be undefined behaviour on a money path.
    const { service, findOneAndUpdate, append } = makeService({
      pendingMatches: 2,
    });

    await expect(
      service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  it('appends a durable activity record inside the crediting transaction', async () => {
    const { service, append, withTransaction } = makeService();
    await service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR);

    expect(withTransaction).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledTimes(1);
    expect(append.mock.calls[0][0]).toMatchObject({
      actor_type: 'admin',
      actor_id: 'admin-1',
      actor_label: 'ops@example.co',
      action: 'wallet.cashback_request_approved',
      entity_type: 'conversion',
    });
    expect(append.mock.calls[0][0].metadata).toMatchObject({
      conversion_id: 4242,
      payout: 125.5,
      currency: 'THB',
    });
    // Same session as the update, so Mongo aborts the credit if the forensic
    // record cannot be written.
    expect(append.mock.calls[0][1]).toBeDefined();
  });

  it('names the reject decision distinctly in the activity log', async () => {
    const { service, append } = makeService({
      updated: {
        conversion_id: 4242,
        conversion_status: 'rejected',
        offer_name: EXTRA_CASHBACK_OFFER_NAME,
        payout: 125.5,
        currency: 'THB',
      },
    });
    await service.resolveCashbackRequest('4242', { action: 'reject' }, ACTOR);

    expect(append.mock.calls[0][0].action).toBe(
      'wallet.cashback_request_rejected',
    );
  });

  it('aborts the credit when required activity persistence fails', async () => {
    const { service } = makeService({
      append: async () => {
        throw new Error('audit unavailable');
      },
    });

    await expect(
      service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR),
    ).rejects.toThrow('audit unavailable');
  });

  it('ends the session even when the transaction throws', async () => {
    const { service, endSession } = makeService({
      withTransaction: async () => {
        throw new Error('transient transaction abort');
      },
    });

    await expect(
      service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR),
    ).rejects.toThrow('transient transaction abort');
    expect(endSession).toHaveBeenCalledTimes(1);
  });
});

/**
 * #5559 (founder decision A, 6 Nov 2026): approving a pending "Extra
 * cashback" request is an admin credit (the approved row counts as balance),
 * so it follows #5376's rule for every admin credit. It locks the member row
 * inside its own transaction and refuses a closed, a disabled and a frozen
 * account, in that order, before the status changes. Reject is unaffected.
 */
describe('resolveCashbackRequest: the member state on approve (#5559)', () => {
  const CLOSED = {
    code: 'MEMBER_ACCOUNT_CLOSED',
    message:
      "This member's account is closed or is being deleted. Nothing was credited.",
  };
  const DISABLED = {
    code: 'MEMBER_ACCOUNT_DISABLED',
    message:
      "This member's account is disabled, so they cannot sign in. Nothing was credited.",
  };
  const FROZEN = {
    code: 'MEMBER_WALLET_FROZEN',
    message:
      "This member's wallet is frozen. Unfreeze it before giving a reward. Nothing was credited.",
  };

  /** The refusal an approve threw, or a failure naming what happened instead. */
  async function refusalOf(run: Promise<unknown>): Promise<HttpException> {
    const outcome = await run.then(
      () => null,
      (error: unknown) => error,
    );
    if (!(outcome instanceof HttpException)) {
      throw new Error(
        outcome === null
          ? 'expected the approve to be refused, but it credited the member'
          : `expected an HTTP refusal, got ${String(outcome)}`,
      );
    }
    return outcome;
  }

  it.each([
    ['anonymized', { anonymized_at: new Date('2026-10-01') }, CLOSED],
    [
      'scheduled for deletion',
      { deletion_scheduled_for: new Date('2026-12-01') },
      CLOSED,
    ],
    ['disabled', { disabled: true }, DISABLED],
    ['frozen', { wallet_frozen: true }, FROZEN],
    // Anonymizing also sets `disabled`, so it must still read as closed.
    [
      'anonymized, disabled and frozen',
      {
        anonymized_at: new Date('2026-10-01'),
        disabled: true,
        wallet_frozen: true,
      },
      CLOSED,
    ],
    ['disabled and frozen', { disabled: true, wallet_frozen: true }, DISABLED],
  ])(
    'a member who is %s > approve answers 403 with its code and writes nothing',
    async (_state, member, expected) => {
      const { service, findOneAndUpdate, append } = makeService({
        owner: { _id: new Types.ObjectId(OWNER_ID), ...member },
      });

      const refusal = await refusalOf(
        service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR),
      );

      expect(refusal.getStatus()).toBe(403);
      expect(refusal.getResponse()).toEqual(expected);
      // No status change and no activity entry.
      expect(findOneAndUpdate).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
    },
  );

  it('approve reads the state from the member row it locks in its own transaction, before the status change', async () => {
    const { service, session, lockOwner, findOneAndUpdate } = makeService();

    await service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR);

    // The lock every other admin credit takes: the per-member
    // withdraw_lock_seq bump, refusing a merged account, in this session.
    expect(lockOwner).toHaveBeenCalledTimes(1);
    const [filter, update, options] = lockOwner.mock.calls[0];
    expect(filter).toEqual({
      _id: new Types.ObjectId(OWNER_ID),
      merged_into_user_id: null,
    });
    expect(update).toEqual({ $inc: { withdraw_lock_seq: 1 } });
    expect(options).toMatchObject({ returnDocument: 'after', session });
    expect(options.projection).toMatchObject({
      wallet_frozen: 1,
      anonymized_at: 1,
      deletion_scheduled_for: 1,
      disabled: 1,
    });
    expect(lockOwner.mock.invocationCallOrder[0]).toBeLessThan(
      findOneAndUpdate.mock.invocationCallOrder[0],
    );
  });

  it('an open member > approve credits as before', async () => {
    const { service, findOneAndUpdate, append } = makeService();

    const result = await service.resolveCashbackRequest(
      '4242',
      { action: 'approve' },
      ACTOR,
    );

    expect(result.conversion_status).toBe('approved');
    expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['closed', { anonymized_at: new Date('2026-10-01'), disabled: true }],
    ['disabled', { disabled: true }],
    ['frozen', { wallet_frozen: true }],
  ])('a member who is %s > reject still works', async (_state, member) => {
    const { service, findOneAndUpdate, append } = makeService({
      owner: { _id: new Types.ObjectId(OWNER_ID), ...member },
      updated: {
        conversion_id: 4242,
        conversion_status: 'rejected',
        offer_name: EXTRA_CASHBACK_OFFER_NAME,
        payout: 125.5,
        currency: 'THB',
        user_id: OWNER_ID,
      },
    });

    const result = await service.resolveCashbackRequest(
      '4242',
      { action: 'reject', reason: 'duplicate' },
      ACTOR,
    );

    expect(result.conversion_status).toBe('rejected');
    expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(append.mock.calls[0][0].action).toBe(
      'wallet.cashback_request_rejected',
    );
  });

  it('a re-approve of a row already approved, on a member closed since > still answers already resolved, as today', async () => {
    const { service, append } = makeService({
      updated: null,
      owner: { _id: new Types.ObjectId(OWNER_ID), anonymized_at: new Date() },
      existing: {
        conversion_id: 4242,
        conversion_status: 'approved',
        offer_name: EXTRA_CASHBACK_OFFER_NAME,
      },
    });

    const refusal = await refusalOf(
      service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR),
    );

    expect(refusal).toBeInstanceOf(ConflictException);
    expect(refusal.getResponse()).toMatchObject({
      conversion_status: 'approved',
    });
    expect(append).not.toHaveBeenCalled();
  });

  it('a member row that does not exist > approve answers 404 with the wallet adjustment words and writes nothing', async () => {
    // The lock matched nothing and the member holds no merge pointer.
    const { service, findOwner, findOneAndUpdate, append } = makeService({
      owner: null,
      ownerRow: null,
    });

    const refusal = await refusalOf(
      service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR),
    );

    expect(refusal).toBeInstanceOf(NotFoundException);
    expect(refusal.message).toBe(`User ${OWNER_ID} not found`);
    expect(findOwner).toHaveBeenCalledTimes(1);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  it('a pending row that names no member > approve answers 404 and writes nothing', async () => {
    const { service, lockOwner, findOneAndUpdate, append } = makeService({
      pending: {
        conversion_id: 4242,
        conversion_status: 'pending',
        offer_name: EXTRA_CASHBACK_OFFER_NAME,
        aff_sub1: 'user_id:guest',
      },
    });

    const refusal = await refusalOf(
      service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR),
    );

    expect(refusal).toBeInstanceOf(NotFoundException);
    expect(lockOwner).not.toHaveBeenCalled();
    expect(findOneAndUpdate).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  it('a merged member > approve answers 409 MEMBER_ACCOUNT_MERGED and writes nothing', async () => {
    const { service, findOneAndUpdate, append } = makeService({
      owner: null,
      ownerRow: {
        _id: new Types.ObjectId(OWNER_ID),
        merged_into_user_id: new Types.ObjectId(),
      },
    });

    const refusal = await refusalOf(
      service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR),
    );

    expect(refusal.getStatus()).toBe(409);
    expect(refusal.getResponse()).toMatchObject({
      code: 'MEMBER_ACCOUNT_MERGED',
    });
    expect(findOneAndUpdate).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  it('a legacy row that names its member only in aff_sub1 > that member is locked and refused when disabled', async () => {
    const legacyOwner = '65a1b2c3d4e5f6a7b8c9d0e1';
    const { service, lockOwner, findOneAndUpdate, append } = makeService({
      pending: {
        conversion_id: 4242,
        conversion_status: 'pending',
        offer_name: EXTRA_CASHBACK_OFFER_NAME,
        aff_sub1: `user_id:${legacyOwner}`,
      },
      owner: { _id: new Types.ObjectId(legacyOwner), disabled: true },
    });

    const refusal = await refusalOf(
      service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR),
    );

    expect(lockOwner.mock.calls[0][0]).toMatchObject({
      _id: new Types.ObjectId(legacyOwner),
    });
    expect(refusal.getResponse()).toEqual(DISABLED);
    expect(findOneAndUpdate).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  describe('a row whose user_id and aff_sub1 name different members', () => {
    // buildApprovedUserConversionsFilter counts such a row toward both
    // members, so approving it would let both withdraw the same payout.
    const OTHER_ID = '65a1b2c3d4e5f6a7b8c9d0e1';
    const CONFLICT = {
      code: 'CASHBACK_REQUEST_OWNER_CONFLICT',
      message:
        'This cashback request names two different members (its user_id and its aff_sub1), so approving it would credit both. Nothing was credited. Reject it, or correct the member on the conversion first.',
    };
    const twoOwners = {
      conversion_id: 4242,
      conversion_status: 'pending',
      offer_name: EXTRA_CASHBACK_OFFER_NAME,
      user_id: new Types.ObjectId(OWNER_ID),
      aff_sub1: `user_id:${OTHER_ID}`,
    };

    it('both members open > approve answers 409 and writes nothing', async () => {
      const { service, lockOwner, findOneAndUpdate, append } = makeService({
        pending: twoOwners,
      });

      const refusal = await refusalOf(
        service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR),
      );

      expect(refusal.getStatus()).toBe(409);
      expect(refusal.getResponse()).toEqual(CONFLICT);
      expect(lockOwner).not.toHaveBeenCalled();
      expect(findOneAndUpdate).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
    });

    it("the aff_sub1 member is disabled > still the 409, refused before any member's state is read", async () => {
      const { service, lockOwner, findOneAndUpdate, append } = makeService({
        pending: twoOwners,
        owners: {
          [OTHER_ID]: { _id: new Types.ObjectId(OTHER_ID), disabled: true },
        },
      });

      const refusal = await refusalOf(
        service.resolveCashbackRequest('4242', { action: 'approve' }, ACTOR),
      );

      expect(refusal.getResponse()).toEqual(CONFLICT);
      expect(lockOwner).not.toHaveBeenCalled();
      expect(findOneAndUpdate).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
    });

    it('the same member in both fields, the tag in capitals > approve locks that member once and credits', async () => {
      const { service, lockOwner, findOneAndUpdate } = makeService({
        pending: {
          ...twoOwners,
          aff_sub1: `user_id:${OWNER_ID.toUpperCase()}`,
        },
      });

      const result = await service.resolveCashbackRequest(
        '4242',
        { action: 'approve' },
        ACTOR,
      );

      expect(result.conversion_status).toBe('approved');
      expect(lockOwner).toHaveBeenCalledTimes(1);
      expect(lockOwner.mock.calls[0][0]).toMatchObject({
        _id: new Types.ObjectId(OWNER_ID),
      });
      expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    });

    it('reject still works', async () => {
      const { service, findOneAndUpdate } = makeService({
        pending: twoOwners,
        updated: { ...twoOwners, conversion_status: 'rejected' },
      });

      const result = await service.resolveCashbackRequest(
        '4242',
        { action: 'reject' },
        ACTOR,
      );

      expect(result.conversion_status).toBe('rejected');
      expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    });
  });
});

/**
 * #5862 R-M1: approving an "Extra cashback" request is an admin credit, so it
 * refuses the acting admin's own member account, read from the member row the
 * approve locks, before the status change. Reject is not a credit.
 */
describe('resolveCashbackRequest: an approve to the admin own member account (#5862 R-M1)', () => {
  const ADMIN = { ...ACTOR, email: 'owner@gogocash.co' };

  it('the pending request is the admin own member account > approve answers 403 ADMIN_SELF_CREDIT_REFUSED, and no status change and no activity row is written', async () => {
    const { service, findOneAndUpdate, append, lockOwner } = makeService({
      owner: {
        _id: new Types.ObjectId(OWNER_ID),
        email: ' Owner@GoGoCash.co ',
      },
    });

    await expect(
      service.resolveCashbackRequest('4242', { action: 'approve' }, ADMIN),
    ).rejects.toMatchObject({
      status: 403,
      response: { code: 'ADMIN_SELF_CREDIT_REFUSED' },
    });

    expect(lockOwner.mock.calls[0][2].projection).toMatchObject({ email: 1 });
    expect(findOneAndUpdate).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  it('another member > approve credits as before', async () => {
    const { service, findOneAndUpdate, append } = makeService({
      owner: { _id: new Types.ObjectId(OWNER_ID), email: 'member@example.com' },
    });

    const result = await service.resolveCashbackRequest(
      '4242',
      { action: 'approve' },
      ADMIN,
    );

    expect(result.conversion_status).toBe('approved');
    expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledTimes(1);
  });

  it('the admin own member account > reject still works', async () => {
    const { service, findOneAndUpdate } = makeService({
      owner: { _id: new Types.ObjectId(OWNER_ID), email: 'owner@gogocash.co' },
      updated: {
        conversion_id: 4242,
        conversion_status: 'rejected',
        offer_name: EXTRA_CASHBACK_OFFER_NAME,
        payout: 125.5,
        currency: 'THB',
        user_id: OWNER_ID,
      },
    });

    const result = await service.resolveCashbackRequest(
      '4242',
      { action: 'reject', reason: 'duplicate' },
      ADMIN,
    );

    expect(result.conversion_status).toBe('rejected');
    expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
  });
});
