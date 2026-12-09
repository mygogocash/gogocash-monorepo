import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { UserContactOtpPort } from './user-contact-otp.port';

type Row = Record<string, unknown>;

export type UserContactOtpContractSeed = {
  users?: Row[];
  otps?: Row[];
  identities?: Row[];
};

export type UserContactOtpHarness = {
  port(): UserContactOtpPort;
  brokenPort(): UserContactOtpPort;
  reset(): Promise<void>;
  seed(data: UserContactOtpContractSeed): Promise<void>;
  storedUsers(): Promise<Row[]>;
  storedOtps(): Promise<Row[]>;
};

function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(`6405a1${n.toString(16).padStart(18, '0')}`);
}

const MEMBER = oid(1);
const OTHER_MEMBER = oid(2);
const MISSING_MEMBER = oid(3);
const T0 = new Date('2026-11-10T10:00:00.000Z');
const T1 = new Date('2026-11-10T10:10:00.000Z');
const T2 = new Date('2026-11-10T10:30:00.000Z');

function memberDoc(id: Types.ObjectId, extra: Row = {}): Row {
  return {
    _id: id,
    id_firebase: `fb-otp-${id.toHexString().slice(-4)}`,
    market: 'TH',
    email: `member-${id.toHexString().slice(-4)}@example.com`,
    mobile: `08111111${id.toHexString().slice(-2)}`,
    provider: 'password',
    ...extra,
  };
}

