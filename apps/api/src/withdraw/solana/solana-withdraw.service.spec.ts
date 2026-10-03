import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  type KeyObject,
} from 'node:crypto';

import { SEEDED_COUNTRIES } from '@gogocash/contracts';
import { renderConsentMessage } from '@gogocash/solana-cashback';
import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';

import { WithdrawBlockedError } from '../withdraw-analytics';
import { encodeBase58 } from './solana-base58';
import { solanaWithdrawEffectHash } from './solana-command-replay';
import { loadSolanaRailConfig } from './solana-rail-config';
import {
  SOLANA_REQUESTED_ACTION,
  SolanaWithdrawService,
} from './solana-withdraw.service';

/**
 * #2988 — the Solana member routes' service (contract v0 §7.1, §7.4): check
 * order, refusal codes, the replay rule and the reservation transaction,
 * against fakes. The same flows run against a real replica set in
 * `solana-withdraw.mongo.integration.spec.ts`.
 */

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** Contract §4.6: test key n has seed sha256("gogocash contract v0 test key <n>"). */
function testKey(n: number): { privateKey: KeyObject; address: string } {
  const seed = createHash('sha256')
    .update(`gogocash contract v0 test key ${n}`)
    .digest();
  const privateKey = createPrivateKey({
    key: Buffer.concat([
      Buffer.from('302e020100300506032b657004220420', 'hex'),
      seed,
    ]),
    format: 'der',
    type: 'pkcs8',
  });
  const publicDer = createPublicKey(privateKey).export({
    format: 'der',
    type: 'spki',
  });
  return { privateKey, address: encodeBase58(publicDer.subarray(-32)) };
}
const KEY_1 = testKey(1);
const KEY_2 = testKey(2);
const RECIPIENT = KEY_1.address; // HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4

const key = (n: number) => encodeBase58(new Uint8Array(32).fill(n));
const ENV: NodeJS.ProcessEnv = {
  SOLANA_WITHDRAW_ENABLED: 'true',
  SOLANA_CLUSTER: 'devnet',
  SOLANA_PROGRAM_ID: 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje',
  SOLANA_USDC_MINT: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
  SOLANA_CLAIM_AUTHORITY_PUBKEY: key(5),
  SOLANA_FEE_PAYER_PUBKEY: key(6),
  SOLANA_SIWS_DOMAIN: 'app-staging.gogocash.co',
  SOLANA_SIWS_URI: 'https://app-staging.gogocash.co',
  SOLANA_PROGRAM_UPGRADE_AUTHORITY: key(7),
  SOLANA_PROGRAM_DEPLOY_SLOT: '1',
  SOLANA_RPC_URL: 'https://rpc.invalid/secret-key',
  SOLANA_RPC_PROVIDER_LABEL: 'test',
  SOLANA_WITHDRAW_FEE_FLOOR_MINOR: '500',
  SOLANA_WITHDRAW_ATA_FEE_MINOR: '200',
  SOLANA_WITHDRAW_VAULT_LOW_ATOMIC: '0',
  SOLANA_WITHDRAW_FEE_PAYER_MIN_LAMPORTS: '0',
  CRON_ENABLED: 'false',
};
const CONFIG = loadSolanaRailConfig(ENV);

const NOW = Date.parse('2026-10-02T06:20:00.000Z');
const USER = new Types.ObjectId('64f0000000000000004a9011');
const USER_HEX = USER.toHexString();
const FEE_RATE = { fee_withdraw_thb: 10, minimum_withdraw_thb: 0 };

type Row = Record<string, unknown>;

/** A chainable stand-in for a Mongoose query. */
function query<T>(value: T | (() => T)) {
  const resolve = () =>
    Promise.resolve(typeof value === 'function' ? (value as () => T)() : value);
  const q = {
    lean: () => q,
    session: () => q,
    exec: resolve,
    then: (ok: (v: T) => unknown, fail?: (e: unknown) => unknown) =>
      resolve().then(ok, fail),
  };
  return q;
}

interface HarnessOptions {
  railReason?: 'disabled' | 'paused' | 'maintenance' | null;
  entry?: Row | null;
  market?: string;
  memberBinding?: Row | null;
  recipientBinding?: Row | null;
  chainState?: Row;
  senderFresh?: boolean;
  fx?: unknown;
  balanceThb?: number;
  feeRate?: Row;
  dailyRows?: Row[];
  activeRow?: Row | null;
  watcher?: Row;
  now?: number;
}

