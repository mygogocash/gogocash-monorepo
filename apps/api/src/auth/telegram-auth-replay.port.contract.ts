import { Types } from 'mongoose';

import type {
  TelegramAuthReplayPort,
  TelegramAuthReplayRedeem,
} from './telegram-auth-replay.port';

/**
 * #6399 Part 11: what every `TelegramAuthReplayPort` adapter keeps. The
 * MongoDB leg (`telegram-auth-replay.port.contract.mongo.spec.ts`) is the
 * authority; the fake leg runs the same cases in CI. Expiry is the store's
 * own business (a TTL index), so no case depends on the clock.
 */
export type TelegramAuthReplaySeed = Record<string, unknown> & {
  _id: Types.ObjectId;
};

export type TelegramAuthReplayContractHarness = {
  port(): TelegramAuthReplayPort;
  /** A port whose every read and write the store refuses. */
  brokenPort(): TelegramAuthReplayPort;
  /**
   * A port whose store refuses the insert of `DUPLICATE_EXPIRY` as a
   * duplicate key (a unique index on the expiry holds one row with it), as
   * a concurrent redemption that inserted the same digest first does.
   */
  duplicatePort(): Promise<TelegramAuthReplayPort>;
  reset(): Promise<void>;
  seed(rows: readonly TelegramAuthReplaySeed[]): Promise<void>;
  /** Stored rows by ascending id, without store timestamps or `__v`. */
  stored(): Promise<Record<string, unknown>[]>;
  /** Matcher for store errors; defaults to `{ name: 'MongoServerError' }`. */
  readonly storeErrorMatch?: Record<string, unknown>;
};

/** The expiry the duplicate port's store already holds on another row. */
export const DUPLICATE_EXPIRY = new Date('2099-03-03T00:00:00.000Z');

const EXPIRES = new Date('2099-01-01T00:10:00.000Z');
const LATER = new Date('2099-01-01T00:20:00.000Z');
const DIGEST = 'a'.repeat(64);
const TARGET = new Types.ObjectId('639911b00000000000000020');

const DECOYS: TelegramAuthReplaySeed[] = [
  {
    _id: new Types.ObjectId('639911b00000000000000010'),
    signature_digest: 'b'.repeat(64),
    expires_at: EXPIRES,
  },
  {
    _id: new Types.ObjectId('639911b00000000000000030'),
    signature_digest: 'c'.repeat(64),
    expires_at: EXPIRES,
  },
];

const REDEEM: TelegramAuthReplayRedeem = { digest: DIGEST, expiresAt: EXPIRES };

export function describeTelegramAuthReplayPortContract(
  name: string,
  harness: TelegramAuthReplayContractHarness,
): void {
  describe(`TelegramAuthReplayPort (${name})`, () => {
    const seed = async (...rows: TelegramAuthReplaySeed[]) => {
      await harness.seed([DECOYS[0], ...rows, DECOYS[1]]);
    };
    const without_id = (rows: Record<string, unknown>[]) =>
      rows.map(({ _id: _ignored, ...row }) => row);

    beforeEach(async () => {
      await harness.reset();
    });

    describe('redeemOnce', () => {
      it('stores a digest no row holds with its expiry and answers first', async () => {
        await seed();
        expect(await harness.port().redeemOnce(REDEEM)).toBe('first');
        const rows = await harness.stored();
        expect(rows).toHaveLength(3);
        expect(without_id(rows)).toContainEqual({
          signature_digest: DIGEST,
          expires_at: EXPIRES,
        });
      });

      it('answers replayed for a stored digest and keeps its expiry', async () => {
        const stored = {
          _id: TARGET,
          signature_digest: DIGEST,
          expires_at: EXPIRES,
        };
        await seed(stored);
        expect(
          await harness.port().redeemOnce({ digest: DIGEST, expiresAt: LATER }),
        ).toBe('replayed');
        expect(await harness.stored()).toStrictEqual([
          DECOYS[0],
          stored,
          DECOYS[1],
        ]);
      });

      it('answers first then replayed for one digest redeemed twice', async () => {
        await seed();
        expect(await harness.port().redeemOnce(REDEEM)).toBe('first');
        expect(await harness.port().redeemOnce(REDEEM)).toBe('replayed');
        expect(await harness.stored()).toHaveLength(3);
      });

      it('gives each digest its own slot', async () => {
        await seed();
        expect(
          await harness
            .port()
            .redeemOnce({ digest: 'd'.repeat(64), expiresAt: EXPIRES }),
        ).toBe('first');
        expect(await harness.port().redeemOnce(REDEEM)).toBe('first');
        expect(await harness.stored()).toHaveLength(4);
      });

      it('answers first for exactly one of concurrent redemptions', async () => {
        await seed();
        const answers = await Promise.all(
          Array.from({ length: 8 }, () => harness.port().redeemOnce(REDEEM)),
        );
        expect(answers.filter((answer) => answer === 'first')).toHaveLength(1);
        expect(answers.filter((answer) => answer === 'replayed')).toHaveLength(
          7,
        );
        expect(await harness.stored()).toHaveLength(3);
      });

      it('answers replayed when the store refuses the insert as a duplicate key', async () => {
        const port = await harness.duplicatePort();
        expect(
          await port.redeemOnce({
            digest: DIGEST,
            expiresAt: DUPLICATE_EXPIRY,
          }),
        ).toBe('replayed');
      });
    });

    describe('store failures', () => {
      it('redeemOnce propagates the store error, never an answer', async () => {
        await expect(
          harness.brokenPort().redeemOnce(REDEEM),
        ).rejects.toMatchObject(
          harness.storeErrorMatch ?? { name: 'MongoServerError' },
        );
      });
    });
  });
}
