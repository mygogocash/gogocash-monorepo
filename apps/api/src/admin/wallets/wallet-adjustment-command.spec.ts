import { ConflictException, HttpException, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Types } from 'mongoose';

import { fakePayoutRecordsDb } from '../../test-support/payout-records-fake-db';
import { MERGED_ACCOUNT_REFUSED_MESSAGE } from 'src/user/merged-account-lock';
import {
  commitWalletAdjustment,
  commitWalletAdjustmentWithOutcome,
} from './wallet-adjustment-command';

/**
 * #3114 S2b: a reward credit's payout record is written in the adjustment's own
 * transaction, through the S2a mapping. A wallet credit without a reward kind
 * (founder decision 2) and a debit get none. The transaction below undoes its
 * writes when its body throws, as Mongo does.
 */

type Row = Record<string, unknown>;
const ENV = 'PAYOUT_RECORD_DUAL_WRITE_ENABLED';
const ACTOR = { id: 'admin-7', label: 'Admin A', role: 'superadmin' };

function harness(
  options: {
    indexes?: 'missing';
    failWrites?: boolean;
    /** Fields of the member row as the in-transaction lock returns it. */
    lockedUser?: Row;
  } = {},
) {
  const userId = new Types.ObjectId();
  const lockedUser: Row = { ...options.lockedUser };
  const adjustments: Row[] = [];
  const activity: Row[] = [];
  const fake = fakePayoutRecordsDb({
    walletadjustments: adjustments,
    ...options,
  });
  const sessions: unknown[] = [];
  const connection = {
    db: fake.db as unknown,
    startSession: jest.fn(async () => {
      const session = {
        withTransaction: async (body: () => Promise<void>) => {
          const sizes = [
            adjustments.length,
            fake.records.length,
            activity.length,
          ];
          try {
            await body();
          } catch (error) {
            adjustments.length = sizes[0];
            fake.records.length = sizes[1];
            activity.length = sizes[2];
            throw error;
          }
        },
        endSession: async () => undefined,
      };
      sessions.push(session);
      return session;
    }),
  };
  const deps = {
    userModel: {
      findOneAndUpdate: jest.fn((filter: Row) => ({
        lean: () => ({
          exec: async () => {
            const row: Row = { _id: userId, ...lockedUser };
            // Mongo's `{ merged_into_user_id: null }` matches no stored pointer.
            const pointer = row.merged_into_user_id;
            if (
              filter.merged_into_user_id === null &&
              pointer !== undefined &&
              pointer !== null
            ) {
              return null;
            }
            return row;
          },
        }),
      })),
      // The read after a lock that matched nothing (`refuseIfMerged`).
      findOne: jest.fn(async () => ({ _id: userId, ...lockedUser })),
    },
    walletAdjustmentModel: {
      findOne: jest.fn((filter: Row) => ({
        session: () => ({
          exec: async () => {
            // `{ user_id: { $in } }`: the replay across a merge (#5862 X1).
            const owners = (filter.user_id as { $in?: unknown[] } | undefined)
              ?.$in;
            const hit = adjustments.find(
              (row) =>
                (owners
                  ? owners.map(String).includes(String(row.user_id))
                  : String(row.user_id) === String(filter.user_id)) &&
                row.idempotency_key === filter.idempotency_key,
            );
            return hit ? { ...hit, toObject: () => ({ ...hit }) } : null;
          },
        }),
      })),
      create: jest.fn(async (docs: Row[]) => {
        const row = {
          _id: new Types.ObjectId(),
          createdAt: new Date('2026-10-29T03:00:00.000Z'),
          ...docs[0],
        };
        adjustments.push(row);
        return [{ ...row, toObject: () => ({ ...row }) }];
      }),
    },
    connection,
    adminActivity: {
      appendRequired: jest.fn(async (row: Row) => {
        activity.push(row);
      }),
    },
  };
  return {
    deps,
    userId: userId.toHexString(),
    adjustments,
    activity,
    fake,
    sessions,
    connection,
    lockedUser,
  };
}

function adjust(
  h: ReturnType<typeof harness>,
  effect: Row = {},
  key = 'key-1',
) {
  return commitWalletAdjustment(h.deps as never, {
    userId: h.userId,
    effect: {
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reason: 'Order not tracked',
      reward_kind: 'prize',
      ...effect,
    } as never,
    actor: ACTOR,
    idempotencyKey: key,
    activity: (adjustmentId) => ({
      actor_type: 'admin',
      actor_id: ACTOR.id,
      actor_label: ACTOR.label,
      action: 'wallet.adjusted',
      entity_type: 'user',
      entity_id: adjustmentId,
      summary: 'test',
      metadata: {},
    }),
  });
}

/** `adjust`'s input, for the outcome form (`created`). */
function adjustInput(h: ReturnType<typeof harness>, key = 'key-1') {
  return {
    userId: h.userId,
    effect: {
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reason: 'Order not tracked',
      reward_kind: 'prize',
    },
    actor: ACTOR,
    idempotencyKey: key,
    activity: (adjustmentId: string) => ({
      actor_type: 'admin',
      actor_id: ACTOR.id,
      actor_label: ACTOR.label,
      action: 'wallet.adjusted',
      entity_type: 'user',
      entity_id: adjustmentId,
      summary: 'test',
      metadata: {},
    }),
  } as never;
}

