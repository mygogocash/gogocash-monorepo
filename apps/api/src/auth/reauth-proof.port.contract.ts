import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { ReauthProofPort, ReauthProofSpend } from './reauth-proof.port';

/**
 * #6399 Part 5: what every `ReauthProofPort` adapter keeps. The MongoDB leg
 * (`reauth-proof.port.contract.mongo.spec.ts`) is the authority; the fake leg
 * runs the same cases in CI. Each refusal case seeds the one row that a
 * dropped predicate would spend, and checks that nothing was written.
 */
export type ReauthProofSeed = Record<string, unknown> & {
  _id: Types.ObjectId;
};

export type ReauthProofContractHarness = {
  port(): ReauthProofPort;
  /** A port whose every read and write the store refuses. */
  brokenPort(): ReauthProofPort;
  reset(): Promise<void>;
  seed(rows: readonly ReauthProofSeed[]): Promise<void>;
  /** Stored rows by ascending id, without store timestamps or `__v`. */
  stored(): Promise<Record<string, unknown>[]>;
  /** Matcher for duplicate key errors; defaults to `{ code: 11000 }`. */
  readonly duplicateErrorMatch?: Record<string, unknown>;
  /** Matcher for store errors; defaults to `{ name: 'MongoServerError' }`. */
  readonly storeErrorMatch?: Record<string, unknown>;
  /**
   * False on PostgreSQL, where `0049` marks `status`, `issued_at`, and
   * `expires_at` `NOT NULL`.
   */
  readonly supportsMissingRequiredFields?: boolean;
  /**
   * False on PostgreSQL, where `0049` stores `user_id` as `text CHECK (24-hex)`
   * without a BSON `user_id_kind` discriminator.
   */
  readonly supportsTextUserId?: boolean;
};

const NOW = new Date('2099-01-01T00:00:00.000Z');
const MINUTE = 60_000;
const at = (offset: number) => new Date(NOW.getTime() + offset);
const MEMBER = new Types.ObjectId('639905b00000000000000001');
const OTHER_MEMBER = new Types.ObjectId('639905b00000000000000002');
const TARGET = new Types.ObjectId('639905b00000000000000020');
const LOWER = new Types.ObjectId('639905b00000000000000010');
const HIGHER = new Types.ObjectId('639905b00000000000000030');
const HASH = 'proof-hash-fixture';

/** An issued proof; `undefined` in `fields` leaves that field out. */
function proof(fields: Record<string, unknown> = {}): ReauthProofSeed {
  const all: Record<string, unknown> = {
    _id: TARGET,
    proof_hash: HASH,
    user_id: MEMBER,
    purpose: 'phone_change',
    method: 'phone_code',
    subject_hash: 'subject-hash-fixture',
    status: 'issued',
    issued_at: at(-MINUTE),
    expires_at: at(MINUTE),
    ...fields,
  };
  for (const key of Object.keys(all)) {
    if (all[key] === undefined) delete all[key];
  }
  return all as ReauthProofSeed;
}

/** Proofs with other hashes; a spend without the hash filter takes one. */
const DECOYS = [
  proof({ _id: LOWER, proof_hash: 'proof-hash-lower' }),
  proof({ _id: HIGHER, proof_hash: 'proof-hash-higher' }),
];

const SPEND: ReauthProofSpend = {
  proofHash: HASH,
  userId: MEMBER,
  purpose: 'phone_change',
  now: NOW,
};

const STORE_FIELDS = ['createdAt', 'updatedAt', '__v'];
function portFields(answer: unknown): Record<string, unknown> | null {
  if (answer === null) return null;
  expectPlainRow(answer);
  return Object.fromEntries(
    Object.entries(answer as Record<string, unknown>).filter(
      ([key]) => !STORE_FIELDS.includes(key),
    ),
  );
}