function harness(options: HarnessOptions = {}) {
  let now = options.now ?? NOW;
  const state = {
    rows: [] as Row[],
    challenges: [] as Row[],
    bindings: [] as Row[],
    sponsorships: [] as Row[],
    activeRow: options.activeRow ?? null,
  };
  const session = { id: 'session' };

  const withdraws = {
    findOne: jest.fn((filter: Row) => {
      if ('idempotency_key' in filter) {
        return query(
          () =>
            state.rows.find(
              (row) =>
                String(row.user_id) === String(filter.user_id) &&
                row.idempotency_key === filter.idempotency_key,
            ) ?? null,
        );
      }
      if ('solana_slot_active' in filter) return query(() => state.activeRow);
      return query(
        () =>
          state.rows.find(
            (row) =>
              String(row._id) === String(filter._id) &&
              String(row.user_id) === String(filter.user_id) &&
              row.method === filter.method,
          ) ?? null,
      );
    }),
    find: jest.fn(() => query(() => options.dailyRows ?? [])),
    create: jest.fn(async (docs: Row[]) => {
      const row = { ...docs[0], createdAt: new Date(now) };
      state.rows.push(row);
      return [{ toObject: () => row }];
    }),
  };
  const challenges = {
    create: jest.fn(async (doc: Row) => {
      state.challenges.push({ ...doc });
      return doc;
    }),
    findOne: jest.fn((filter: Row) =>
      query(
        () =>
          state.challenges.find(
            (c) =>
              String(c._id) === String(filter._id) &&
              String(c.user_id) === String(filter.user_id),
          ) ?? null,
      ),
    ),
    findOneAndUpdate: jest.fn((filter: Row, update: { $set: Row }) =>
      query(() => {
        const found = state.challenges.find(
          (c) =>
            String(c._id) === String(filter._id) &&
            c.state === 'issued' &&
            (c.expiration_ms as number) >=
              (filter.expiration_ms as { $gte: number }).$gte,
        );
        if (!found) return null;
        Object.assign(found, update.$set);
        return found;
      }),
    ),
  };
  const bindings = {
    findOne: jest.fn((filter: Row) =>
      query(() =>
        'recipient' in filter
          ? (options.recipientBinding ?? null)
          : (options.memberBinding ?? null),
      ),
    ),
    create: jest.fn(async (docs: Row[]) => {
      state.bindings.push(docs[0]);
      return docs;
    }),
  };
  const sponsorships = {
    findOne: jest.fn(() => query(null)),
    create: jest.fn(async (docs: Row[]) => {
      state.sponsorships.push(docs[0]);
      return docs;
    }),
  };
  const allowlist = {
    findOne: jest.fn(() =>
      query(options.entry === undefined ? {} : options.entry),
    ),
  };
  const feeRates = {
    findOne: jest.fn(() => query(options.feeRate ?? FEE_RATE)),
  };
  const users = {
    findById: jest.fn(() =>
      query({ market: options.market ?? 'TH', username: 'member-one' }),
    ),
  };
  const withdrawService = {
    runSerializedWithdrawForRail: jest.fn(
      async (_userId: string, work: (s: unknown) => Promise<unknown>) =>
        work(session),
    ),
    checkWithdraw: jest.fn(async () => ({
      netAmountTHB: options.balanceThb ?? 1000,
    })),
  };
  const telemetry = {
    captureWithdrawRequested: jest.fn(),
    alertOpsWithdrawRequested: jest.fn(),
    notifyWithdrawTransition: jest.fn().mockResolvedValue(undefined),
  };
  const adminActivity = {
    appendRequired: jest.fn().mockResolvedValue(undefined),
  };
  const gate = {
    unavailableReason: jest.fn(async () =>
      options.railReason === undefined ? null : options.railReason,
    ),
  };
  const railStatus = { current: jest.fn(() => ({ config: CONFIG })) };
  const chain = {
    readChallengeState: jest.fn(
      async () =>
        options.chainState ?? {
          ok: true,
          maxPerClaimAtomic: 5_000_000n,
          vaultBalanceAtomic: 9_000_000n,
          recipientAtaExists: false,
        },
    ),
    readWatcherObservation: jest.fn(
      async () =>
        options.watcher ?? {
          observedAt: new Date(now - 30_000),
          paused: false,
          maxPerClaimAtomic: 4_000_000n,
        },
    ),
  };
  const heartbeat = {
    isSenderFresh: jest.fn(async () => options.senderFresh ?? true),
  };
  const countriesService = {
    list: jest.fn(async () => ({ countries: SEEDED_COUNTRIES })),
  };
  const marketAvailability = {
    getAvailability: jest.fn(async () => ({
      TH: { launched: true, withdrawalsEnabled: true },
      VN: { launched: true, withdrawalsEnabled: true },
    })),
  };
  const fxFetch = jest.fn(async () => ({
    ok: true,
    json: async () =>
      options.fx ?? {
        rates: { THB: 33.67 },
        time_last_updated: Math.floor(NOW / 1000) - 3600,
      },
  }));
  const senderKick = { kick: jest.fn() };

  const service = new SolanaWithdrawService(
    users as never,
    withdraws as never,
    feeRates as never,
    challenges as never,
    bindings as never,
    sponsorships as never,
    allowlist as never,
    withdrawService as never,
    telemetry as never,
    adminActivity as never,
    gate as never,
    railStatus as never,
    chain as never,
    heartbeat as never,
    countriesService as never,
    marketAvailability as never,
    {},
    { now: () => now, fxFetch },
    senderKick,
  );
  return {
    service,
    state,
    session,
    withdraws,
    challenges,
    bindings,
    sponsorships,
    users,
    withdrawService,
    telemetry,
    adminActivity,
    gate,
    chain,
    heartbeat,
    fxFetch,
    senderKick,
    setNow: (ms: number) => {
      now = ms;
    },
  };
}

const CHALLENGE_BODY = {
  amount: '100.00',
  currency: 'THB',
  recipient: RECIPIENT,
};

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => {
      throw new Error('expected a refusal');
    },
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(HttpException);
  const http = error as HttpException;
  return { status: http.getStatus(), body: http.getResponse() as Row };
}

/** Signs the challenge's stored bytes as MWA would (signature alone). */
function signedSubmit(
  challenge: Row,
  signer: KeyObject = KEY_1.privateKey,
  overrides: Row = {},
) {
  const message = challenge.message as Buffer;
  const signature = encodeBase58(sign(null, message, signer));
  const challengeId = String(challenge._id);
  return {
    key: `solana-${challengeId}`,
    body: {
      challenge_id: challengeId,
      address: RECIPIENT,
      signed_message: '',
      signature,
      ...overrides,
    },
  };
}

async function issue(h: ReturnType<typeof harness>) {
  await h.service.createChallenge(USER_HEX, CHALLENGE_BODY);
  return h.state.challenges[h.state.challenges.length - 1];
}

// ---------------------------------------------------------------------------

