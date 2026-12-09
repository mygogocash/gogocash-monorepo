import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  MobileAuthHandoffConsume,
  MobileAuthHandoffIssue,
  MobileAuthHandoffPort,
} from './mobile-auth-handoff.port';

/**
 * #6399 Part 11: what every `MobileAuthHandoffPort` adapter keeps. The
 * MongoDB leg (`mobile-auth-handoff.port.contract.mongo.spec.ts`) is the
 * authority; the fake leg runs the same cases in CI. Each miss seeds the one
 * row that a dropped or widened predicate would redeem, and checks that
 * nothing was removed. Seeded stamps are in 2099, so the store's two-minute
 * TTL never removes a seed during a run.
 */
export type MobileAuthHandoffSeed = Record<string, unknown> & {
  _id: Types.ObjectId;
};

export type MobileAuthHandoffContractHarness = {
  port(): MobileAuthHandoffPort;
  /** A port whose every read and write the store refuses. */
  brokenPort(): MobileAuthHandoffPort;
  reset(): Promise<void>;
  seed(rows: readonly MobileAuthHandoffSeed[]): Promise<void>;
  /** Stored rows by ascending id, without `updatedAt` or `__v`. */
  stored(): Promise<Record<string, unknown>[]>;
  /** Matcher for duplicate key errors; defaults to `{ code: 11000 }`. */
  readonly duplicateErrorMatch?: Record<string, unknown>;
  /** Matcher for store errors; defaults to `{ name: 'MongoServerError' }`. */
  readonly storeErrorMatch?: Record<string, unknown>;
};

const STAMP = new Date('2099-01-01T00:00:00.000Z');
const at = (offset: number) => new Date(STAMP.getTime() + offset);
const CODE_HASH = 'a'.repeat(64);
const STATE_HASH = 'b'.repeat(64);
const CHALLENGE = 'C'.repeat(43);
const MEMBER = '639911b00000000000000201';
const SESSION = {
  _id: MEMBER,
  provider: 'google.com',
  email: 'member@example.com',
  username: 'member',
};
const TARGET = new Types.ObjectId('639911b00000000000000220');

const DECOYS: MobileAuthHandoffSeed[] = [
  {
    _id: new Types.ObjectId('639911b00000000000000210'),
    code_hash: '1'.repeat(64),
    state_hash: STATE_HASH,
    code_challenge: CHALLENGE,
    user_id: MEMBER,
    session: { _id: MEMBER, provider: 'firebase' },
    createdAt: STAMP,
  },
  {
    _id: new Types.ObjectId('639911b00000000000000230'),
    code_hash: '9'.repeat(64),
    state_hash: STATE_HASH,
    code_challenge: CHALLENGE,
    user_id: MEMBER,
    session: { _id: MEMBER, provider: 'firebase' },
    createdAt: STAMP,
  },
];

/** A hand-off; `undefined` in `fields` leaves that field out. */
function handoff(fields: Record<string, unknown> = {}): MobileAuthHandoffSeed {
  const all: Record<string, unknown> = {
    _id: TARGET,
    code_hash: CODE_HASH,
    state_hash: STATE_HASH,
    code_challenge: CHALLENGE,
    user_id: MEMBER,
    session: SESSION,
    createdAt: STAMP,
    ...fields,
  };
  for (const key of Object.keys(all)) {
    if (all[key] === undefined) delete all[key];
  }
  return all as MobileAuthHandoffSeed;
}

const ISSUE: MobileAuthHandoffIssue = {
  codeHash: CODE_HASH,
  codeChallenge: CHALLENGE,
  stateHash: STATE_HASH,
  userId: MEMBER,
  session: SESSION,
};

const CONSUME: MobileAuthHandoffConsume = {
  codeHash: CODE_HASH,
  codeChallenge: CHALLENGE,
  stateHash: STATE_HASH,
  notBefore: STAMP,
};