/** Create Reward's call (#3504 S0): the same credit, refusing a closed account. */
function adjustRefusingClosed(
  h: ReturnType<typeof harness>,
  effect: Row = {},
  key = 'key-1',
) {
  return commitWalletAdjustment(h.deps as never, {
    userId: h.userId,
    effect: {
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reason: 'Order not tracked',
      reward_kind: 'prize',
      ...effect,
    } as never,
    actor: ACTOR,
    idempotencyKey: key,
    refuseClosedAccount: true,
    activity: (adjustmentId) => ({
      actor_type: 'admin',
      actor_id: ACTOR.id,
      actor_label: ACTOR.label,
      action: 'conversion.reward_granted',
      entity_type: 'wallet_adjustment',
      entity_id: adjustmentId,
      summary: 'test',
      metadata: {},
    }),
  });
}

const recordWrites = (h: ReturnType<typeof harness>) =>
  h.fake.calls.filter(
    (call) =>
      call.collection === 'payout_records' && call.method === 'updateOne',
  );

let warn: jest.SpyInstance;
let log: jest.SpyInstance;
const saved = process.env[ENV];
beforeEach(() => {
  warn = jest
    .spyOn(Logger.prototype, 'warn')
    .mockImplementation(() => undefined);
  log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  delete process.env[ENV];
});
afterEach(() => {
  jest.restoreAllMocks();
  if (saved === undefined) delete process.env[ENV];
  else process.env[ENV] = saved;
});

describe('a wallet adjustment and its payout record (#3114 S2b)', () => {
  it('given 1 > a prize credit and its record commit together, in the same session', async () => {
    process.env[ENV] = '1';
    const h = harness();

    await adjust(h);

    expect(h.adjustments).toHaveLength(1);
    expect(h.fake.records).toEqual([
      expect.objectContaining({
        record_type: 'payout_point_cash',
        kind: 'wallet_prize',
        status: 'approved',
        origin_collection: 'walletadjustments',
        origin_id: h.adjustments[0]._id,
      }),
    ]);
    expect(String(h.fake.records[0].amount)).toBe('50');
    expect(recordWrites(h)[0].options?.session).toBe(h.sessions[0]);
  });

  it('given 1 > a compensation gets a wallet_compensation record', async () => {
    process.env[ENV] = '1';
    const h = harness();
    await adjust(h, {
      reward_kind: 'compensation',
      compensation_order: {
        partner: 'involve',
        shop_offer_id: 101,
        shop_name: 'Shop',
        order_number: 'A-1',
        order_number_key: 'a1',
      },
    });
    expect(h.fake.records[0]).toMatchObject({ kind: 'wallet_compensation' });
  });

  it('given 1 and a record write that fails > nothing is committed and the error reaches the caller', async () => {
    process.env[ENV] = '1';
    const h = harness({ failWrites: true });

    await expect(adjust(h)).rejects.toThrow('write failed');

    expect(h.adjustments).toEqual([]);
    expect(h.activity).toEqual([]);
  });

  it('given 1 and a replayed key > no second record write', async () => {
    process.env[ENV] = '1';
    const h = harness();
    await adjust(h);
    await adjust(h);
    expect(h.adjustments).toHaveLength(1);
    expect(recordWrites(h)).toHaveLength(1);
  });

  it('given dry-run > writes no record, and logs the insert it would make after the commit, outside the session', async () => {
    process.env[ENV] = 'dry-run';
    const h = harness();

    await adjust(h);

    expect(h.fake.records).toEqual([]);
    expect(lines(log)).toEqual([
      `payout_record_dual_write (dry-run) would insert origin=walletadjustments id=${String(h.adjustments[0]._id)} record_type=payout_point_cash kind=wallet_prize status=approved`,
    ]);
    expect(
      h.fake.calls.every((call) => call.options?.session === undefined),
    ).toBe(true);
  });

  it('control: given 1 > a debit and a credit without a reward kind get no record (decision 2 stays out)', async () => {
    process.env[ENV] = '1';
    const h = harness();
    await adjust(h, { type: 'debit', reward_kind: undefined }, 'key-debit');
    await adjust(h, { reward_kind: undefined }, 'key-plain');
    expect(h.adjustments).toHaveLength(2);
    expect(h.fake.records).toEqual([]);
    expect(lines(warn)).toEqual([]);
  });

  it('control: given 1 before the first sync apply > the credit commits without a record', async () => {
    process.env[ENV] = '1';
    const h = harness({ indexes: 'missing' });
    await adjust(h);
    expect(h.adjustments).toHaveLength(1);
    expect(h.fake.records).toEqual([]);
    expect(lines(warn)).toContain(
      'payout_record_dual_write_skipped reason=index_missing',
    );
  });

  it('control: given the switch off > the database behind the connection is never read', async () => {
    const h = harness();
    const collection = jest.fn(() => {
      throw new Error('touched');
    });
    h.connection.db = { collection };
    await adjust(h);
    expect(h.adjustments).toHaveLength(1);
    expect(collection).not.toHaveBeenCalled();
  });
});