describe('SolanaWithdrawService (contract v0 §7.1)', () => {
  it('the fixture config is complete', () => {
    expect(CONFIG.incomplete).toEqual([]);
    expect(RECIPIENT).toBe('HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4');
  });

  describe('GET config', () => {
    it('rail off > the disabled shape, with no member, chain or watcher read', async () => {
      const h = harness({ railReason: 'disabled' });
      await expect(h.service.getConfig(USER_HEX)).resolves.toEqual({
        enabled: false,
        unavailable_reason: 'disabled',
        cluster: null,
        program_id: null,
        usdc_mint: null,
        siws_domain: null,
        siws_uri: null,
        ledger_currency: 'THB',
        min_payout_atomic: null,
        max_payout_atomic: null,
        active_withdrawal_id: null,
      });
      expect(h.users.findById).not.toHaveBeenCalled();
      expect(h.chain.readWatcherObservation).not.toHaveBeenCalled();
      expect(h.chain.readChallengeState).not.toHaveBeenCalled();
      expect(h.heartbeat.isSenderFresh).not.toHaveBeenCalled();
    });

    it('a non-member on a live rail > identical disabled shape (SEC-12)', async () => {
      const h = harness({ entry: null });
      const view = await h.service.getConfig(USER_HEX);
      expect(view).toMatchObject({
        enabled: false,
        unavailable_reason: 'disabled',
        cluster: null,
        program_id: null,
        siws_uri: null,
        max_payout_atomic: null,
      });
      expect(h.chain.readWatcherObservation).not.toHaveBeenCalled();
      expect(h.heartbeat.isSenderFresh).not.toHaveBeenCalled();
    });

    it('a member of a USD-lane market > disabled', async () => {
      const h = harness({ market: 'VN' });
      await expect(h.service.getConfig(USER_HEX)).resolves.toMatchObject({
        unavailable_reason: 'disabled',
        cluster: null,
      });
    });

    it('a member on a healthy rail > enabled, max capped by the observed max_per_claim', async () => {
      const h = harness();
      await expect(h.service.getConfig(USER_HEX)).resolves.toEqual({
        enabled: true,
        unavailable_reason: null,
        cluster: 'devnet',
        program_id: 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje',
        usdc_mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
        siws_domain: 'app-staging.gogocash.co',
        siws_uri: 'https://app-staging.gogocash.co',
        ledger_currency: 'THB',
        min_payout_atomic: '1000000',
        max_payout_atomic: '4000000',
        active_withdrawal_id: null,
      });
      expect(h.chain.readChallengeState).not.toHaveBeenCalled();
    });

    it.each([
      [
        'no watcher observation',
        { observedAt: null, paused: null, maxPerClaimAtomic: null },
        'maintenance',
      ],
      [
        'an observation older than 300 s',
        {
          observedAt: new Date(NOW - 301_000),
          paused: false,
          maxPerClaimAtomic: 1n,
        },
        'maintenance',
      ],
      [
        'the program paused flag',
        { observedAt: new Date(NOW), paused: true, maxPerClaimAtomic: 1n },
        'paused',
      ],
    ])('%s > %s', async (_label, watcher, reason) => {
      const h = harness({ watcher });
      await expect(h.service.getConfig(USER_HEX)).resolves.toMatchObject({
        enabled: false,
        unavailable_reason: reason,
        cluster: 'devnet',
      });
    });

    it('a stale sender heartbeat (§9.6) > maintenance, as the challenge would answer, with no RPC', async () => {
      const h = harness({ senderFresh: false });
      await expect(h.service.getConfig(USER_HEX)).resolves.toMatchObject({
        enabled: false,
        unavailable_reason: 'maintenance',
        cluster: 'devnet',
      });
      expect(h.heartbeat.isSenderFresh).toHaveBeenCalledWith(new Date(NOW));
      expect(h.chain.readChallengeState).not.toHaveBeenCalled();
    });

    it('paused wins over a stale sender heartbeat (precedence disabled, paused, maintenance)', async () => {
      const h = harness({ senderFresh: false, railReason: 'paused' });
      await expect(h.service.getConfig(USER_HEX)).resolves.toMatchObject({
        unavailable_reason: 'paused',
      });
    });

    it('a halted rail > paused, and the active withdrawal id still comes back', async () => {
      const active = new Types.ObjectId();
      const h = harness({ railReason: 'paused', activeRow: { _id: active } });
      await expect(h.service.getConfig(USER_HEX)).resolves.toMatchObject({
        unavailable_reason: 'paused',
        active_withdrawal_id: active.toHexString(),
      });
    });

    it('disabled still returns the active withdrawal id', async () => {
      const active = new Types.ObjectId();
      const h = harness({ railReason: 'disabled', activeRow: { _id: active } });
      await expect(h.service.getConfig(USER_HEX)).resolves.toMatchObject({
        unavailable_reason: 'disabled',
        active_withdrawal_id: active.toHexString(),
      });
    });
  });

  describe('POST challenge', () => {
    it('rail off > 503 disabled before any member, chain or FX read', async () => {
      const h = harness({ railReason: 'disabled' });
      const { status, body } = await refusal(
        h.service.createChallenge(USER_HEX, CHALLENGE_BODY),
      );
      expect(status).toBe(503);
      expect(body).toMatchObject({
        code: 'SOLANA_RAIL_UNAVAILABLE',
        unavailable_reason: 'disabled',
      });
      expect(h.users.findById).not.toHaveBeenCalled();
      expect(h.chain.readChallengeState).not.toHaveBeenCalled();
      expect(h.fxFetch).not.toHaveBeenCalled();
    });

    it('membership runs before the body: a non-member with a bad currency gets disabled', async () => {
      const h = harness({ entry: null });
      const { body } = await refusal(
        h.service.createChallenge(USER_HEX, {
          ...CHALLENGE_BODY,
          currency: 'USD',
        }),
      );
      expect(body).toMatchObject({ unavailable_reason: 'disabled' });
    });

    it('brakes run before the body: paused wins over a bad amount', async () => {
      const h = harness({ railReason: 'paused' });
      const { body } = await refusal(
        h.service.createChallenge(USER_HEX, { ...CHALLENGE_BODY, amount: 'x' }),
      );
      expect(body).toMatchObject({ unavailable_reason: 'paused' });
    });

    it.each([
      [{ currency: 'USD' }, 400, 'SOLANA_CURRENCY_UNSUPPORTED'],
      [{ currency: 'thb' }, 400, 'SOLANA_CURRENCY_UNSUPPORTED'],
      [{ amount: '1e3' }, 400, 'SOLANA_AMOUNT_OUT_OF_RANGE'],
      [{ amount: '0' }, 400, 'SOLANA_AMOUNT_OUT_OF_RANGE'],
      [{ amount: '100.001' }, 400, 'SOLANA_AMOUNT_OUT_OF_RANGE'],
      [{ recipient: RECIPIENT.toLowerCase() }, 400, 'SOLANA_RECIPIENT_INVALID'],
      [{ recipient: ` ${RECIPIENT}` }, 400, 'SOLANA_RECIPIENT_INVALID'],
    ])('step 3 body %j > %s %s', async (override, status, code) => {
      const h = harness();
      const refused = await refusal(
        h.service.createChallenge(USER_HEX, { ...CHALLENGE_BODY, ...override }),
      );
      expect(refused.status).toBe(status);
      expect(refused.body.code).toBe(code);
      expect(h.chain.readChallengeState).not.toHaveBeenCalled();
    });

    it('step 3 invalid amount carries the reason and the configured range', async () => {
      const h = harness();
      const { body } = await refusal(
        h.service.createChallenge(USER_HEX, {
          ...CHALLENGE_BODY,
          amount: '-1',
        }),
      );
      expect(body).toMatchObject({
        reason: 'invalid_amount',
        min_payout_atomic: '1000000',
        max_payout_atomic: '5000000',
      });
    });

    it('step 4 an active slot > 409 with its id, before any chain read', async () => {
      const active = new Types.ObjectId();
      const h = harness({ activeRow: { _id: active } });
      const { status, body } = await refusal(
        h.service.createChallenge(USER_HEX, CHALLENGE_BODY),
      );
      expect(status).toBe(409);
      expect(body).toMatchObject({
        code: 'SOLANA_ACTIVE_CLAIM',
        active_withdrawal_id: active.toHexString(),
      });
      expect(h.chain.readChallengeState).not.toHaveBeenCalled();
    });

    it.each([
      [{ ok: false, refusal: 'paused', cause: 'program_paused' }, 'paused'],
      [
        { ok: false, refusal: 'maintenance', cause: 'rpc_unavailable' },
        'maintenance',
      ],
    ])('step 5 chain %j > 503 %s', async (chainState, reason) => {
      const h = harness({ chainState });
      const { status, body } = await refusal(
        h.service.createChallenge(USER_HEX, CHALLENGE_BODY),
      );
      expect(status).toBe(503);
      expect(body).toMatchObject({ unavailable_reason: reason });
    });

    it('step 5 a stale sender heartbeat (§9.6) > 503 maintenance', async () => {
      const h = harness({ senderFresh: false });
      const { body } = await refusal(
        h.service.createChallenge(USER_HEX, CHALLENGE_BODY),
      );
      expect(body).toMatchObject({
        code: 'SOLANA_RAIL_UNAVAILABLE',
        unavailable_reason: 'maintenance',
      });
      expect(h.fxFetch).not.toHaveBeenCalled();
    });

    it.each([
      ['the program id', 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje'],
      ['the mint', '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'],
      ['the claim authority', key(5)],
      ['the fee payer', key(6)],
      ['the vault', CONFIG.vault as string],
      ['the System program', '11111111111111111111111111111111'],
      ['the Token program', 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'],
    ])(
      'step 6 the recipient is %s > 400 SOLANA_RECIPIENT_INVALID',
      async (_label, recipient) => {
        const h = harness();
        const { body } = await refusal(
          h.service.createChallenge(USER_HEX, { ...CHALLENGE_BODY, recipient }),
        );
        expect(body.code).toBe('SOLANA_RECIPIENT_INVALID');
      },
    );

    it('step 6 a program-owned recipient account > 400, before the binding check', async () => {
      const h = harness({
        chainState: {
          ok: false,
          refusal: 'recipient_invalid',
          cause: 'recipient_not_system_owned',
        },
        recipientBinding: {
          user_id: new Types.ObjectId(),
          recipient: RECIPIENT,
        },
      });
      const { body } = await refusal(
        h.service.createChallenge(USER_HEX, CHALLENGE_BODY),
      );
      expect(body.code).toBe('SOLANA_RECIPIENT_INVALID');
    });

    it('step 6 a wallet bound to another account > 409 SOLANA_RECIPIENT_IN_USE', async () => {
      const h = harness({
        recipientBinding: {
          user_id: new Types.ObjectId(),
          recipient: RECIPIENT,
        },
      });
      const { status, body } = await refusal(
        h.service.createChallenge(USER_HEX, CHALLENGE_BODY),
      );
      expect(status).toBe(409);
      expect(body.code).toBe('SOLANA_RECIPIENT_IN_USE');
    });

    it('step 6 this account bound to another wallet > 409 SOLANA_RECIPIENT_NOT_ALLOWED', async () => {
      const h = harness({
        memberBinding: { user_id: USER, recipient: KEY_2.address },
      });
      const { body } = await refusal(
        h.service.createChallenge(USER_HEX, CHALLENGE_BODY),
      );
      expect(body.code).toBe('SOLANA_RECIPIENT_NOT_ALLOWED');
    });

    it('step 6 a frozen recipient ATA > 400, after the binding check', async () => {
      const h = harness({
        chainState: {
          ok: false,
          refusal: 'recipient_invalid',
          cause: 'recipient_ata_unusable',
        },
      });
      const { body } = await refusal(
        h.service.createChallenge(USER_HEX, CHALLENGE_BODY),
      );
      expect(body.code).toBe('SOLANA_RECIPIENT_INVALID');
    });

    it('step 7 an FX failure > 503 SOLANA_QUOTE_UNAVAILABLE and no challenge', async () => {
      const h = harness({ fx: { rates: {} } });
      const { status, body } = await refusal(
        h.service.createChallenge(USER_HEX, CHALLENGE_BODY),
      );
      expect(status).toBe(503);
      expect(body.code).toBe('SOLANA_QUOTE_UNAVAILABLE');
      expect(h.challenges.create).not.toHaveBeenCalled();
    });

    it('step 8 a payout above the onchain cap > 400 above_maximum with the capped range', async () => {
      const h = harness({
        chainState: {
          ok: true,
          maxPerClaimAtomic: 2_000_000n,
          vaultBalanceAtomic: 9_000_000n,
          recipientAtaExists: false,
        },
      });
      const { body } = await refusal(
        h.service.createChallenge(USER_HEX, CHALLENGE_BODY),
      );
      expect(body).toMatchObject({
        code: 'SOLANA_AMOUNT_OUT_OF_RANGE',
        reason: 'above_maximum',
        max_payout_atomic: '2000000',
      });
    });

    it('step 8 a vault holding less than the payout > 503 maintenance', async () => {
      const h = harness({
        chainState: {
          ok: true,
          maxPerClaimAtomic: 5_000_000n,
          vaultBalanceAtomic: 1n,
          recipientAtaExists: false,
        },
      });
      const { body } = await refusal(
        h.service.createChallenge(USER_HEX, CHALLENGE_BODY),
      );
      expect(body).toMatchObject({ unavailable_reason: 'maintenance' });
    });

    it('step 9 a balance below the THB deducted > 400 SOLANA_INSUFFICIENT_BALANCE', async () => {
      const h = harness({ balanceThb: 50 });
      const { body } = await refusal(
        h.service.createChallenge(USER_HEX, CHALLENGE_BODY),
      );
      expect(body.code).toBe('SOLANA_INSUFFICIENT_BALANCE');
    });

    it('step 10 the daily claim count > 409 SOLANA_DAILY_LIMIT', async () => {
      const h = harness({
        dailyRows: [
          { solana_amount_atomic: '1' },
          { solana_amount_atomic: '1' },
          { solana_amount_atomic: '1' },
        ],
      });
      const { status, body } = await refusal(
        h.service.createChallenge(USER_HEX, CHALLENGE_BODY),
      );
      expect(status).toBe(409);
      expect(body.code).toBe('SOLANA_DAILY_LIMIT');
    });

    it('step 11 creates the challenge: §6.3 row 3 amounts, random ids, the exact bytes, devnet TTL', async () => {
      const h = harness();
      const view = await h.service.createChallenge(USER_HEX, CHALLENGE_BODY);
      const stored = h.state.challenges[0];

      expect(view).toMatchObject({
        cluster: 'devnet',
        program_id: 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje',
        usdc_mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
        recipient: RECIPIENT,
        ata_sponsored: true,
        quote: {
          ledger_currency: 'THB',
          requested_minor: '10000',
          fee_minor: '1000',
          net_minor: '9000',
          value_minor: '9000',
          deducted_minor: '10000',
          remainder_minor: '0',
          dust_policy: 'member_keeps_remainder',
          payout_amount_atomic: '2673002',
          fx: {
            source: 'exchangerate-api.com/v4/latest/USD',
            raw: '33.67',
            thb_per_usd_e8: '3367000000',
            spread_bps: 0,
          },
        },
        ttl_seconds: 300,
        issued_at: '2026-10-02T06:20:00.000Z',
        expiration_time: '2026-10-02T06:25:00.000Z',
      });
      expect(view.challenge_id).toMatch(/^[0-9a-f]{24}$/);
      expect(view.withdrawal_id).toMatch(/^[0-9a-f]{24}$/);
      expect(view.payout_id).toMatch(/^[0-9a-f]{64}$/);
      expect(view.recipient_token_account).toMatch(
        /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
      );

      // The message is the vendored renderer's output for the stored inputs.
      const expected = renderConsentMessage({
        cluster: 'devnet',
        recipient: RECIPIENT,
        amountAtomic: 2673002n,
        deductedMinor: 10000n,
        feeMinor: 1000n,
        nonce: stored.nonce as string,
        issuedAtMs: NOW,
        expirationMs: NOW + 300_000,
        withdrawalId: view.withdrawal_id,
        payoutIdHex: view.payout_id,
        programId: view.program_id,
      });
      expect(Buffer.from(view.message, 'base64')).toEqual(
        Buffer.from(expected),
      );
      expect(stored).toMatchObject({
        user_id: USER,
        state: 'issued',
        payout_id: view.payout_id,
        recipient: RECIPIENT,
        issued_at_ms: NOW,
        expiration_ms: NOW + 300_000,
        purge_at: new Date(NOW + 86_400_000),
        domain: 'app-staging.gogocash.co',
        uri: 'https://app-staging.gogocash.co',
        payout_amount_atomic: '2673002',
      });
      expect(Buffer.from(stored.message as Buffer)).toEqual(
        Buffer.from(expected),
      );
      expect(String(stored.withdrawal_id)).toBe(view.withdrawal_id);
      expect(stored.nonce).toMatch(/^[0-9a-f]{32}$/);
    });

    it('step 11 each challenge draws a new payout id and nonce', async () => {
      const h = harness();
      const a = await h.service.createChallenge(USER_HEX, CHALLENGE_BODY);
      const b = await h.service.createChallenge(USER_HEX, CHALLENGE_BODY);
      expect(a.payout_id).not.toBe(b.payout_id);
      expect(h.state.challenges[0].nonce).not.toBe(h.state.challenges[1].nonce);
    });
  });

  describe('POST withdrawals', () => {
    it('a missing or malformed Idempotency-Key > 400 before any read', async () => {
      const h = harness();
      for (const header of [undefined, '', 'solana-ABC', 'bank-key']) {
        const { status, body } = await refusal(
          h.service.submit(USER_HEX, header, {} as never),
        );
        expect(status).toBe(400);
        expect(body.code).toBe('SOLANA_IDEMPOTENCY_KEY_INVALID');
      }
      expect(h.withdraws.findOne).not.toHaveBeenCalled();
    });

    it('SEC-12: a non-member reads the same answers with the rail off as on (steps 2 and 3 run before the gates)', async () => {
      const unknown = new Types.ObjectId().toHexString();
      const signature = encodeBase58(new Uint8Array(64).fill(1));
      const answersFor = async (
        railReason: 'disabled' | null,
      ): Promise<unknown[]> => {
        const h = harness({ railReason, entry: null });
        const answers = [
          // No challenge: a non-member can never hold one.
          await refusal(
            h.service.submit(USER_HEX, `solana-${unknown}`, {
              challenge_id: unknown,
              address: RECIPIENT,
              signed_message: '',
              signature,
            }),
          ),
          // A malformed challenge id.
          await refusal(
            h.service.submit(USER_HEX, `solana-${unknown}`, {
              challenge_id: 'ABC',
              address: RECIPIENT,
              signed_message: '',
              signature,
            }),
          ),
        ];
        expect(h.users.findById).not.toHaveBeenCalled();
        return answers;
      };
      const live = await answersFor(null);
      expect(live.map((a) => (a as { body: Row }).body.code)).toEqual([
        'SOLANA_CHALLENGE_NOT_FOUND',
        'SOLANA_INVALID_ID',
      ]);
      await expect(answersFor('disabled')).resolves.toEqual(live);
    });

    it('rail off with an owned challenge > consent checks first, then 503 disabled at step 8 with no member read', async () => {
      const h = harness();
      const challenge = await issue(h);
      h.gate.unavailableReason.mockResolvedValue('disabled');
      h.users.findById.mockClear();
      // Step 6 still answers before the gates.
      const forged = signedSubmit(challenge, KEY_2.privateKey);
      const { body: forgedRefusal } = await refusal(
        h.service.submit(USER_HEX, forged.key, forged.body),
      );
      expect(forgedRefusal.code).toBe('SOLANA_SIGNATURE_INVALID');

      const { key: idem, body } = signedSubmit(challenge);
      const { status, body: refused } = await refusal(
        h.service.submit(USER_HEX, idem, body),
      );
      expect(status).toBe(503);
      expect(refused).toMatchObject({
        code: 'SOLANA_RAIL_UNAVAILABLE',
        unavailable_reason: 'disabled',
      });
      expect(h.users.findById).not.toHaveBeenCalled();
      expect(
        h.withdrawService.runSerializedWithdrawForRail,
      ).not.toHaveBeenCalled();
      expect(h.withdraws.create).not.toHaveBeenCalled();
    });

    it('a verified submit > 201, the §6.7 row, the binding, the audit in-session, post-commit side effects', async () => {
      const h = harness();
      const challenge = await issue(h);
      const { key: idem, body } = signedSubmit(challenge);

      const result = await h.service.submit(USER_HEX, idem, body);

      expect(result.httpStatus).toBe(201);
      expect(result.body).toMatchObject({
        withdrawal_id: String(challenge.withdrawal_id),
        status: 'pending',
        claim_state: 'reserved',
        display_state: 'processing',
        cluster: 'devnet',
        recipient: RECIPIENT,
        payout_amount_atomic: '2673002',
        ledger_currency: 'THB',
        deducted_minor: '10000',
        fee_minor: '1000',
        receipt_address: null,
        signature: null,
        explorer_url: null,
        next_poll_ms: 5000,
        reused: false,
      });
      const row = h.state.rows[0];
      expect(row).toMatchObject({
        _id: challenge.withdrawal_id,
        user_id: USER,
        market: 'TH',
        status: 'pending',
        method: 'solana_usdc',
        withdraw_mode: 'solana_claim',
        currency: 'THB',
        amount_total: 100,
        amount_net: 90,
        percent_fee: 0,
        withdraw_fee_base: 10,
        withdraw_fee_final: 10,
        withdraw_fee_discount: 0,
        mycashback_id: [],
        conversion_id: [],
        address: '',
        tx_hash: '',
        tx_hash_record: '',
        account_number: '',
        bank_name: '',
        account_name: 'member-one',
        rate: 0,
        idempotency_key: idem,
        idempotency_effect_hash: solanaWithdrawEffectHash({
          challengeId: body.challenge_id,
          address: body.address,
          signature: body.signature,
        }),
        solana_cluster: 'devnet',
        solana_program_id: 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje',
        solana_mint: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
        solana_vault: CONFIG.vault,
        solana_recipient: RECIPIENT,
        solana_payout_id: challenge.payout_id,
        solana_amount_atomic: '2673002',
        solana_deducted_minor: '10000',
        solana_fee_minor: '1000',
        solana_fee_policy_minor: '1000',
        solana_fee_floor_minor: '500',
        solana_dust_policy: 'member_keeps_remainder',
        solana_fx_thb_per_usd_e8: '3367000000',
        solana_challenge_id: body.challenge_id,
        solana_consent_signature: body.signature,
        solana_consent_nonce: challenge.nonce,
        solana_consent_issued_at_ms: NOW,
        solana_consent_expiration_ms: NOW + 300_000,
        solana_ata_sponsored: true,
        solana_claim_state: 'reserved',
        solana_slot_active: true,
        solana_next_attempt_at: new Date(NOW),
      });
      expect(Buffer.from(row.solana_consent_message as Buffer)).toEqual(
        Buffer.from(challenge.message as Buffer),
      );
      expect(row.solana_receipt_address).toMatch(
        /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
      );
      expect(challenge.state).toBe('consumed');
      expect(h.state.bindings[0]).toMatchObject({
        recipient: RECIPIENT,
        user_id: USER,
        cluster: 'devnet',
        source: 'consent',
      });
      expect(h.state.sponsorships).toHaveLength(1);
      expect(h.adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'customer',
          actor_id: USER_HEX,
          action: SOLANA_REQUESTED_ACTION,
          entity_type: 'withdraw',
          entity_id: String(challenge.withdrawal_id),
        }),
        h.session,
      );
      const audit = JSON.stringify(
        h.adminActivity.appendRequired.mock.calls[0][0],
      );
      expect(audit).not.toContain(RECIPIENT);
      expect(audit).not.toContain(body.signature);
      expect(h.telemetry.captureWithdrawRequested).toHaveBeenCalledWith(
        expect.objectContaining({ withdrawMethod: 'solana_usdc' }),
      );
      expect(
        JSON.stringify(h.telemetry.captureWithdrawRequested.mock.calls),
      ).not.toContain(RECIPIENT);
      expect(h.telemetry.alertOpsWithdrawRequested).toHaveBeenCalledTimes(1);
      expect(h.telemetry.notifyWithdrawTransition).toHaveBeenCalledWith(
        'withdrawal.requested',
        expect.objectContaining({ method: 'solana_usdc' }),
      );
      expect(h.senderKick.kick).toHaveBeenCalledWith(
        String(challenge.withdrawal_id),
      );
    });

    it('accepts MWA shape A: signed_message equal to the stored bytes', async () => {
      const h = harness();
      const challenge = await issue(h);
      const { key: idem, body } = signedSubmit(challenge, KEY_1.privateKey, {
        signed_message: Buffer.from(challenge.message as Buffer).toString(
          'base64',
        ),
      });
      await expect(
        h.service.submit(USER_HEX, idem, body),
      ).resolves.toMatchObject({
        httpStatus: 201,
      });
    });

    // The ticket's two replay specs (#1351 class): one key, one payout.
    it('a replay after the row is paid > the same row, 200, reused, and no gate, signature or clock check', async () => {
      const h = harness();
      const challenge = await issue(h);
      const { key: idem, body } = signedSubmit(challenge);
      const first = await h.service.submit(USER_HEX, idem, body);
      Object.assign(h.state.rows[0], {
        status: 'paid',
        solana_claim_state: 'finalized',
        solana_slot_active: undefined,
        solana_finalized_at: new Date(NOW + 60_000),
        solana_signature: body.signature,
      });
      h.gate.unavailableReason.mockClear();
      h.challenges.findOne.mockClear();
      h.withdrawService.runSerializedWithdrawForRail.mockClear();
      // The rail is now even switched off: a replay still answers.
      h.gate.unavailableReason.mockResolvedValue('disabled');

      const replay = await h.service.submit(USER_HEX, idem, body);

      expect(replay.httpStatus).toBe(200);
      expect(replay.body).toMatchObject({
        withdrawal_id: first.body.withdrawal_id,
        status: 'paid',
        claim_state: 'finalized',
        display_state: 'paid',
        reused: true,
      });
      expect(h.state.rows).toHaveLength(1);
      expect(h.gate.unavailableReason).not.toHaveBeenCalled();
      expect(h.challenges.findOne).not.toHaveBeenCalled();
      expect(
        h.withdrawService.runSerializedWithdrawForRail,
      ).not.toHaveBeenCalled();
    });

    it('a lost response retried 11 minutes later (challenge expired) > the same row, no second wallet prompt', async () => {
      const h = harness();
      const challenge = await issue(h);
      const { key: idem, body } = signedSubmit(challenge);
      const first = await h.service.submit(USER_HEX, idem, body);
      // The response was lost. The app retries the SAME key and body: no new
      // challenge and no new signature, i.e. no second wallet prompt.
      h.setNow(NOW + 11 * 60_000);

      const retry = await h.service.submit(USER_HEX, idem, body);

      expect(retry).toEqual({
        httpStatus: 200,
        body: { ...first.body, reused: true },
      });
      expect(h.state.rows).toHaveLength(1);
      expect(h.state.challenges).toHaveLength(1);
      expect(h.telemetry.captureWithdrawRequested).toHaveBeenCalledTimes(1);
      expect(h.senderKick.kick).toHaveBeenCalledTimes(1);
    });

    it('the same key with a different signature > 409 IDEMPOTENCY_KEY_EFFECT_MISMATCH, never a second row', async () => {
      const h = harness();
      const challenge = await issue(h);
      const { key: idem, body } = signedSubmit(challenge);
      await h.service.submit(USER_HEX, idem, body);
      const other = signedSubmit(challenge, KEY_2.privateKey);

      const { status, body: refused } = await refusal(
        h.service.submit(USER_HEX, idem, other.body),
      );
      expect(status).toBe(409);
      expect(refused.code).toBe('IDEMPOTENCY_KEY_EFFECT_MISMATCH');
      expect(h.state.rows).toHaveLength(1);
    });

    it.each([
      [{ challenge_id: 'BC01B9050C0F77C14430CEA2' }, 'SOLANA_INVALID_ID'],
      [{ challenge_id: 'not-an-id' }, 'SOLANA_INVALID_ID'],
      [{ address: '0OIl' }, 'SOLANA_ADDRESS_MISMATCH'],
      [{ signature: 'abc' }, 'SOLANA_SIGNATURE_INVALID'],
      [{ signed_message: 'not base64!' }, 'SOLANA_SIGNED_MESSAGE_MISMATCH'],
      [{ signed_message: 'AAA' }, 'SOLANA_SIGNED_MESSAGE_MISMATCH'],
    ])(
      'step 2 body %j > 400 %s, before the challenge is read',
      async (override, code) => {
        const h = harness();
        const challenge = await issue(h);
        const { key: idem, body } = signedSubmit(
          challenge,
          KEY_1.privateKey,
          override,
        );
        const keyFor =
          'challenge_id' in override ? `solana-${challenge._id}` : idem;
        h.challenges.findOne.mockClear();
        const { status, body: refused } = await refusal(
          h.service.submit(USER_HEX, keyFor, body),
        );
        expect(status).toBe(400);
        expect(refused.code).toBe(code);
        expect(h.challenges.findOne).not.toHaveBeenCalled();
      },
    );

    it('step 2 a header naming another challenge > 400 SOLANA_IDEMPOTENCY_KEY_INVALID', async () => {
      const h = harness();
      const challenge = await issue(h);
      const { body } = signedSubmit(challenge);
      const { body: refused } = await refusal(
        h.service.submit(USER_HEX, `solana-${'a'.repeat(24)}`, body),
      );
      expect(refused.code).toBe('SOLANA_IDEMPOTENCY_KEY_INVALID');
    });

    it("step 3 another member's challenge > 404, the same as a missing one", async () => {
      const h = harness();
      const challenge = await issue(h);
      const { key: idem, body } = signedSubmit(challenge);
      const stranger = new Types.ObjectId().toHexString();
      const { status, body: refused } = await refusal(
        h.service.submit(stranger, idem, body),
      );
      expect(status).toBe(404);
      expect(refused.code).toBe('SOLANA_CHALLENGE_NOT_FOUND');
      expect(h.challenges.findOne).toHaveBeenLastCalledWith(
        expect.objectContaining({ user_id: new Types.ObjectId(stranger) }),
      );
    });

    it('step 3 a consumed challenge with no row under this key > 409 SOLANA_CHALLENGE_CONSUMED', async () => {
      const h = harness();
      const challenge = await issue(h);
      challenge.state = 'consumed';
      const { key: idem, body } = signedSubmit(challenge);
      const { status, body: refused } = await refusal(
        h.service.submit(USER_HEX, idem, body),
      );
      expect(status).toBe(409);
      expect(refused).toMatchObject({
        code: 'SOLANA_CHALLENGE_CONSUMED',
        reason: 'consent_already_used',
      });
    });

    it('step 4 a valid key that is not the recipient > 400 SOLANA_ADDRESS_MISMATCH', async () => {
      const h = harness();
      const challenge = await issue(h);
      const { key: idem, body } = signedSubmit(challenge, KEY_2.privateKey, {
        address: KEY_2.address,
      });
      const { body: refused } = await refusal(
        h.service.submit(USER_HEX, idem, body),
      );
      expect(refused).toMatchObject({
        code: 'SOLANA_ADDRESS_MISMATCH',
        reason: 'consent_address_mismatch',
      });
    });

    it('step 5 signed_message bytes that differ from the stored message > 400', async () => {
      const h = harness();
      const challenge = await issue(h);
      const tampered = Buffer.from(challenge.message as Buffer);
      tampered[tampered.length - 1] ^= 1;
      const { key: idem, body } = signedSubmit(challenge, KEY_1.privateKey, {
        signed_message: tampered.toString('base64'),
      });
      const { body: refused } = await refusal(
        h.service.submit(USER_HEX, idem, body),
      );
      expect(refused.code).toBe('SOLANA_SIGNED_MESSAGE_MISMATCH');
    });

    it('step 6 a signature by another key, or over other bytes > 400 SOLANA_SIGNATURE_INVALID', async () => {
      const h = harness();
      const challenge = await issue(h);
      const other = signedSubmit(challenge, KEY_2.privateKey);
      const { body: refused } = await refusal(
        h.service.submit(USER_HEX, other.key, other.body),
      );
      expect(refused).toMatchObject({
        code: 'SOLANA_SIGNATURE_INVALID',
        reason: 'consent_signature_invalid',
      });
      const withNewline = encodeBase58(
        sign(
          null,
          Buffer.concat([challenge.message as Buffer, Buffer.from('\n')]),
          KEY_1.privateKey,
        ),
      );
      const { body: refused2 } = await refusal(
        h.service.submit(USER_HEX, other.key, {
          ...other.body,
          signature: withNewline,
        }),
      );
      expect(refused2.code).toBe('SOLANA_SIGNATURE_INVALID');
    });

    it.each([
      ['one ms after expiry', NOW + 300_001],
      ['more than 5 s before issue', NOW - 5_001],
    ])('step 7 %s > 410 SOLANA_CHALLENGE_EXPIRED', async (_label, at) => {
      const h = harness();
      const challenge = await issue(h);
      h.setNow(at);
      const { key: idem, body } = signedSubmit(challenge);
      const { status, body: refused } = await refusal(
        h.service.submit(USER_HEX, idem, body),
      );
      expect(status).toBe(410);
      expect(refused).toMatchObject({
        code: 'SOLANA_CHALLENGE_EXPIRED',
        reason: 'consent_expired',
      });
    });

    it('step 7 exactly at expiry is still inside the window', async () => {
      const h = harness();
      const challenge = await issue(h);
      h.setNow(NOW + 300_000);
      const { key: idem, body } = signedSubmit(challenge);
      await expect(
        h.service.submit(USER_HEX, idem, body),
      ).resolves.toMatchObject({
        httpStatus: 201,
      });
    });

    it.each(['disabled', 'paused', 'maintenance'] as const)(
      'step 8 the gates closed (%s) > 503 with that reason, nothing written',
      async (reason) => {
        const h = harness();
        const challenge = await issue(h);
        h.gate.unavailableReason.mockResolvedValue(reason);
        const { key: idem, body } = signedSubmit(challenge);
        const { status, body: refused } = await refusal(
          h.service.submit(USER_HEX, idem, body),
        );
        expect(status).toBe(503);
        expect(refused.unavailable_reason).toBe(reason);
        expect(
          h.withdrawService.runSerializedWithdrawForRail,
        ).not.toHaveBeenCalled();
      },
    );

    it('step 8 a challenge made for another deployment > 410', async () => {
      const h = harness();
      const challenge = await issue(h);
      challenge.vault = key(9);
      const { key: idem, body } = signedSubmit(challenge);
      const { status } = await refusal(h.service.submit(USER_HEX, idem, body));
      expect(status).toBe(410);
    });

    it('step 9.1 a lost burn CAS with a row under the key > replays that row', async () => {
      const h = harness();
      const challenge = await issue(h);
      const { key: idem, body } = signedSubmit(challenge);
      const winnerRow = {
        _id: challenge.withdrawal_id,
        user_id: USER,
        method: 'solana_usdc',
        status: 'pending',
        solana_claim_state: 'reserved',
        idempotency_key: idem,
        idempotency_effect_hash: solanaWithdrawEffectHash({
          challengeId: body.challenge_id,
          address: body.address,
          signature: body.signature,
        }),
      };
      // Another request burns it inside our transaction window.
      h.withdrawService.runSerializedWithdrawForRail.mockImplementationOnce(
        async (_u: string, work: (s: unknown) => Promise<unknown>) => {
          challenge.state = 'consumed';
          h.state.rows.push(winnerRow);
          return work(h.session);
        },
      );
      const result = await h.service.submit(USER_HEX, idem, body);
      expect(result).toMatchObject({ httpStatus: 200, body: { reused: true } });
      expect(h.withdraws.create).not.toHaveBeenCalled();
    });

    it('step 9.1 a lost burn CAS with no row > 409 SOLANA_CHALLENGE_CONSUMED', async () => {
      const h = harness();
      const challenge = await issue(h);
      const { key: idem, body } = signedSubmit(challenge);
      h.withdrawService.runSerializedWithdrawForRail.mockImplementationOnce(
        async (_u: string, work: (s: unknown) => Promise<unknown>) => {
          challenge.state = 'consumed';
          return work(h.session);
        },
      );
      const { status, body: refused } = await refusal(
        h.service.submit(USER_HEX, idem, body),
      );
      expect(status).toBe(409);
      expect(refused.code).toBe('SOLANA_CHALLENGE_CONSUMED');
    });

    it('step 9.2 the allowlist entry removed meanwhile > 503 disabled, no row', async () => {
      const h = harness();
      const challenge = await issue(h);
      const { key: idem, body } = signedSubmit(challenge);
      // The gate pass reads the entry; the in-transaction re-read finds none.
      const allowlistFind = jest
        .fn()
        .mockReturnValueOnce(query({}))
        .mockReturnValue(query(null));
      (
        h.service as unknown as { allowlist: { findOne: unknown } }
      ).allowlist.findOne = allowlistFind;
      const { status, body: refused } = await refusal(
        h.service.submit(USER_HEX, idem, body),
      );
      expect(status).toBe(503);
      expect(refused.unavailable_reason).toBe('disabled');
      expect(h.withdraws.create).not.toHaveBeenCalled();
    });

    it('step 9.3 a binding insert lost to another member (E11000 recipient) > 409 SOLANA_RECIPIENT_IN_USE', async () => {
      const h = harness();
      const challenge = await issue(h);
      const { key: idem, body } = signedSubmit(challenge);
      h.bindings.create.mockRejectedValueOnce(
        Object.assign(new Error('E11000 duplicate key'), {
          code: 11000,
          keyPattern: { recipient: 1 },
          keyValue: { recipient: RECIPIENT },
        }),
      );
      const { status, body: refused } = await refusal(
        h.service.submit(USER_HEX, idem, body),
      );
      expect(status).toBe(409);
      expect(refused.code).toBe('SOLANA_RECIPIENT_IN_USE');
      expect(JSON.stringify(refused)).not.toContain(RECIPIENT);
    });

    it('step 9.4 an active slot > 409 with its id', async () => {
      const h = harness();
      const challenge = await issue(h);
      const active = new Types.ObjectId();
      h.state.activeRow = { _id: active };
      const { key: idem, body } = signedSubmit(challenge);
      const { body: refused } = await refusal(
        h.service.submit(USER_HEX, idem, body),
      );
      expect(refused).toMatchObject({
        code: 'SOLANA_ACTIVE_CLAIM',
        active_withdrawal_id: active.toHexString(),
      });
    });

    it('step 9.7 a balance spent meanwhile > 400 SOLANA_INSUFFICIENT_BALANCE', async () => {
      const h = harness();
      const challenge = await issue(h);
      h.withdrawService.checkWithdraw.mockResolvedValue({
        netAmountTHB: 99.99,
      });
      const { key: idem, body } = signedSubmit(challenge);
      const { body: refused } = await refusal(
        h.service.submit(USER_HEX, idem, body),
      );
      expect(refused.code).toBe('SOLANA_INSUFFICIENT_BALANCE');
      expect(h.withdraws.create).not.toHaveBeenCalled();
    });

    it('step 9.8 a FeeRate change since the challenge > 409 SOLANA_QUOTE_CHANGED, no row', async () => {
      const h = harness();
      const challenge = await issue(h);
      (
        h.service as unknown as { feeRates: { findOne: unknown } }
      ).feeRates.findOne = jest.fn(() =>
        query({ fee_withdraw_thb: 12, minimum_withdraw_thb: 0 }),
      );
      const { key: idem, body } = signedSubmit(challenge);
      const { status, body: refused } = await refusal(
        h.service.submit(USER_HEX, idem, body),
      );
      expect(status).toBe(409);
      expect(refused.code).toBe('SOLANA_QUOTE_CHANGED');
      expect(h.withdraws.create).not.toHaveBeenCalled();
    });

    it('a frozen member > 403 SOLANA_WALLET_FROZEN', async () => {
      const h = harness();
      const challenge = await issue(h);
      h.withdrawService.runSerializedWithdrawForRail.mockRejectedValueOnce(
        new WithdrawBlockedError('wallet_frozen', undefined, 'frozen', 403),
      );
      const { key: idem, body } = signedSubmit(challenge);
      const { status, body: refused } = await refusal(
        h.service.submit(USER_HEX, idem, body),
      );
      expect(status).toBe(403);
      expect(refused.code).toBe('SOLANA_WALLET_FROZEN');
    });

    it('an unknown commit result > 503 SOLANA_OUTCOME_UNKNOWN with the pre-allocated id', async () => {
      const h = harness();
      const challenge = await issue(h);
      const unknownCommit = Object.assign(new Error('commit unknown'), {
        hasErrorLabel: (label: string) =>
          label === 'UnknownTransactionCommitResult',
      });
      h.withdrawService.runSerializedWithdrawForRail.mockRejectedValueOnce(
        unknownCommit,
      );
      const { key: idem, body } = signedSubmit(challenge);
      const { status, body: refused } = await refusal(
        h.service.submit(USER_HEX, idem, body),
      );
      expect(status).toBe(503);
      expect(refused).toMatchObject({
        code: 'SOLANA_OUTCOME_UNKNOWN',
        withdrawal_id: String(challenge.withdrawal_id),
      });
      expect(h.telemetry.captureWithdrawRequested).not.toHaveBeenCalled();
    });
  });

  describe('GET withdrawals/:id', () => {
    it('a malformed id > 400 SOLANA_INVALID_ID before any query', async () => {
      const h = harness();
      for (const id of [
        'x',
        'CDDBBAD6DB231771BC0060BE',
        `${'a'.repeat(24)} `,
      ]) {
        const { status, body } = await refusal(
          h.service.getWithdrawal(USER_HEX, id),
        );
        expect(status).toBe(400);
        expect(body.code).toBe('SOLANA_INVALID_ID');
      }
      expect(h.withdraws.findOne).not.toHaveBeenCalled();
    });

    it("IDOR: another member's row is 404, and the lookup is scoped to owner and method", async () => {
      const h = harness();
      const challenge = await issue(h);
      const { key: idem, body } = signedSubmit(challenge);
      await h.service.submit(USER_HEX, idem, body);
      const id = String(challenge.withdrawal_id);
      const stranger = new Types.ObjectId().toHexString();

      const { status, body: refused } = await refusal(
        h.service.getWithdrawal(stranger, id),
      );
      expect(status).toBe(404);
      expect(refused.code).toBe('SOLANA_WITHDRAWAL_NOT_FOUND');
      expect(h.withdraws.findOne).toHaveBeenLastCalledWith({
        _id: new Types.ObjectId(id),
        user_id: new Types.ObjectId(stranger),
        method: 'solana_usdc',
      });
      await expect(
        h.service.getWithdrawal(USER_HEX, id),
      ).resolves.toMatchObject({
        withdrawal_id: id,
        claim_state: 'reserved',
        next_poll_ms: 5000,
      });
    });
  });
});