export function describeReauthProofPortContract(
  name: string,
  harness: ReauthProofContractHarness,
): void {
  describe(`ReauthProofPort (${name})`, () => {
    const seed = async (...rows: ReauthProofSeed[]) => {
      await harness.seed([DECOYS[0], ...rows, DECOYS[1]]);
    };
    const unchanged = async (...rows: ReauthProofSeed[]) => {
      expect(await harness.stored()).toStrictEqual([
        DECOYS[0],
        ...rows,
        DECOYS[1],
      ]);
    };

    beforeEach(async () => {
      await harness.reset();
    });

    describe('insertIssued', () => {
      it('stores the proof as issued, hashes only', async () => {
        await seed();
        expect(
          await harness.port().insertIssued({
            proofHash: HASH,
            userId: MEMBER,
            purpose: 'email_change',
            method: 'email_code',
            subjectHash: 'subject-hash-fixture',
            issuedAt: NOW,
            expiresAt: at(10 * MINUTE),
          }),
        ).toBeUndefined();
        const rows = await harness.stored();
        expect(rows).toHaveLength(3);
        expect(rows).toContainEqual(
          proof({
            _id: expect.any(Types.ObjectId),
            purpose: 'email_change',
            method: 'email_code',
            issued_at: NOW,
            expires_at: at(10 * MINUTE),
          }),
        );
      });

      it('propagates the refusal of a proof hash already stored', async () => {
        await seed(proof());
        await expect(
          harness.port().insertIssued({
            proofHash: HASH,
            userId: OTHER_MEMBER,
            purpose: 'phone_add',
            method: 'password',
            subjectHash: 'subject-hash-other',
            issuedAt: NOW,
            expiresAt: at(MINUTE),
          }),
        ).rejects.toMatchObject(harness.duplicateErrorMatch ?? { code: 11000 });
        await unchanged(proof());
      });
    });

    describe('spend', () => {
      it('spends the proof at now and answers it after', async () => {
        await seed(proof());
        const answer = await harness.port().spend(SPEND);
        const spent = proof({ status: 'consumed', consumed_at: NOW });
        expect(portFields(answer)).toStrictEqual(spent);
        await unchanged(spent);
      });

      it('spends a proof once', async () => {
        await seed(proof());
        expect(await harness.port().spend(SPEND)).not.toBeNull();
        expect(await harness.port().spend(SPEND)).toBeNull();
      });

      it('spends a proof issued exactly at issuedAfter', async () => {
        await seed(proof({ issued_at: at(-MINUTE) }));
        const answer = await harness
          .port()
          .spend({ ...SPEND, issuedAfter: at(-MINUTE) });
        expect(answer?.status).toBe('consumed');
      });

      it.each([
        ['an old issue time', { issued_at: at(-60 * MINUTE) }],
        ...(harness.supportsMissingRequiredFields === false
          ? []
          : [['no issue time', { issued_at: undefined }] as const]),
      ] as const)(
        'spends a proof with %s without issuedAfter',
        async (_, fields) => {
          await seed(proof(fields));
          expect(await harness.port().spend(SPEND)).not.toBeNull();
        },
      );

      it.each([
        ['of another member', { user_id: OTHER_MEMBER }, {}],
        ...(harness.supportsTextUserId === false
          ? []
          : [
              [
                'whose member id is stored as text',
                { user_id: String(MEMBER) },
                {},
              ] as const,
            ]),
        ['for another purpose', { purpose: 'email_change' }, {}],
        ['with another hash', { proof_hash: 'proof-hash-target-2' }, {}],
        ['already consumed', { status: 'consumed', consumed_at: at(-1) }, {}],
        ...(harness.supportsMissingRequiredFields === false
          ? []
          : [
              ['without a status', { status: undefined }, {}] as const,
              ['with a null status', { status: null }, {}] as const,
            ]),
        ['expiring at now', { expires_at: NOW }, {}],
        ...(harness.supportsMissingRequiredFields === false
          ? []
          : [['without an expiry', { expires_at: undefined }, {}] as const]),
        [
          'issued before issuedAfter',
          { issued_at: at(-MINUTE - 1) },
          { issuedAfter: at(-MINUTE) },
        ],
        ...(harness.supportsMissingRequiredFields === false
          ? []
          : [
              [
                'without an issue time when issuedAfter is set',
                { issued_at: undefined },
                { issuedAfter: at(-MINUTE) },
              ] as const,
            ]),
      ] as const)(
        'writes nothing to a proof %s',
        async (_, fields, spend: Partial<ReauthProofSpend>) => {
          const stored = proof(fields);
          await seed(stored);
          expect(await harness.port().spend({ ...SPEND, ...spend })).toBeNull();
          await unchanged(stored);
        },
      );

      it('spends one proof once under concurrent calls', async () => {
        await seed(proof());
        const answers = await Promise.all(
          Array.from({ length: 8 }, () => harness.port().spend(SPEND)),
        );
        expect(answers.filter((answer) => answer !== null)).toHaveLength(1);
        await unchanged(proof({ status: 'consumed', consumed_at: NOW }));
      });
    });

    describe('store failures', () => {
      const storeError = harness.storeErrorMatch ?? {
        name: 'MongoServerError',
      };

      it('insertIssued propagates the store error', async () => {
        await expect(
          harness.brokenPort().insertIssued({
            proofHash: HASH,
            userId: MEMBER,
            purpose: 'phone_change',
            method: 'phone_code',
            subjectHash: 'subject-hash-fixture',
            issuedAt: NOW,
            expiresAt: at(MINUTE),
          }),
        ).rejects.toMatchObject(storeError);
      });

      it('spend propagates the store error', async () => {
        await expect(harness.brokenPort().spend(SPEND)).rejects.toMatchObject(
          storeError,
        );
      });
    });
  });
}