const lines = (spy: jest.SpyInstance) =>
  spy.mock.calls.map((call) => String(call[0]));

/** Runs a write that must be refused, and returns the HTTP refusal. */
async function refusalOf(run: Promise<unknown>): Promise<HttpException> {
  const outcome = await run.then(
    () => null,
    (error: unknown) => error,
  );
  if (!(outcome instanceof HttpException)) {
    throw new Error(
      outcome === null
        ? 'expected the adjustment to be refused, but it was written'
        : `expected an HTTP refusal, got ${String(outcome)}`,
    );
  }
  return outcome;
}

/**
 * #5124: decision A on #3504, "a frozen wallet is never paid". The writer that
 * both "Add extra cashback" and Create Reward (switch on) use refuses a CREDIT
 * to a frozen wallet and writes nothing. A DEBIT, such as a take-back, still
 * commits on a frozen wallet. The frozen flag is read from the member row this
 * transaction locks, so a freeze that lands between an earlier read and the
 * write is still refused.
 */
describe('a frozen wallet takes no credit (#5124)', () => {
  const FROZEN_CREDIT = {
    code: 'MEMBER_WALLET_FROZEN',
    message:
      "This member's wallet is frozen. Unfreeze it before giving a reward. Nothing was credited.",
  };

  it('given a frozen wallet > a reward credit is refused with a plain message, and nothing is written', async () => {
    process.env[ENV] = '1';
    const h = harness({ lockedUser: { wallet_frozen: true } });

    const refusal = await refusalOf(adjust(h));

    expect(refusal.getStatus()).toBe(403);
    expect(refusal.getResponse()).toEqual(FROZEN_CREDIT);
    expect(h.adjustments).toEqual([]);
    expect(h.activity).toEqual([]);
    expect(h.fake.records).toEqual([]);
    expect(h.deps.walletAdjustmentModel.create).not.toHaveBeenCalled();
  });

  it('given a frozen wallet > a plain credit without a reward kind is refused too', async () => {
    const h = harness({ lockedUser: { wallet_frozen: true } });

    const refusal = await refusalOf(adjust(h, { reward_kind: undefined }));

    expect(refusal.getResponse()).toEqual(FROZEN_CREDIT);
    expect(h.adjustments).toEqual([]);
    expect(h.activity).toEqual([]);
  });

  it('reads the frozen flag from the member row it locks inside the transaction', async () => {
    const h = harness({ lockedUser: { wallet_frozen: true } });

    await refusalOf(adjust(h));

    expect(h.deps.userModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(h.deps.userModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: new Types.ObjectId(h.userId), merged_into_user_id: null },
      { $inc: { withdraw_lock_seq: 1 } },
      expect.objectContaining({ session: h.sessions[0] }),
    );
  });

  it('given a frozen wallet > a debit (a take-back) still commits, with its audit row', async () => {
    const h = harness({ lockedUser: { wallet_frozen: true } });

    await adjust(h, { type: 'debit', reward_kind: undefined }, 'key-debit');

    expect(h.adjustments).toEqual([
      expect.objectContaining({
        type: 'debit',
        amount: 50,
        currency: 'THB',
        idempotency_key: 'key-debit',
      }),
    ]);
    expect(h.activity).toHaveLength(1);
  });

  it('given a credit committed before the freeze > its retry replays that row and writes nothing new', async () => {
    const h = harness();
    const first = await adjust(h);
    h.lockedUser.wallet_frozen = true;

    const retry = await adjust(h);

    expect(String(retry._id)).toBe(String(first._id));
    expect(h.adjustments).toHaveLength(1);
    expect(h.activity).toHaveLength(1);
  });

  // Review LOW-1 on #5137: the caller's own refusal (here, a key already paid
  // as a conversion) wins over the frozen refusal, so a key that already paid
  // is never answered "Nothing was credited".
  it('given a frozen wallet > a refusal from beforeWrite reaches the caller instead of the frozen refusal', async () => {
    const h = harness({ lockedUser: { wallet_frozen: true } });
    const alreadyGranted = new ConflictException({
      code: 'REWARD_KEY_ALREADY_GRANTED_AS_CONVERSION',
      message:
        'This reward was already given as a conversion. Nothing was credited a second time.',
    });
    const beforeWrite = jest.fn(async () => {
      throw alreadyGranted;
    });

    await expect(
      commitWalletAdjustment(h.deps as never, {
        userId: h.userId,
        effect: {
          type: 'credit',
          amount: 50,
          currency: 'THB',
          reason: 'Order not tracked',
          reward_kind: 'prize',
        },
        actor: ACTOR,
        idempotencyKey: 'key-racing',
        beforeWrite,
        activity: () => ({
          actor_type: 'admin',
          actor_id: ACTOR.id,
          actor_label: ACTOR.label,
          action: 'conversion.reward_granted',
          entity_type: 'wallet_adjustment',
          entity_id: 'unused',
          summary: 'test',
          metadata: {},
        }),
      }),
    ).rejects.toBe(alreadyGranted);
    expect(beforeWrite).toHaveBeenCalledTimes(1);
    expect(h.adjustments).toEqual([]);
    expect(h.activity).toEqual([]);
  });

  it.each([false, undefined, null])(
    'control: given wallet_frozen %p > the credit commits as before',
    async (walletFrozen) => {
      const h = harness({ lockedUser: { wallet_frozen: walletFrozen } });

      await adjust(h);

      expect(h.adjustments).toHaveLength(1);
      expect(h.activity).toHaveLength(1);
    },
  );
});

