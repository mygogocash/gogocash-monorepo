import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';

import { WalletsService } from './wallets.service';
import { EXTRA_CASHBACK_OFFER_NAME } from './cashback-request-scope';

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
    user_id: '507f1f77bcf86cd799439011',
  };
  const findOneAndUpdate = jest.fn(
    (_filter: Record<string, unknown>, _update: Record<string, unknown>) => ({
      lean: () => ({
        exec: async () =>
          over.updated === undefined ? defaultUpdated : over.updated,
      }),
    }),
  );
  const findOne = jest.fn((_filter: Record<string, unknown>) => ({
    select: () => ({
      session: () => ({
        lean: () => ({ exec: async () => over.existing ?? null }),
      }),
      lean: () => ({ exec: async () => over.existing ?? null }),
    }),
    session: () => ({
      lean: () => ({
        exec: async () =>
          over.updated === undefined ? defaultUpdated : over.updated,
      }),
    }),
    lean: () => ({
      exec: async () =>
        over.updated === undefined ? defaultUpdated : over.updated,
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
  stub['conversionModel'] = { findOneAndUpdate, findOne, countDocuments };
  stub['userModel'] = {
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
    startSession: async () => ({ withTransaction, endSession }),
  };

  return {
    service,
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