const STORE_FIELDS = ['updatedAt', '__v'];
function portFields(answer: unknown): Record<string, unknown> | null {
  if (answer === null) return null;
  expectPlainRow(answer);
  return Object.fromEntries(
    Object.entries(answer as Record<string, unknown>).filter(
      ([key]) => !STORE_FIELDS.includes(key),
    ),
  );
}

export function describeMobileAuthHandoffPortContract(
  name: string,
  harness: MobileAuthHandoffContractHarness,
): void {
  describe(`MobileAuthHandoffPort (${name})`, () => {
    const seed = async (...rows: MobileAuthHandoffSeed[]) => {
      await harness.seed([DECOYS[0], ...rows, DECOYS[1]]);
    };
    const unchanged = async (...rows: MobileAuthHandoffSeed[]) => {
      expect(await harness.stored()).toStrictEqual([
        DECOYS[0],
        ...rows,
        DECOYS[1],
      ]);
    };

    beforeEach(async () => {
      await harness.reset();
    });

    describe('issue', () => {
      it('stores the hashes, the member as text and every session field', async () => {
        await seed();
        expect(await harness.port().issue(ISSUE)).toBeUndefined();
        const rows = await harness.stored();
        expect(rows).toHaveLength(3);
        expect(rows).toContainEqual({
          _id: expect.any(Types.ObjectId),
          code_hash: CODE_HASH,
          code_challenge: CHALLENGE,
          state_hash: STATE_HASH,
          user_id: MEMBER,
          session: SESSION,
          createdAt: expect.any(Date),
        });
      });

      it('propagates the refusal of a code hash already stored', async () => {
        await seed(handoff());
        await expect(
          harness.port().issue({ ...ISSUE, stateHash: 'c'.repeat(64) }),
        ).rejects.toMatchObject(harness.duplicateErrorMatch ?? { code: 11000 });
        await unchanged(handoff());
      });
    });

    describe('consume', () => {
      it('removes the hand-off and answers the row it removed', async () => {
        await seed(handoff());
        const answer = await harness.port().consume(CONSUME);
        expect(portFields(answer)).toStrictEqual(handoff());
        await unchanged();
      });

      it('redeems a hand-off once', async () => {
        await seed(handoff());
        expect(await harness.port().consume(CONSUME)).not.toBeNull();
        expect(await harness.port().consume(CONSUME)).toBeNull();
      });

      it('redeems a hand-off stored exactly at notBefore', async () => {
        await seed(handoff({ createdAt: at(0) }));
        expect(
          await harness.port().consume({ ...CONSUME, notBefore: at(0) }),
        ).not.toBeNull();
      });

      it.each([
        ['stored before notBefore', { createdAt: at(-1) }],
        ['without a stamp', { createdAt: undefined }],
        ['with another code hash', { code_hash: 'd'.repeat(64) }],
        ['with another code challenge', { code_challenge: 'D'.repeat(43) }],
        ['with another state hash', { state_hash: 'e'.repeat(64) }],
      ])('removes nothing for a hand-off %s', async (_, fields) => {
        const stored = handoff(fields);
        await seed(stored);
        expect(await harness.port().consume(CONSUME)).toBeNull();
        await unchanged(stored);
      });

      it('answers the row to exactly one of concurrent redemptions', async () => {
        await seed(handoff());
        const answers = await Promise.all(
          Array.from({ length: 8 }, () => harness.port().consume(CONSUME)),
        );
        expect(answers.filter((answer) => answer !== null)).toHaveLength(1);
        await unchanged();
      });
    });

    describe('store failures', () => {
      const storeError = harness.storeErrorMatch ?? {
        name: 'MongoServerError',
      };

      it('issue propagates the store error', async () => {
        await expect(harness.brokenPort().issue(ISSUE)).rejects.toMatchObject(
          storeError,
        );
      });

      it('consume propagates the store error, never null', async () => {
        await expect(
          harness.brokenPort().consume(CONSUME),
        ).rejects.toMatchObject(storeError);
      });
    });
  });
}