/**
 * #4336 (#5199 review M2): after a merge commits, the closed account's lock
 * matches nothing, so no credit or debit lands on it. A malformed pointer is
 * refused the same way (fails closed).
 */
describe('a merged account takes no adjustment (#4336)', () => {
  it.each([
    ['credit', 'an id', () => new Types.ObjectId()],
    ['debit', 'an id', () => new Types.ObjectId()],
    ['credit', 'a malformed value', () => ''],
  ])(
    'given a %s to an account merged into another (pointer: %s) > 409, and nothing is written',
    async (type, _label, pointer) => {
      const h = harness({ lockedUser: { merged_into_user_id: pointer() } });

      const refusal = await refusalOf(
        adjust(h, {
          type,
          reward_kind: type === 'credit' ? 'prize' : undefined,
        }),
      );

      expect(refusal).toEqual(
        new ConflictException(MERGED_ACCOUNT_REFUSED_MESSAGE),
      );
      // #4336 review round 3 MR3-5: the one refusal contract, through the
      // real lock path (the lock filter, then refuseIfMerged).
      expect(refusal.getStatus()).toBe(409);
      expect(refusal.getResponse()).toEqual({
        code: 'MEMBER_ACCOUNT_MERGED',
        message: MERGED_ACCOUNT_REFUSED_MESSAGE,
      });
      expect(h.adjustments).toEqual([]);
      expect(h.activity).toEqual([]);
      expect(h.deps.userModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: new Types.ObjectId(h.userId), merged_into_user_id: null },
        { $inc: { withdraw_lock_seq: 1 } },
        expect.objectContaining({ session: h.sessions[0] }),
      );
    },
  );

  it('#5862 X1 (#5384): given a credit paid before the merge moved it to the kept account > its retry replays that row, before the merged 409', async () => {
    const h = harness();
    const first = await commitWalletAdjustmentWithOutcome(
      h.deps as never,
      adjustInput(h),
    );
    // The merge: the row moves to the kept account, the pointer is written.
    const kept = new Types.ObjectId();
    h.adjustments[0].user_id = kept;
    h.lockedUser.merged_into_user_id = kept;

    const retry = await commitWalletAdjustmentWithOutcome(
      h.deps as never,
      adjustInput(h),
    );

    expect(retry.created).toBe(false);
    expect(String(retry.adjustment._id)).toBe(String(first.adjustment._id));
    expect(h.adjustments).toHaveLength(1);
    expect(h.activity).toHaveLength(1);
  });

  it('#5862 X1: the same key with another amount after the merge > still the merged 409 (not a replay), nothing written', async () => {
    const h = harness();
    await adjust(h);
    const kept = new Types.ObjectId();
    h.adjustments[0].user_id = kept;
    h.lockedUser.merged_into_user_id = kept;

    const refusal = await refusalOf(adjust(h, { amount: 51 }));

    expect(refusal.getResponse()).toEqual({
      code: 'MEMBER_ACCOUNT_MERGED',
      message: MERGED_ACCOUNT_REFUSED_MESSAGE,
    });
    expect(h.adjustments).toHaveLength(1);
  });

  it('control: a member that does not exist is still the 404, not the merged refusal', async () => {
    const h = harness();
    h.deps.userModel.findOneAndUpdate.mockImplementation(() => ({
      lean: () => ({ exec: async () => null }),
    }));
    h.deps.userModel.findOne.mockImplementation(async () => null as never);

    const refusal = await refusalOf(adjust(h));

    expect(refusal.getStatus()).toBe(404);
    expect(h.adjustments).toEqual([]);
  });
});

/**
 * #3504 S0: with `refuseClosedAccount` (Create Reward), a CREDIT to a closed
 * account (#5124's rule) is refused from the locked row, after the replay
 * check and before the frozen check. Without it (the writer default)
 * nothing changes. A debit still commits.
 */
