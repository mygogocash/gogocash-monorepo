import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { MemberGuardAccountsPort } from './member-guard-accounts.port';

/**
 * #6399 Part 10: what every `MemberGuardAccountsPort` adapter keeps. The
 * MongoDB leg (`member-guard-accounts.port.contract.mongo.spec.ts`) is the
 * authority; the fake leg runs the same cases in CI over the shipped adapter.
 *
 * The seeds hold values the schema would cast differently (`disabled:
 * 'true'`, `session_version: '4'`, a text `merged_into_user_id`), so a read
 * that stops being raw (lean) answers a different row. Every answer is
 * compared whole, so a dropped projection field and an added one both fail.
 * Each read has a decoy that only a dropped or widened predicate would
 * answer.
 */
export type MemberGuardAccountsSeed = Record<string, unknown> & {
  _id: Types.ObjectId;
};

export type MemberGuardAccountsContractHarness = {
  port(): MemberGuardAccountsPort;
  /** A port whose every read the store refuses. */
  brokenPort(): MemberGuardAccountsPort;
  reset(): Promise<void>;
  seed(rows: readonly MemberGuardAccountsSeed[]): Promise<void>;
  brokenErrorMatch?: Record<string, unknown>;
};

const id = (n: number) =>
  new Types.ObjectId(`639910b0${n.toString(16).padStart(16, '0')}`);

const MEMBER = id(1);
const KEPT = id(2);
const DECOY = id(3);
const LINKED = id(4);
const VERIFIED = id(5);
const UNVERIFIED = id(6);
const NO_PROOF = id(7);
const NULL_PROOF = id(8);
const MISSING = id(99);
const REVOKED_AT = new Date('2026-12-05T04:00:00.000Z');

/** A full member row: every projected field, and fields no read projects. */
const member: MemberGuardAccountsSeed = {
  _id: MEMBER,
  email: 'member@example.com',
  email_verified: true,
  username: 'member',
  password: 'not-projected-hash',
  mobile: '+66800000001',
  id_firebase: 'uid-member',
  id_google: 'uid-member-google',
  id_facebook: null,
  id_password: 'uid-member-password',
  retired_password_uids: ['uid-retired'],
  disabled: 'true',
  sessions_revoked_at: REVOKED_AT,
  verified_phone_e164: '+66800000001',
  provider: 'google',
  merged_into_user_id: KEPT.toHexString(),
  anonymized_at: null,
  session_version: '4',
};

/** The kept account: every hop field, with legacy types. */
const kept: MemberGuardAccountsSeed = {
  _id: KEPT,
  email: 'kept@example.com',
  email_verified: true,
  username: 'kept',
  password: 'not-projected-hash',
  id_firebase: 'uid-kept',
  id_password: 'uid-kept-password',
  id_google: 'uid-kept-google',
  id_facebook: 'uid-kept-facebook',
  provider: 'facebook',
  retired_password_uids: [],
  disabled: 'false',
  anonymized_at: REVOKED_AT,
  sessions_revoked_at: '2026-12-05',
  verified_phone_e164: null,
  session_version: 7,
};

/** Holds every login text above in fields no read asks. */
const decoy: MemberGuardAccountsSeed = {
  _id: DECOY,
  email: 'decoy@example.com',
  email_verified: true,
  username: 'uid-member',
  mobile: 'uid-member-google',
  id_firebase: 'uid-decoy',
  provider: 'uid-linked',
  session_version: 1,
};

/** A login linked from Profile: its own `id_firebase` differs. */
const linked: MemberGuardAccountsSeed = {
  _id: LINKED,
  email: 'linked@example.com',
  email_verified: true,
  id_firebase: 'uid-linked-main',
  id_google: 'uid-linked',
  id_facebook: 'uid-linked-facebook',
};

const verifiedEmail: MemberGuardAccountsSeed = {
  _id: VERIFIED,
  email: 'verified@example.com',
  email_verified: true,
  id_firebase: 'uid-verified',
  disabled: false,
};

