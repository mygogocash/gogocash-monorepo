import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

import { Types } from 'mongoose';

import { WithdrawBlockedError } from './withdraw-analytics';
import { WithdrawService } from './withdraw.service';

/**
 * #3123 — `runSerializedWithdrawForRail` (contract v0 §7.1 step 9, §7.6): the
 * Solana rail's public door into the private per-member serialized
 * transaction. These pin that it IS that transaction (same lock, same frozen
 * refusal, same session) and that only `withdraw/solana/` calls it.
 */
const USER_ID = new Types.ObjectId().toHexString();

function harness(lockedUser: unknown, frozen = false) {
  const session = {
    withTransaction: jest.fn(async (fn: () => Promise<void>) => {
      await fn();
    }),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
  const userModel = {
    findOneAndUpdate: jest.fn().mockResolvedValue(lockedUser),
    findOne: jest
      .fn()
      .mockResolvedValue(
        frozen
          ? { _id: new Types.ObjectId(USER_ID), wallet_frozen: true }
          : null,
      ),
  };
  const connection = { startSession: jest.fn().mockResolvedValue(session) };
  // Only the two fields runSerializedWithdraw reads; the constructor's other
  // collaborators are irrelevant to the lock and are deliberately absent.
  const service = Object.assign(Object.create(WithdrawService.prototype), {
    connection,
    userModel,
  }) as WithdrawService;
  return { service, session, userModel };
}

describe('WithdrawService.runSerializedWithdrawForRail', () => {
  it('takes the member lock in the session and hands the work that session and the locked user', async () => {
    const lockedUser = { _id: new Types.ObjectId(USER_ID) };
    const { service, session, userModel } = harness(lockedUser);
    const work = jest.fn().mockResolvedValue('done');

    await expect(
      service.runSerializedWithdrawForRail(USER_ID, work),
    ).resolves.toBe('done');

    expect(userModel.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: new Types.ObjectId(USER_ID), wallet_frozen: { $ne: true } },
      { $inc: { withdraw_lock_seq: 1 } },
      { session },
    );
    expect(session.withTransaction).toHaveBeenCalledTimes(1);
    expect(work).toHaveBeenCalledWith(session, lockedUser);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('refuses a frozen member before the work runs, with the existing 403', async () => {
    const { service, session } = harness(null, true);
    const work = jest.fn();

    const refusal = service.runSerializedWithdrawForRail(USER_ID, work);

    await expect(refusal).rejects.toBeInstanceOf(WithdrawBlockedError);
    await expect(refusal).rejects.toMatchObject({
      blockCause: 'wallet_frozen',
      status: 403,
    });
    expect(work).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('propagates a failure from the work, so the transaction aborts, and still ends the session', async () => {
    const { service, session } = harness({ _id: new Types.ObjectId(USER_ID) });
    const failure = new Error('work failed');

    await expect(
      service.runSerializedWithdrawForRail(USER_ID, () =>
        Promise.reject(failure),
      ),
    ).rejects.toBe(failure);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });
});

describe('runSerializedWithdrawForRail callers (contract v0 §7.1 step 9)', () => {
  const SRC_ROOT = resolve(__dirname, '..');
  const SOLANA_DIR = join('withdraw', 'solana') + sep;
  const DEFINITION = join('withdraw', 'withdraw.service.ts');

  function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry === 'dist') continue;
      const fullPath = join(dir, entry);
      if (statSync(fullPath).isDirectory()) out.push(...sourceFiles(fullPath));
      else if (entry.endsWith('.ts') && !entry.endsWith('.spec.ts')) {
        out.push(fullPath);
      }
    }
    return out;
  }

  it('is called only from withdraw/solana/', () => {
    // Guard the guard: a rename would make the caller scan below vacuous.
    expect(readFileSync(join(SRC_ROOT, DEFINITION), 'utf8')).toMatch(
      /\n  runSerializedWithdrawForRail<T>\(/,
    );

    const callers = sourceFiles(SRC_ROOT)
      .filter((file) =>
        /\.runSerializedWithdrawForRail\b/.test(readFileSync(file, 'utf8')),
      )
      .map((file) => relative(SRC_ROOT, file));

    expect(callers.filter((file) => !file.startsWith(SOLANA_DIR))).toEqual([]);
  });
});
