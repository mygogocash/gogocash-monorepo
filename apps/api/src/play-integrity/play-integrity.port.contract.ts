import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import {
  PlayIntegrityPort,
  type PlayIntegrityChallengeInsert,
  type PlayIntegrityVerdictInsert,
} from './play-integrity.port';

/**
 * The contract every `PlayIntegrityPort` adapter keeps (#6399 Part 2).
 * The MongoDB adapter runs it now. A Postgres adapter runs the same suite.
 * The TTL indexes are not this contract: they stay on the MongoDB schemas,
 * and a Postgres adapter sweeps expired rows instead.
 *
 * Stored rows are read outside the port. Returned rows are plain objects.
 * No test names a MongoDB error class.
 */
export interface PlayIntegrityContractHarness {
  port(): PlayIntegrityPort;
  reset(): Promise<void>;
  storedChallenges(): Promise<Array<Record<string, unknown>>>;
  storedVerdicts(): Promise<Array<Record<string, unknown>>>;
  brokenPort(): PlayIntegrityPort;
}

const USER = '64b0000000000000000000a1';
const OTHER = '64b0000000000000000000a2';
const NOW = new Date('2026-11-15T05:00:00.000Z');
const EXPIRES = new Date('2026-11-15T05:05:00.000Z');
const LATER = new Date('2026-12-25T05:00:00.000Z');
const HASH = 'ab'.repeat(32);
const OTHER_HASH = 'cd'.repeat(32);

function hex(value: unknown): string {
  if (
    value &&
    typeof value === 'object' &&
    'toHexString' in value &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    return (value as { toHexString(): string }).toHexString();
  }
  return String(value);
}

function challenge(
  overrides: Partial<PlayIntegrityChallengeInsert> = {},
): PlayIntegrityChallengeInsert {
  return {
    nonceHash: HASH,
    userId: USER,
    action: 'withdraw.bank_transfer',
    idempotencyKey: 'bank-key-0001',
    expiresAt: EXPIRES,
    ...overrides,
  };
}

function verdict(
  overrides: Partial<PlayIntegrityVerdictInsert> = {},
): PlayIntegrityVerdictInsert {
  return {
    userId: USER,
    action: 'withdraw.bank_transfer',
    idempotencyKey: 'bank-key-0001',
    mode: 'enforce',
    outcome: 'fail',
    blocked: true,
    reasons: ['DEVICE_INTEGRITY_MISSING'],
    riskSignals: ['LICENSING_UNEVALUATED'],
    remediation: 'GET_INTEGRITY',
    clientErrorCode: -12,
    decodeMs: 412,
    signals: {
      app_recognition: 'PLAY_RECOGNIZED',
      device_labels: ['MEETS_BASIC_INTEGRITY'],
      apps_detected: [],
      location_spoofing: [],
    },
    expiresAt: LATER,
    ...overrides,
  };
}

