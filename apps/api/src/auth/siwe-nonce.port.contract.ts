import { Types } from 'mongoose';

import type {
  SiweNoncePort,
  SiweProofNonceIssue,
  SiweProofNonceSpend,
  SiweSignInNonceSpend,
} from './siwe-nonce.port';

/**
 * #6399 Part 11: what every `SiweNoncePort` adapter keeps. The MongoDB leg
 * (`siwe-nonce.port.contract.mongo.spec.ts`) is the authority; the fake leg
 * runs the same cases in CI. Each miss seeds the one row that a dropped or
 * widened predicate would spend, and checks that nothing was removed. Seeded
 * stamps are in 2099, so the store's five-minute TTL never removes a seed
 * during a run.
 */
export type SiweNonceSeed = Record<string, unknown> & { _id: Types.ObjectId };

export type SiweNonceContractHarness = {
  port(): SiweNoncePort;
  /** A port whose every read and write the store refuses. */
  brokenPort(): SiweNoncePort;
  reset(): Promise<void>;
  seed(rows: readonly SiweNonceSeed[]): Promise<void>;
  /**
   * Stored rows by ascending id, as stored (ids keep their type), without
   * `updatedAt` or `__v`.
   */
  stored(): Promise<Record<string, unknown>[]>;
  /** Matcher for duplicate key errors; defaults to `{ code: 11000 }`. */
  readonly duplicateErrorMatch?: Record<string, unknown>;
  /** Matcher for store errors; defaults to `{ name: 'MongoServerError' }`. */
  readonly storeErrorMatch?: Record<string, unknown>;
  /**
   * False on PostgreSQL, where `0049` models `purpose` as a single nullable
   * text column (`purpose IS NULL` matches both absent and null values).
   */
  readonly supportsMissingFieldVsNull?: boolean;
  /**
   * False on PostgreSQL, where `0049` stores `user_id` as `text CHECK (24-hex)`
   * without a BSON `user_id_kind` discriminator.
   */
  readonly supportsTextUserId?: boolean;
};

const STAMP = new Date('2099-01-01T00:00:00.000Z');
const at = (offset: number) => new Date(STAMP.getTime() + offset);
const WALLET = '0x' + '1a'.repeat(20);
const OTHER_WALLET = '0x' + '2b'.repeat(20);
/** The same wallet with its hex digits in upper case. */
const WALLET_UPPER = '0x' + '1A'.repeat(20);
const MEMBER = '639911b00000000000000001';
const OTHER_MEMBER = '639911b00000000000000002';
const NONCE = 'f'.repeat(32);
const TARGET = new Types.ObjectId('639911b00000000000000120');

/** Nonces with other values; a spend without the nonce filter takes one. */
const DECOYS: SiweNonceSeed[] = [
  {
    _id: new Types.ObjectId('639911b00000000000000110'),
    nonce: '0'.repeat(32),
    address: WALLET,
    createdAt: STAMP,
  },
  {
    _id: new Types.ObjectId('639911b00000000000000130'),
    nonce: '9'.repeat(32),
    address: WALLET,
    user_id: new Types.ObjectId(MEMBER),
    purpose: 'phone_add',
    createdAt: STAMP,
  },
];

/** A row; `undefined` in `fields` leaves that field out. */
function row(
  base: Record<string, unknown>,
  fields: Record<string, unknown>,
): SiweNonceSeed {
  const all: Record<string, unknown> = { _id: TARGET, ...base, ...fields };
  for (const key of Object.keys(all)) {
    if (all[key] === undefined) delete all[key];
  }
  return all as SiweNonceSeed;
}

const signInNonce = (fields: Record<string, unknown> = {}) =>
  row({ nonce: NONCE, address: WALLET, createdAt: STAMP }, fields);

const proofNonce = (fields: Record<string, unknown> = {}) =>
  row(
    {
      nonce: NONCE,
      address: WALLET,
      user_id: new Types.ObjectId(MEMBER),
      purpose: 'phone_add',
      createdAt: STAMP,
    },
    fields,
  );