describe('a closed account takes no Create Reward credit (#3504 S0)', () => {
  const CLOSED_CREDIT = {
    code: 'MEMBER_ACCOUNT_CLOSED',
    message:
      "This member's account is closed or is being deleted. Nothing was credited.",
  };

  it.each<[string, Row]>([
    ['anonymized', { anonymized_at: new Date('2026-10-30T00:00:00.000Z') }],
    [
      'scheduled for deletion',
      { deletion_scheduled_for: new Date('2026-11-30T00:00:00.000Z') },
    ],
  ])(
    'given refuseClosedAccount and an account %s > 403 MEMBER_ACCOUNT_CLOSED, nothing is written',
    async (_label, closed) => {
      const h = harness({ lockedUser: closed });

      const refusal = await refusalOf(adjustRefusingClosed(h));

      expect(refusal.getStatus()).toBe(403);
      expect(refusal.getResponse()).toEqual(CLOSED_CREDIT);
      expect(h.adjustments).toEqual([]);
      expect(h.activity).toEqual([]);
    },
  );

  it('given refuseClosedAccount, a closed account with a frozen wallet > the closed refusal, checked first', async () => {
    const h = harness({
      lockedUser: {
        anonymized_at: new Date('2026-10-30T00:00:00.000Z'),
        wallet_frozen: true,
      },
    });

    const refusal = await refusalOf(adjustRefusingClosed(h));

    expect(refusal.getResponse()).toEqual(CLOSED_CREDIT);
  });

  it('given refuseClosedAccount, a credit committed before the account closed > its retry replays that row', async () => {
    const h = harness();
    const first = await adjustRefusingClosed(h);
    h.lockedUser.anonymized_at = new Date('2026-10-30T00:00:00.000Z');

    const retry = await adjustRefusingClosed(h);

    expect(String(retry._id)).toBe(String(first._id));
    expect(h.adjustments).toHaveLength(1);
    expect(h.activity).toHaveLength(1);
  });

  it('given refuseClosedAccount, a debit on a closed account still commits', async () => {
    const h = harness({
      lockedUser: { anonymized_at: new Date('2026-10-30T00:00:00.000Z') },
    });

    await adjustRefusingClosed(
      h,
      { type: 'debit', reward_kind: undefined },
      'key-debit',
    );

    expect(h.adjustments).toHaveLength(1);
  });

  it('control: without refuseClosedAccount (the writer default) > a credit to a closed account commits as before', async () => {
    const h = harness({
      lockedUser: { anonymized_at: new Date('2026-10-30T00:00:00.000Z') },
    });

    await adjust(h);

    expect(h.adjustments).toHaveLength(1);
    expect(h.activity).toHaveLength(1);
  });

  it.each([null, undefined])(
    'control: given refuseClosedAccount and deletion_scheduled_for %p > the credit commits',
    async (value) => {
      const h = harness({ lockedUser: { deletion_scheduled_for: value } });

      await adjustRefusingClosed(h);

      expect(h.adjustments).toHaveLength(1);
    },
  );
});

/**
 * #5376 (founder, 3 Nov 2026): every admin credit refuses a disabled account
 * as "Give points now" does (#5325), with MEMBER_ACCOUNT_DISABLED. The writer
 * refuses it when the caller asks (`refuseDisabledAccount`), from the locked
 * row, after the replay check and the closed check and before the frozen
 * check. Asking for it turns the closed check on too. A debit still commits.
 */
describe('a disabled account takes no credit when the caller refuses it (#5376)', () => {
  const DISABLED_CREDIT = {
    code: 'MEMBER_ACCOUNT_DISABLED',
    message:
      "This member's account is disabled, so they cannot sign in. Nothing was credited.",
  };

  function adjustRefusingDisabled(
    h: ReturnType<typeof harness>,
    effect: Row = {},
    key = 'key-1',
    flags: {
      refuseClosedAccount?: boolean;
      refuseDisabledAccount?: boolean;
    } = { refuseClosedAccount: true, refuseDisabledAccount: true },
  ) {
    return commitWalletAdjustment(h.deps as never, {
      userId: h.userId,
      effect: {
        type: 'credit',
        amount: 50,
        currency: 'THB',
        reason: 'Order not tracked',
        reward_kind: 'prize',
        ...effect,
      } as never,
      actor: ACTOR,
      idempotencyKey: key,
      ...flags,
      activity: (adjustmentId) => ({
        actor_type: 'admin',
        actor_id: ACTOR.id,
        actor_label: ACTOR.label,
        action: 'wallet.adjusted',
        entity_type: 'user',
        entity_id: adjustmentId,
        summary: 'test',
        metadata: {},
      }),
    });
  }

  it('given refuseDisabledAccount and a disabled account > 403 MEMBER_ACCOUNT_DISABLED, nothing is written', async () => {
    const h = harness({ lockedUser: { disabled: true } });

    const refusal = await refusalOf(adjustRefusingDisabled(h));

    expect(refusal.getStatus()).toBe(403);
    expect(refusal.getResponse()).toEqual(DISABLED_CREDIT);
    expect(h.adjustments).toEqual([]);
    expect(h.activity).toEqual([]);
  });

  it('given an anonymized account, which is also disabled > the closed refusal, checked first', async () => {
    const h = harness({
      lockedUser: {
        anonymized_at: new Date('2026-10-30T00:00:00.000Z'),
        disabled: true,
      },
    });

    const refusal = await refusalOf(adjustRefusingDisabled(h));

    expect(refusal.getResponse()).toMatchObject({
      code: 'MEMBER_ACCOUNT_CLOSED',
    });
  });

  it.each<[string, Row]>([
    [
      'anonymized (anonymizing also disables)',
      { anonymized_at: new Date('2026-10-30T00:00:00.000Z'), disabled: true },
    ],
    [
      'scheduled for deletion',
      { deletion_scheduled_for: new Date('2026-11-30T00:00:00.000Z') },
    ],
  ])(
    'given only refuseDisabledAccount and an account %s > still the closed refusal, nothing is written',
    async (_label, closed) => {
      const h = harness({ lockedUser: closed });

      const refusal = await refusalOf(
        adjustRefusingDisabled(h, {}, 'key-1', { refuseDisabledAccount: true }),
      );

      expect(refusal.getStatus()).toBe(403);
      expect(refusal.getResponse()).toMatchObject({
        code: 'MEMBER_ACCOUNT_CLOSED',
      });
      expect(h.adjustments).toEqual([]);
      expect(h.activity).toEqual([]);
    },
  );

  it('given a disabled account with a frozen wallet > the disabled refusal, checked before frozen', async () => {
    const h = harness({ lockedUser: { disabled: true, wallet_frozen: true } });

    const refusal = await refusalOf(adjustRefusingDisabled(h));

    expect(refusal.getResponse()).toEqual(DISABLED_CREDIT);
  });

  it('given a credit committed before the account was disabled > its retry replays that row', async () => {
    const h = harness();
    const first = await adjustRefusingDisabled(h);
    h.lockedUser.disabled = true;

    const retry = await adjustRefusingDisabled(h);

    expect(String(retry._id)).toBe(String(first._id));
    expect(h.adjustments).toHaveLength(1);
    expect(h.activity).toHaveLength(1);
  });

  it('given a disabled account > a debit (a take-back) still commits', async () => {
    const h = harness({ lockedUser: { disabled: true } });

    await adjustRefusingDisabled(
      h,
      { type: 'debit', reward_kind: undefined },
      'key-debit',
    );

    expect(h.adjustments).toHaveLength(1);
  });

  it.each([false, null, undefined])(
    'control: given refuseDisabledAccount and disabled %p > the credit commits',
    async (value) => {
      const h = harness({ lockedUser: { disabled: value } });

      await adjustRefusingDisabled(h);

      expect(h.adjustments).toHaveLength(1);
    },
  );

  it('control: without refuseDisabledAccount (Create Reward today) > a credit to a disabled account commits as before', async () => {
    const h = harness({ lockedUser: { disabled: true } });

    await adjustRefusingClosed(h);

    expect(h.adjustments).toHaveLength(1);
  });
});