/** An address nobody proved: `email_verified` false, absent and null. */
const unverifiedEmail: MemberGuardAccountsSeed = {
  _id: UNVERIFIED,
  email: 'unproved@example.com',
  email_verified: false,
  id_firebase: 'uid-unproved',
};
const noProofEmail: MemberGuardAccountsSeed = {
  _id: NO_PROOF,
  email: 'no-proof@example.com',
  id_firebase: 'uid-no-proof',
};
const nullProofEmail: MemberGuardAccountsSeed = {
  _id: NULL_PROOF,
  email: 'null-proof@example.com',
  email_verified: null,
  id_firebase: 'uid-null-proof',
};

const SEEDS = [
  member,
  kept,
  decoy,
  linked,
  verifiedEmail,
  unverifiedEmail,
  noProofEmail,
  nullProofEmail,
];

const LOGIN_FIELDS = [
  'id_firebase',
  'id_google',
  'id_facebook',
  'id_password',
  'retired_password_uids',
  'disabled',
  'sessions_revoked_at',
  'verified_phone_e164',
  'provider',
  'merged_into_user_id',
] as const;
const HOP_FIELDS = [
  'merged_into_user_id',
  'disabled',
  'anonymized_at',
  'sessions_revoked_at',
  'verified_phone_e164',
  'id_firebase',
  'id_password',
  'id_google',
  'id_facebook',
  'provider',
  'retired_password_uids',
] as const;

/** The row with `_id` and only those of `fields` it stores, as stored. */
function pick(
  row: MemberGuardAccountsSeed,
  fields: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = { _id: row._id };
  for (const field of fields) {
    if (field in row) out[field] = row[field];
  }
  return out;
}

function answered(answer: unknown): unknown {
  if (answer !== null) expectPlainRow(answer);
  return answer;
}