const SIGN_IN_SPEND: SiweSignInNonceSpend = {
  nonce: NONCE,
  address: WALLET,
  notBefore: STAMP,
};

const PROOF_SPEND: SiweProofNonceSpend = {
  nonce: NONCE,
  address: WALLET,
  userId: MEMBER,
  purpose: 'phone_add',
  notBefore: STAMP,
};

const PROOF_ISSUE: SiweProofNonceIssue = {
  nonce: NONCE,
  address: WALLET,
  userId: MEMBER,
  purpose: 'social_link',
};

export function describeSiweNoncePortContract(
  name: string,
  harness: SiweNonceContractHarness,
): void {
  describe(`SiweNoncePort (${name})`, () => {
    const seed = async (...rows: SiweNonceSeed[]) => {
      await harness.seed([DECOYS[0], ...rows, DECOYS[1]]);
    };
    const unchanged = async (...rows: SiweNonceSeed[]) => {
      expect(await harness.stored()).toStrictEqual([
        DECOYS[0],
        ...rows,
        DECOYS[1],
      ]);
    };
    const added = async () => {
      const rows = await harness.stored();
      expect(rows).toHaveLength(3);
      return rows.find(
        (stored) =>
          !DECOYS.some((decoy) => decoy._id.equals(stored._id as never)),
      )!;
    };

    beforeEach(async () => {
      await harness.reset();
    });

    describe('issueSignIn', () => {
      it('stores the nonce for the wallet with no member and no purpose', async () => {
        await seed();
        expect(
          await harness.port().issueSignIn({ address: WALLET, nonce: NONCE }),
        ).toBeUndefined();
        expect(await added()).toStrictEqual({
          _id: expect.any(Types.ObjectId),
          address: WALLET,
          nonce: NONCE,
          createdAt: expect.any(Date),
        });
      });

      it('propagates the refusal of a nonce already stored', async () => {
        await seed(proofNonce());
        await expect(
          harness.port().issueSignIn({ address: OTHER_WALLET, nonce: NONCE }),
        ).rejects.toMatchObject(harness.duplicateErrorMatch ?? { code: 11000 });
        await unchanged(proofNonce());
      });
    });

    describe('issueProof', () => {
      it('stores the nonce for the member as an id, the wallet and the purpose', async () => {
        await seed();
        expect(await harness.port().issueProof(PROOF_ISSUE)).toBeUndefined();
        const stored = await added();
        expect(stored).toStrictEqual({
          _id: expect.any(Types.ObjectId),
          nonce: NONCE,
          address: WALLET,
          user_id: new Types.ObjectId(MEMBER),
          purpose: 'social_link',
          createdAt: expect.any(Date),
        });
        // The raw stored type: an id, never its text.
        expect(stored.user_id).toBeInstanceOf(Types.ObjectId);
      });

      it('propagates the refusal of a nonce already stored', async () => {
        await seed(signInNonce());
        await expect(
          harness.port().issueProof(PROOF_ISSUE),
        ).rejects.toMatchObject(harness.duplicateErrorMatch ?? { code: 11000 });
        await unchanged(signInNonce());
      });
    });

    describe('spendSignIn', () => {
      it('removes a sign-in nonce and answers true', async () => {
        await seed(signInNonce());
        expect(await harness.port().spendSignIn(SIGN_IN_SPEND)).toBe(true);
        await unchanged();
      });

      it('spends a nonce once', async () => {
        await seed(signInNonce());
        expect(await harness.port().spendSignIn(SIGN_IN_SPEND)).toBe(true);
        expect(await harness.port().spendSignIn(SIGN_IN_SPEND)).toBe(false);
      });

      it('matches the wallet lower-cased', async () => {
        await seed(signInNonce());
        expect(
          await harness
            .port()
            .spendSignIn({ ...SIGN_IN_SPEND, address: WALLET_UPPER }),
        ).toBe(true);
        await unchanged();
      });

      it('spends a nonce stored exactly at notBefore', async () => {
        await seed(signInNonce({ createdAt: at(0) }));
        expect(
          await harness
            .port()
            .spendSignIn({ ...SIGN_IN_SPEND, notBefore: at(0) }),
        ).toBe(true);
      });

      it.each([
        ['stored before notBefore', { createdAt: at(-1) }],
        ['without a stamp', { createdAt: undefined }],
        ['for another wallet', { address: OTHER_WALLET }],
        ['with another value', { nonce: 'e'.repeat(32) }],
        [
          'minted for a proof',
          { user_id: new Types.ObjectId(MEMBER), purpose: 'phone_add' },
        ],
        ...(harness.supportsMissingFieldVsNull === false
          ? []
          : [['with a null purpose', { purpose: null }] as const]),
      ] as const)('removes nothing for a nonce %s', async (_, fields) => {
        const stored = signInNonce(fields);
        await seed(stored);
        expect(await harness.port().spendSignIn(SIGN_IN_SPEND)).toBe(false);
        await unchanged(stored);
      });

      it('answers true for exactly one of concurrent spends', async () => {
        await seed(signInNonce());
        const answers = await Promise.all(
          Array.from({ length: 8 }, () =>
            harness.port().spendSignIn(SIGN_IN_SPEND),
          ),
        );
        expect(answers.filter(Boolean)).toHaveLength(1);
        await unchanged();
      });
    });

    describe('spendProof', () => {
      it('removes the proof nonce and answers true', async () => {
        await seed(proofNonce());
        expect(await harness.port().spendProof(PROOF_SPEND)).toBe(true);
        await unchanged();
      });

      it('spends a nonce once', async () => {
        await seed(proofNonce());
        expect(await harness.port().spendProof(PROOF_SPEND)).toBe(true);
        expect(await harness.port().spendProof(PROOF_SPEND)).toBe(false);
      });

      it('spends a nonce stored exactly at notBefore', async () => {
        await seed(proofNonce({ createdAt: at(0) }));
        expect(
          await harness.port().spendProof({ ...PROOF_SPEND, notBefore: at(0) }),
        ).toBe(true);
      });

      it.each([
        ['stored before notBefore', { createdAt: at(-1) }, {}],
        [
          'of another member',
          { user_id: new Types.ObjectId(OTHER_MEMBER) },
          {},
        ],
        ...(harness.supportsTextUserId === false
          ? []
          : [
              [
                'whose member is stored as text',
                { user_id: MEMBER },
                {},
              ] as const,
            ]),
        ['for another purpose', { purpose: 'social_link' }, {}],
        ['minted for sign-in', { user_id: undefined, purpose: undefined }, {}],
        ['for another wallet', { address: OTHER_WALLET }, {}],
        ['with another value', { nonce: 'e'.repeat(32) }, {}],
        [
          'when the wallet is asked in upper case',
          {},
          { address: WALLET_UPPER },
        ],
      ] as const)(
        'removes nothing for a nonce %s',
        async (_, fields, spend: Partial<SiweProofNonceSpend>) => {
          const stored = proofNonce(fields);
          await seed(stored);
          expect(
            await harness.port().spendProof({ ...PROOF_SPEND, ...spend }),
          ).toBe(false);
          await unchanged(stored);
        },
      );
    });

    describe('store failures', () => {
      const storeError = harness.storeErrorMatch ?? {
        name: 'MongoServerError',
      };

      it('issueSignIn propagates the store error', async () => {
        await expect(
          harness.brokenPort().issueSignIn({ address: WALLET, nonce: NONCE }),
        ).rejects.toMatchObject(storeError);
      });

      it('issueProof propagates the store error', async () => {
        await expect(
          harness.brokenPort().issueProof(PROOF_ISSUE),
        ).rejects.toMatchObject(storeError);
      });

      it('spendSignIn propagates the store error, never false', async () => {
        await expect(
          harness.brokenPort().spendSignIn(SIGN_IN_SPEND),
        ).rejects.toMatchObject(storeError);
      });

      it('spendProof propagates the store error, never false', async () => {
        await expect(
          harness.brokenPort().spendProof(PROOF_SPEND),
        ).rejects.toMatchObject(storeError);
      });
    });
  });
}