/**
 * #3504 S1: a reward list row puts its pay_at (UTC ms, or null when the row
 * sent none) in the key's effect, so the same key sent with another pay_at is
 * a different reward. Every other write hashes exactly as before.
 */
describe('a reward list row puts pay_at in its key (#3504 S1)', () => {
  const hashOf = (canonical: string) =>
    createHash('sha256').update(canonical).digest('hex');

  it('a credit without pay_at hashes exactly as before, so a single give and Add extra cashback replay as they did', async () => {
    const h = harness();

    await adjust(h);

    expect(h.adjustments[0].idempotency_effect_hash).toBe(
      hashOf(
        '{"amount":50,"currency":"THB","reason":"Order not tracked","reference":null,"reward_kind":"prize","type":"credit"}',
      ),
    );
  });

  it('pay_at null, pay_at set and no pay_at are three different effects', async () => {
    const h = harness();

    await adjust(h, { pay_at: null }, 'key-null');
    await adjust(h, { pay_at: 1762138800000 }, 'key-set');
    await adjust(h, {}, 'key-none');

    expect(h.adjustments[0].idempotency_effect_hash).toBe(
      hashOf(
        '{"amount":50,"currency":"THB","pay_at":null,"reason":"Order not tracked","reference":null,"reward_kind":"prize","type":"credit"}',
      ),
    );
    expect(h.adjustments[1].idempotency_effect_hash).toBe(
      hashOf(
        '{"amount":50,"currency":"THB","pay_at":1762138800000,"reason":"Order not tracked","reference":null,"reward_kind":"prize","type":"credit"}',
      ),
    );
    expect(
      new Set(h.adjustments.map((row) => row.idempotency_effect_hash)).size,
    ).toBe(3);
  });

  it('the same key sent again with another pay_at > 409, nothing written', async () => {
    const h = harness();
    await adjust(h, { pay_at: null }, 'key-pay-at');

    const refusal = await refusalOf(
      adjust(h, { pay_at: 1762138800000 }, 'key-pay-at'),
    );

    expect(refusal).toEqual(
      new ConflictException(
        'This Idempotency-Key is already bound to a different wallet adjustment.',
      ),
    );
    expect(h.adjustments).toHaveLength(1);
  });

  it('commitWalletAdjustmentWithOutcome says created for the first write and not for its replay', async () => {
    const h = harness();
    const input = {
      userId: h.userId,
      effect: {
        type: 'credit' as const,
        amount: 50,
        currency: 'THB' as const,
        reason: 'Order not tracked',
        reward_kind: 'prize' as const,
        pay_at: null,
      },
      actor: ACTOR,
      idempotencyKey: 'key-outcome',
      activity: (adjustmentId: string) => ({
        actor_type: 'admin' as const,
        actor_id: ACTOR.id,
        actor_label: ACTOR.label,
        action: 'conversion.reward_granted',
        entity_type: 'wallet_adjustment',
        entity_id: adjustmentId,
        summary: 'test',
        metadata: {},
      }),
    };

    const first = await commitWalletAdjustmentWithOutcome(
      h.deps as never,
      input,
    );
    const again = await commitWalletAdjustmentWithOutcome(
      h.deps as never,
      input,
    );

    expect(first.created).toBe(true);
    expect(again.created).toBe(false);
    expect(String(again.adjustment._id)).toBe(String(first.adjustment._id));
    expect(h.adjustments).toHaveLength(1);
  });
});