export function describeUserContactOtpPortContract(
  name: string,
  createHarness: () => UserContactOtpHarness,
) {
  describe(`UserContactOtpPort contract (${name})`, () => {
    let harness: UserContactOtpHarness;

    beforeEach(async () => {
      harness = createHarness();
      await harness.reset();
    });

    it('findMemberById returns a plain row with contact-save fields and null when absent', async () => {
      await harness.seed({
        users: [
          memberDoc(MEMBER, {
            id_google: 'g-1',
            verified_phone_e164: '+66811111111',
            anonymized_at: null,
          }),
        ],
      });

      const found = await harness.port().findMemberById(MEMBER);
      expect(found).not.toBeNull();
      expectPlainRow(found);
      expect(found).toMatchObject({
        market: 'TH',
        email: memberDoc(MEMBER).email,
        id_google: 'g-1',
        verified_phone_e164: '+66811111111',
        anonymized_at: null,
      });
      expect(await harness.port().findMemberById(MISSING_MEMBER)).toBeNull();
    });

    it('upsertOtpSession inserts and resets attempts/verified, and deleteOtpByHash deletes only matching hash', async () => {
      const port = harness.port();
      await port.upsertOtpSession(
        MEMBER,
        'email',
        'new@example.com',
        'hash-1',
        T1,
      );
      let stored = await harness.storedOtps();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        channel: 'email',
        target: 'new@example.com',
        otpHash: 'hash-1',
        attempts: 0,
        verified: false,
      });

      // Second upsert replaces hash and resets attempts/verified.
      await port.upsertOtpSession(
        MEMBER,
        'email',
        'new@example.com',
        'hash-2',
        T2,
      );
      stored = await harness.storedOtps();
      expect(stored).toHaveLength(1);
      expect(stored[0].otpHash).toBe('hash-2');

      // Deleting stale hash leaves newer hash-2 intact.
      await port.deleteOtpByHash(MEMBER, 'email', 'new@example.com', 'hash-1');
      expect(await harness.storedOtps()).toHaveLength(1);

      await port.deleteOtpByHash(MEMBER, 'email', 'new@example.com', 'hash-2');
      expect(await harness.storedOtps()).toHaveLength(0);
    });

    it('findOtpSession, recordFailedOtpAttempt, markOtpVerified, hasActiveVerifiedProof, and consumeVerifiedProof follow OTP lifecycle', async () => {
      const port = harness.port();
      await port.upsertOtpSession(MEMBER, 'email', 'a@b.co', 'h1', T1);

      const session = await port.findOtpSession(MEMBER, 'email', 'a@b.co');
      expect(session).not.toBeNull();
      expectPlainRow(session);
      expect(session).toMatchObject({
        verified: false,
        otpHash: 'h1',
        attempts: 0,
      });

      await port.recordFailedOtpAttempt(session!);
      let stored = await harness.storedOtps();
      expect(stored[0].attempts).toBe(1);
      expect(stored[0].verified).toBe(false);

      await port.markOtpVerified(session!, 'verified', T2);
      stored = await harness.storedOtps();
      expect(stored[0]).toMatchObject({
        verified: true,
        otpHash: 'verified',
      });

      expect(
        await port.hasActiveVerifiedProof(MEMBER, 'email', 'a@b.co', T1),
      ).toBe(true);
      // Expired at or after T2.
      expect(
        await port.hasActiveVerifiedProof(MEMBER, 'email', 'a@b.co', T2),
      ).toBe(false);

      await port.consumeVerifiedProof(MEMBER, 'email', 'a@b.co');
      expect(await harness.storedOtps()).toHaveLength(0);
    });

    it('isEmailTakenByOther excludes the member themselves and detects another member', async () => {
      await harness.seed({
        users: [
          memberDoc(MEMBER, { email: 'mine@example.com' }),
          memberDoc(OTHER_MEMBER, { email: 'taken@example.com' }),
        ],
      });
      const port = harness.port();

      expect(await port.isEmailTakenByOther('mine@example.com', MEMBER)).toBe(
        false,
      );
      expect(await port.isEmailTakenByOther('taken@example.com', MEMBER)).toBe(
        true,
      );
      expect(await port.isEmailTakenByOther('free@example.com', MEMBER)).toBe(
        false,
      );
    });

    it('listReleasedIdentityProviders returns only unreleased identity rows for the member', async () => {
      await harness.seed({
        identities: [
          {
            _id: oid(10),
            user_id: MEMBER,
            provider: 'minipay',
            subject: '0x1',
            released: false,
          },
          {
            _id: oid(11),
            user_id: MEMBER,
            provider: 'line',
            subject: 'l1',
            released: true,
          },
          {
            _id: oid(12),
            user_id: OTHER_MEMBER,
            provider: 'minipay',
            subject: '0x2',
            released: false,
          },
        ],
      });

      const rows = await harness.port().listReleasedIdentityProviders(MEMBER);
      expect(rows).toHaveLength(1);
      expectPlainRow(rows);
      expect(rows[0].provider).toBe('minipay');
    });

    it('saveMemberContactWithCas enforces CAS filter and maps unique index collision to duplicate', async () => {
      await harness.seed({
        users: [
          memberDoc(MEMBER, { email: 'old@example.com', mobile: '0811111111' }),
          memberDoc(OTHER_MEMBER, { email: 'taken@example.com' }),
        ],
      });
      const port = harness.port();

      expect(
        await port.saveMemberContactWithCas(
          { _id: MEMBER, email: 'wrong@example.com' },
          { $set: { username: 'Ada' } },
        ),
      ).toBe('stale');

      expect(
        await port.saveMemberContactWithCas(
          { _id: MEMBER, email: 'old@example.com' },
          { $set: { email: 'taken@example.com' } },
        ),
      ).toBe('duplicate');

      expect(
        await port.saveMemberContactWithCas(
          { _id: MEMBER, email: 'old@example.com' },
          {
            $set: { email: 'fresh@example.com', email_verified: true },
            $unset: { mobile: '' },
          },
        ),
      ).toBe('saved');

      const users = await harness.storedUsers();
      const updated = users.find((u) =>
        (u._id as Types.ObjectId).equals(MEMBER),
      );
      expect(updated?.email).toBe('fresh@example.com');
      expect(Object.prototype.hasOwnProperty.call(updated, 'mobile')).toBe(
        false,
      );
    });

    it('broken store rejects on every read and write', async () => {
      const broken = harness.brokenPort();
      await expect(broken.findMemberById(MEMBER)).rejects.toThrow();
      await expect(
        broken.upsertOtpSession(MEMBER, 'email', 'a@b.co', 'h', T0),
      ).rejects.toThrow();
      await expect(
        broken.deleteOtpByHash(MEMBER, 'email', 'a@b.co', 'h'),
      ).rejects.toThrow();
      await expect(
        broken.findOtpSession(MEMBER, 'email', 'a@b.co'),
      ).rejects.toThrow();
      await expect(
        broken.hasActiveVerifiedProof(MEMBER, 'email', 'a@b.co', T0),
      ).rejects.toThrow();
      await expect(
        broken.consumeVerifiedProof(MEMBER, 'email', 'a@b.co'),
      ).rejects.toThrow();
      await expect(
        broken.isEmailTakenByOther('a@b.co', MEMBER),
      ).rejects.toThrow();
      await expect(
        broken.listReleasedIdentityProviders(MEMBER),
      ).rejects.toThrow();
      await expect(
        broken.saveMemberContactWithCas(
          { _id: MEMBER },
          { $set: { username: 'x' } },
        ),
      ).rejects.toThrow();
    });
  });
}