export function describePlayIntegrityPortContract(
  name: string,
  harness: () => PlayIntegrityContractHarness,
): void {
  describe(`PlayIntegrityPort contract (${name})`, () => {
    let h: PlayIntegrityContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('inserts an issued challenge and keeps the nonce hash, not a nonce', async () => {
      await h.port().insertChallenge(challenge());
      const [row] = await h.storedChallenges();
      expect(row).toEqual(
        expect.objectContaining({
          nonce_hash: HASH,
          action: 'withdraw.bank_transfer',
          idempotency_key: 'bank-key-0001',
          status: 'issued',
          expires_at: EXPIRES,
        }),
      );
      expect(hex(row.user_id)).toBe(USER);
      expect(JSON.stringify(row)).not.toContain('plaintext-nonce');
    });

    it('omits the idempotency key when the caller did not set one', async () => {
      await h
        .port()
        .insertChallenge(
          challenge({ idempotencyKey: undefined, nonceHash: OTHER_HASH }),
        );
      const [row] = await h.storedChallenges();
      expect(row).not.toHaveProperty('idempotency_key');
      expect(row.status).toBe('issued');
    });

    it('throws on a second insert of the same nonce hash and leaves the first row', async () => {
      const port = h.port();
      await port.insertChallenge(challenge());
      await expect(port.insertChallenge(challenge())).rejects.toThrow();
      const rows = await h.storedChallenges();
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe('issued');
    });

    it('throws when the challenge user id is not an ObjectId and stores nothing', async () => {
      await expect(
        h.port().insertChallenge(challenge({ userId: 'not-an-object-id' })),
      ).rejects.toThrow();
      expect(await h.storedChallenges()).toEqual([]);
    });

    it('consumes one matching issued challenge and returns the plain row', async () => {
      const port = h.port();
      await port.insertChallenge(challenge());
      const consumed = await port.consumeIssuedChallenge({
        nonceHash: HASH,
        userId: USER,
        action: 'withdraw.bank_transfer',
        now: NOW,
      });
      expect(consumed?.idempotencyKey).toBe('bank-key-0001');
      expect(consumed?.expiresAt).toEqual(EXPIRES);
      expect(consumed?.createdAt).toBeInstanceOf(Date);
      const [row] = await h.storedChallenges();
      expect(row.status).toBe('consumed');
      expect(row.consumed_at).toEqual(NOW);
    });

    it('returns null when no issued challenge matches, and writes nothing', async () => {
      await h.port().insertChallenge(challenge());
      const missing = await h.port().consumeIssuedChallenge({
        nonceHash: OTHER_HASH,
        userId: USER,
        action: 'withdraw.bank_transfer',
        now: NOW,
      });
      expect(missing).toBeNull();
      const [row] = await h.storedChallenges();
      expect(row.status).toBe('issued');
      expect(row).not.toHaveProperty('consumed_at');
    });

    it('does not consume an expired challenge', async () => {
      await h.port().insertChallenge(challenge());
      const consumed = await h.port().consumeIssuedChallenge({
        nonceHash: HASH,
        userId: USER,
        action: 'withdraw.bank_transfer',
        now: EXPIRES,
      });
      expect(consumed).toBeNull();
      expect((await h.storedChallenges())[0].status).toBe('issued');
    });

    it('does not consume another member or another action', async () => {
      const port = h.port();
      await port.insertChallenge(challenge());
      expect(
        await port.consumeIssuedChallenge({
          nonceHash: HASH,
          userId: OTHER,
          action: 'withdraw.bank_transfer',
          now: NOW,
        }),
      ).toBeNull();
      expect(
        await port.consumeIssuedChallenge({
          nonceHash: HASH,
          userId: USER,
          action: 'withdraw.payout_details',
          now: NOW,
        }),
      ).toBeNull();
      expect((await h.storedChallenges())[0].status).toBe('issued');
    });

    it('a second consume of the same challenge loses', async () => {
      const port = h.port();
      await port.insertChallenge(challenge());
      const input = {
        nonceHash: HASH,
        userId: USER,
        action: 'withdraw.bank_transfer' as const,
        now: NOW,
      };
      expect(await port.consumeIssuedChallenge(input)).not.toBeNull();
      expect(await port.consumeIssuedChallenge(input)).toBeNull();
    });

    it('inserts a verdict with the labels the caller set', async () => {
      await h.port().insertVerdict(verdict());
      const [row] = await h.storedVerdicts();
      expect(hex(row.user_id)).toBe(USER);
      expect(row).toEqual(
        expect.objectContaining({
          action: 'withdraw.bank_transfer',
          idempotency_key: 'bank-key-0001',
          mode: 'enforce',
          outcome: 'fail',
          blocked: true,
          reasons: ['DEVICE_INTEGRITY_MISSING'],
          risk_signals: ['LICENSING_UNEVALUATED'],
          remediation: 'GET_INTEGRITY',
          client_error_code: -12,
          decode_ms: 412,
          expires_at: LATER,
        }),
      );
      expect(row.signals).toEqual(
        expect.objectContaining({
          app_recognition: 'PLAY_RECOGNIZED',
          device_labels: ['MEETS_BASIC_INTEGRITY'],
        }),
      );
    });

    it('omits optional verdict fields the caller did not set', async () => {
      await h.port().insertVerdict(
        verdict({
          idempotencyKey: undefined,
          remediation: undefined,
          clientErrorCode: undefined,
          decodeMs: undefined,
        }),
      );
      const [row] = await h.storedVerdicts();
      expect(row).not.toHaveProperty('idempotency_key');
      expect(row).not.toHaveProperty('remediation');
      expect(row).not.toHaveProperty('client_error_code');
      expect(row).not.toHaveProperty('decode_ms');
    });

    it('throws when the verdict user id is not an ObjectId and stores nothing', async () => {
      await expect(
        h.port().insertVerdict(verdict({ userId: 'not-an-object-id' })),
      ).rejects.toThrow();
      expect(await h.storedVerdicts()).toEqual([]);
    });

    it('lists only that member, as plain rows, with no nonce hash', async () => {
      const port = h.port();
      await port.insertChallenge(challenge());
      await port.insertChallenge(
        challenge({
          nonceHash: OTHER_HASH,
          userId: OTHER,
          action: 'withdraw.create',
          idempotencyKey: undefined,
        }),
      );
      await port.insertVerdict(verdict());
      await port.insertVerdict(
        verdict({
          userId: OTHER,
          action: 'withdraw.create',
          idempotencyKey: undefined,
        }),
      );
      const challenges = await port.findChallengesForMember(USER);
      const verdicts = await port.findVerdictsForMember(USER);
      expect(challenges).toHaveLength(1);
      expect(verdicts).toHaveLength(1);
      expectPlainRow(challenges);
      expectPlainRow(verdicts);
      expect(challenges[0]).toEqual({
        action: 'withdraw.bank_transfer',
        status: 'issued',
        createdAt: expect.any(Date),
        expires_at: EXPIRES,
      });
      expect(challenges[0]).not.toHaveProperty('nonce_hash');
      expect(challenges[0]).not.toHaveProperty('user_id');
      expect(verdicts[0].action).toBe('withdraw.bank_transfer');
      expect(verdicts[0]).not.toHaveProperty('user_id');
      expect(await port.findChallengesForMember(OTHER)).toHaveLength(1);
      expect(
        await port.findChallengesForMember('64b0000000000000000000ff'),
      ).toEqual([]);
      expect(
        await port.findVerdictsForMember('64b0000000000000000000ff'),
      ).toEqual([]);
    });

    it('deletes only that member and answers how many rows went', async () => {
      const port = h.port();
      await port.insertChallenge(challenge());
      await port.insertChallenge(
        challenge({ nonceHash: OTHER_HASH, userId: OTHER }),
      );
      await port.insertVerdict(verdict());
      await port.insertVerdict(
        verdict({ userId: OTHER, action: 'withdraw.create' }),
      );
      await expect(port.deleteChallengesForMember(USER)).resolves.toBe(1);
      await expect(port.deleteVerdictsForMember(USER)).resolves.toBe(1);
      const challenges = await h.storedChallenges();
      const verdicts = await h.storedVerdicts();
      expect(challenges.map((row) => hex(row.user_id))).toEqual([OTHER]);
      expect(verdicts.map((row) => hex(row.user_id))).toEqual([OTHER]);
    });

    it('answers zero when the member has nothing to delete', async () => {
      await expect(h.port().deleteChallengesForMember(USER)).resolves.toBe(0);
      await expect(h.port().deleteVerdictsForMember(USER)).resolves.toBe(0);
    });

    it('throws when the database fails, and does not answer empty', async () => {
      const broken = h.brokenPort();
      await expect(broken.insertChallenge(challenge())).rejects.toThrow();
      await expect(
        broken.consumeIssuedChallenge({
          nonceHash: HASH,
          userId: USER,
          action: 'withdraw.bank_transfer',
          now: NOW,
        }),
      ).rejects.toThrow();
      await expect(broken.insertVerdict(verdict())).rejects.toThrow();
      await expect(broken.findChallengesForMember(USER)).rejects.toThrow();
      await expect(broken.findVerdictsForMember(USER)).rejects.toThrow();
      await expect(broken.deleteChallengesForMember(USER)).rejects.toThrow();
      await expect(broken.deleteVerdictsForMember(USER)).rejects.toThrow();
    });
  });
}