/**
 * #3504 S2 C0 (S1 review INFO-1): the caller may choose the new row's id, so
 * it can tell its own row from one another request committed under the same
 * key. A replay still returns the first row.
 */
describe('a caller-chosen row id (#3504 S2)', () => {
  it('adjustmentId becomes the row _id; a replay returns that first row, never the new id', async () => {
    const h = harness();
    const first = new Types.ObjectId();
    const second = new Types.ObjectId();
    const write = (adjustmentId: Types.ObjectId) =>
      commitWalletAdjustmentWithOutcome(h.deps as never, {
        userId: h.userId,
        effect: {
          type: 'credit',
          amount: 50,
          currency: 'THB',
          reason: 'Order not tracked',
          reward_kind: 'prize',
          pay_at: null,
        },
        actor: ACTOR,
        idempotencyKey: 'key-own-id',
        adjustmentId,
        activity: (id) => ({
          actor_type: 'admin',
          actor_id: ACTOR.id,
          actor_label: ACTOR.label,
          action: 'conversion.reward_granted',
          entity_type: 'wallet_adjustment',
          entity_id: id,
          summary: 'test',
          metadata: {},
        }),
      });

    const written = await write(first);
    const replay = await write(second);

    expect(written.created).toBe(true);
    expect(String(written.adjustment._id)).toBe(String(first));
    expect(replay.created).toBe(false);
    expect(String(replay.adjustment._id)).toBe(String(first));
    expect(h.adjustments).toHaveLength(1);
  });
});

/**
 * #3504 S2: the reward a later payout paid carries the payout's id, its
 * pay_at and whether it paid late (the contract's stored fields). They are
 * stored, never hashed: the key's effect already holds pay_at.
 */
describe('a reward a later payout paid (#3504 S2)', () => {
  const hashOf = (canonical: string) =>
    createHash('sha256').update(canonical).digest('hex');

  it("scheduledPayout stores scheduled_id, pay_at and late on the row, and the hash stays the effect's", async () => {
    const h = harness();
    const scheduledId = new Types.ObjectId();
    const payAt = new Date(1762138800000);

    await commitWalletAdjustmentWithOutcome(h.deps as never, {
      userId: h.userId,
      effect: {
        type: 'credit',
        amount: 50,
        currency: 'THB',
        reason: 'Order not tracked',
        reward_kind: 'prize',
        pay_at: payAt.getTime(),
      },
      actor: ACTOR,
      idempotencyKey: 'key-scheduled',
      scheduledPayout: { scheduled_id: scheduledId, pay_at: payAt, late: true },
      activity: (id) => ({
        actor_type: 'system',
        actor_id: 'system:reward-schedule',
        action: 'conversion.reward_granted',
        entity_type: 'wallet_adjustment',
        entity_id: id,
        summary: 'test',
        metadata: {},
      }),
    });

    expect(h.adjustments).toEqual([
      expect.objectContaining({
        scheduled_id: scheduledId,
        pay_at: payAt,
        late: true,
        idempotency_effect_hash: hashOf(
          '{"amount":50,"currency":"THB","pay_at":1762138800000,"reason":"Order not tracked","reference":null,"reward_kind":"prize","type":"credit"}',
        ),
      }),
    ]);
  });

  it('control: a write without scheduledPayout stores none of the three', async () => {
    const h = harness();

    await adjust(h);

    expect(h.adjustments[0]).not.toHaveProperty('scheduled_id');
    expect(h.adjustments[0]).not.toHaveProperty('pay_at');
    expect(h.adjustments[0]).not.toHaveProperty('late');
  });
});

/**
 * #5862 R-M1: no admin credit goes to the acting admin's own member account,
 * matched by the admin's sign-in email (`requireMoneyApprovalActor`) against
 * the email on the member row the write locks. Every caller of the one
 * writer (Create Reward and its list, "Add extra cashback", a later payout)
 * gets it.
 */