export function describeMemberGuardAccountsPortContract(
  name: string,
  harness: MemberGuardAccountsContractHarness,
): void {
  describe(`MemberGuardAccountsPort contract (${name})`, () => {
    beforeEach(async () => {
      await harness.reset();
      await harness.seed(SEEDS);
    });

    describe('readSessionState', () => {
      it('answers the three session fields as stored, nothing else', async () => {
        expect(
          answered(await harness.port().readSessionState(MEMBER.toHexString())),
        ).toStrictEqual(
          pick(member, ['disabled', 'session_version', 'merged_into_user_id']),
        );
      });

      it('leaves a field the row lacks absent', async () => {
        expect(
          answered(await harness.port().readSessionState(LINKED.toHexString())),
        ).toStrictEqual({ _id: LINKED });
      });

      it('reads the id in capitals as the same account', async () => {
        expect(
          answered(
            await harness
              .port()
              .readSessionState(KEPT.toHexString().toUpperCase()),
          ),
        ).toStrictEqual(
          pick(kept, ['disabled', 'session_version', 'merged_into_user_id']),
        );
      });

      it('answers null for an id no account has', async () => {
        expect(
          await harness.port().readSessionState(MISSING.toHexString()),
        ).toBeNull();
      });

      it('rejects a subject that is not an id with a CastError', async () => {
        await expect(
          harness.port().readSessionState('not-an-object-id'),
        ).rejects.toMatchObject({ name: 'CastError', path: '_id' });
      });
    });

    describe('readMergedLoginHop', () => {
      it('answers the eleven hop fields as stored, nothing else', async () => {
        expect(
          answered(await harness.port().readMergedLoginHop(KEPT)),
        ).toStrictEqual(pick(kept, HOP_FIELDS));
      });

      it('answers a hop that is itself merged with its raw pointer', async () => {
        expect(
          answered(await harness.port().readMergedLoginHop(MEMBER)),
        ).toStrictEqual(pick(member, HOP_FIELDS));
      });

      it('answers null for an id no account has', async () => {
        expect(await harness.port().readMergedLoginHop(MISSING)).toBeNull();
      });
    });

    describe('findLoginByUid', () => {
      it('answers the account whose main login is the uid, its login fields as stored', async () => {
        expect(
          answered(await harness.port().findLoginByUid('uid-member', null)),
        ).toStrictEqual(pick(member, LOGIN_FIELDS));
      });

      it('answers the main login with a linked field asked beside it', async () => {
        expect(
          answered(
            await harness.port().findLoginByUid('uid-member', 'id_facebook'),
          ),
        ).toStrictEqual(pick(member, LOGIN_FIELDS));
      });

      it('answers a linked Google login when the field is asked', async () => {
        expect(
          answered(
            await harness.port().findLoginByUid('uid-linked', 'id_google'),
          ),
        ).toStrictEqual(pick(linked, LOGIN_FIELDS));
      });

      it('answers a linked Facebook login when the field is asked', async () => {
        expect(
          answered(
            await harness
              .port()
              .findLoginByUid('uid-linked-facebook', 'id_facebook'),
          ),
        ).toStrictEqual(pick(linked, LOGIN_FIELDS));
      });

      it('answers null for a linked login when no field is asked', async () => {
        expect(
          await harness.port().findLoginByUid('uid-linked', null),
        ).toBeNull();
      });

      it('answers null for a linked login held in the other field', async () => {
        expect(
          await harness.port().findLoginByUid('uid-linked', 'id_facebook'),
        ).toBeNull();
      });

      it('matches the uid exactly, never by case or in another field', async () => {
        const port = harness.port();
        expect(await port.findLoginByUid('UID-MEMBER', null)).toBeNull();
        expect(await port.findLoginByUid('uid-membe', null)).toBeNull();
        expect(
          await port.findLoginByUid('uid-member-password', null),
        ).toBeNull();
        expect(
          await port.findLoginByUid('uid-member-google', 'id_facebook'),
        ).toBeNull();
      });
    });

    describe('findLoginByVerifiedEmail', () => {
      it('answers the account that stores the address verified, its login fields as stored', async () => {
        expect(
          answered(
            await harness
              .port()
              .findLoginByVerifiedEmail('verified@example.com'),
          ),
        ).toStrictEqual(pick(verifiedEmail, LOGIN_FIELDS));
      });

      it('answers a full row with every login field and nothing else', async () => {
        // The member row stores all 10 login fields plus `password` and other
        // fields no read projects, so a dropped login field and an added one
        // both change the answer.
        expect(
          answered(
            await harness.port().findLoginByVerifiedEmail('member@example.com'),
          ),
        ).toStrictEqual(pick(member, LOGIN_FIELDS));
      });

      it('answers null for an address nobody proved: false, absent or null', async () => {
        const port = harness.port();
        expect(
          await port.findLoginByVerifiedEmail('unproved@example.com'),
        ).toBeNull();
        expect(
          await port.findLoginByVerifiedEmail('no-proof@example.com'),
        ).toBeNull();
        expect(
          await port.findLoginByVerifiedEmail('null-proof@example.com'),
        ).toBeNull();
      });

      it('answers null for a verified address in other capitals', async () => {
        expect(
          await harness.port().findLoginByVerifiedEmail('VERIFIED@example.com'),
        ).toBeNull();
      });

      it('answers null for an address no account stores', async () => {
        expect(
          await harness.port().findLoginByVerifiedEmail('nobody@example.com'),
        ).toBeNull();
      });
    });

    describe('store failures', () => {
      // The store's own error, unchanged: never null, never a wrapped error.
      const storeError = () =>
        harness.brokenErrorMatch ?? { name: 'MongoServerError' };

      it('readSessionState propagates the store error', async () => {
        await expect(
          harness.brokenPort().readSessionState(MEMBER.toHexString()),
        ).rejects.toMatchObject(storeError());
      });

      it('readMergedLoginHop propagates the store error', async () => {
        await expect(
          harness.brokenPort().readMergedLoginHop(KEPT),
        ).rejects.toMatchObject(storeError());
      });

      it('findLoginByUid propagates the store error', async () => {
        await expect(
          harness.brokenPort().findLoginByUid('uid-member', 'id_google'),
        ).rejects.toMatchObject(storeError());
      });

      it('findLoginByVerifiedEmail propagates the store error', async () => {
        await expect(
          harness.brokenPort().findLoginByVerifiedEmail('verified@example.com'),
        ).rejects.toMatchObject(storeError());
      });
    });
  });
}