describe('an admin credit to the admin own member account is refused (#5862 R-M1)', () => {
  const ADMIN_EMAIL = 'owner@gogocash.co';
  const OWN = {
    code: 'ADMIN_SELF_CREDIT_REFUSED',
    message:
      'You cannot give money or points to your own member account. Ask another admin to do it. Nothing was credited.',
  };

  function adjustAs(
    h: ReturnType<typeof harness>,
    actor: Row,
    effect: Row = {},
    key = 'key-own',
  ) {
    return commitWalletAdjustment(h.deps as never, {
      userId: h.userId,
      effect: {
        type: 'credit',
        amount: 50,
        currency: 'THB',
        reason: 'Order not tracked',
        reward_kind: 'prize',
        ...effect,
      } as never,
      actor: actor as never,
      idempotencyKey: key,
      activity: (adjustmentId) => ({
        actor_type: 'admin',
        actor_id: ACTOR.id,
        actor_label: ACTOR.label,
        action: 'wallet.adjusted',
        entity_type: 'user',
        entity_id: adjustmentId,
        summary: 'test',
        metadata: {},
      }),
    });
  }

  it.each([
    ['the same address', 'owner@gogocash.co'],
    ['another case and spaces', '  Owner@GoGoCash.co '],
    ['a +tag of the same mailbox', 'owner+member@gogocash.co'],
  ])(
    'given the member row has %s > 403 ADMIN_SELF_CREDIT_REFUSED, and no row, no activity and no payout record is written',
    async (_label, memberEmail) => {
      process.env[ENV] = '1';
      const h = harness({ lockedUser: { email: memberEmail } });

      const refusal = await refusalOf(
        adjustAs(h, { ...ACTOR, email: ADMIN_EMAIL }),
      );

      expect(refusal.getStatus()).toBe(403);
      expect(refusal.getResponse()).toEqual(OWN);
      expect(h.adjustments).toEqual([]);
      expect(h.activity).toEqual([]);
      expect(h.fake.records).toEqual([]);
      expect(h.deps.walletAdjustmentModel.create).not.toHaveBeenCalled();
    },
  );

  it('given another member > the credit commits as before, with its audit row', async () => {
    const h = harness({ lockedUser: { email: 'member@example.com' } });

    await adjustAs(h, { ...ACTOR, email: ADMIN_EMAIL });

    expect(h.adjustments).toEqual([
      expect.objectContaining({ type: 'credit', amount: 50 }),
    ]);
    expect(h.activity).toHaveLength(1);
  });

  it.each([
    ['the admin has no email', { ...ACTOR }, 'owner@gogocash.co'],
    ['the admin email is blank', { ...ACTOR, email: '  ' }, ''],
    ['the member has no email', { ...ACTOR, email: ADMIN_EMAIL }, undefined],
  ])(
    'given %s > a blank never matches, so the credit commits',
    async (_label, actor, memberEmail) => {
      const h = harness({ lockedUser: { email: memberEmail } });

      await adjustAs(h, actor);

      expect(h.adjustments).toHaveLength(1);
    },
  );

  it('given the admin own member account > a debit (a take-back) still commits', async () => {
    const h = harness({ lockedUser: { email: ADMIN_EMAIL } });

    await adjustAs(
      h,
      { ...ACTOR, email: ADMIN_EMAIL },
      { type: 'debit', reward_kind: undefined },
      'key-debit',
    );

    expect(h.adjustments).toEqual([expect.objectContaining({ type: 'debit' })]);
  });

  it('given a credit committed before (a spent key) > its retry replays that row, before the refusal', async () => {
    const h = harness({ lockedUser: { email: 'member@example.com' } });
    const first = await adjustAs(h, { ...ACTOR, email: ADMIN_EMAIL });
    h.lockedUser.email = ADMIN_EMAIL;

    const retry = await adjustAs(h, { ...ACTOR, email: ADMIN_EMAIL });

    expect(String(retry._id)).toBe(String(first._id));
    expect(h.adjustments).toHaveLength(1);
  });
});

describe('commitWalletAdjustmentWithOutcome NoSQL input guards (#186, #187)', () => {
  it.each([
    ['$-operator object idempotencyKey', { $ne: null }],
    ['prototype-key object idempotencyKey', { __proto__: { admin: true } }],
    ['blank idempotencyKey', '   '],
  ])(
    'rejects %s before starting a session or querying wallet_adjustments',
    async (_label, badKey) => {
      const h = harness();

      await expect(
        commitWalletAdjustmentWithOutcome(h.deps as never, {
          userId: h.userId,
          effect: {
            type: 'credit',
            amount: 10,
            currency: 'THB',
            reason: 'guard check',
          },
          actor: ACTOR,
          idempotencyKey: badKey as never,
          activity: () => ({
            actor_type: 'admin',
            actor_id: 'admin-1',
            actor_label: 'Admin',
            action: 'wallet.adjusted',
            entity_type: 'user',
            entity_id: 'adj-1',
            summary: 'test',
            metadata: {},
          }),
        }),
      ).rejects.toThrow(/idempotency key/i);

      expect(h.deps.connection.startSession).not.toHaveBeenCalled();
      expect(h.deps.walletAdjustmentModel.findOne).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['$-operator object userId', { $gt: '' }],
    ['non-ObjectId string userId', 'not-an-object-id'],
  ])(
    'rejects %s before starting a session or querying wallet_adjustments',
    async (_label, badUserId) => {
      const h = harness();

      await expect(
        commitWalletAdjustmentWithOutcome(h.deps as never, {
          userId: badUserId as never,
          effect: {
            type: 'credit',
            amount: 10,
            currency: 'THB',
            reason: 'guard check',
          },
          actor: ACTOR,
          idempotencyKey: 'valid-key',
          activity: () => ({
            actor_type: 'admin',
            actor_id: 'admin-1',
            actor_label: 'Admin',
            action: 'wallet.adjusted',
            entity_type: 'user',
            entity_id: 'adj-1',
            summary: 'test',
            metadata: {},
          }),
        }),
      ).rejects.toThrow(/user id/i);

      expect(h.deps.connection.startSession).not.toHaveBeenCalled();
      expect(h.deps.walletAdjustmentModel.findOne).not.toHaveBeenCalled();
    },
  );
});
