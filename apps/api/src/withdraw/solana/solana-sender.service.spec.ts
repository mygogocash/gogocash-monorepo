import {
  buildClaimTransaction,
  decodeClaimWire,
  type ClaimWireResult,
} from '@gogocash/solana-cashback';
import { address } from '@solana/kit';

import type { SolanaRailConfig } from './solana-rail-config';
import { loadSolanaRailConfig } from './solana-rail-config';
import { SolanaLoopGate } from './solana-loop-gate';
import { SolanaRpcError } from './solana-rpc.client';
import type { SolanaSendMemberVerdict } from './solana-send-member-checks';
import {
  SOLANA_SENDER_BATCH,
  SolanaSenderService,
} from './solana-sender.service';
import {
  FakeSolanaChain,
  InMemorySolanaLedger,
  MINT,
  PROGRAM,
  railFixture,
  receiptAccount,
  reservedRow,
  systemAccount,
  testKey,
  tokenAccount,
  vaultAccount,
  type RailFixture,
} from './testing/solana-rail-fakes';

// Pass-through, so a spec can hand the sender a claim it did not mean to
// sign (§9.1 step 6). Every other call runs the vendored SDK unchanged.
jest.mock('@gogocash/solana-cashback', () => {
  const actual = jest.requireActual<typeof import('@gogocash/solana-cashback')>(
    '@gogocash/solana-cashback',
  );
  return {
    ...actual,
    buildClaimTransaction: jest.fn(actual.buildClaimTransaction),
    decodeClaimWire: jest.fn(actual.decodeClaimWire),
  };
});
const sdk = jest.requireActual<typeof import('@gogocash/solana-cashback')>(
  '@gogocash/solana-cashback',
);

const RPC_URL = 'https://rpc.example.invalid/v1/key-abc123';
const T0 = new Date('2026-10-03T03:00:00.000Z');

let fixture: RailFixture;
beforeAll(async () => {
  fixture = await railFixture();
});

interface HarnessOptions {
  readonly env?: Record<string, string>;
  readonly railOff?: boolean;
  readonly watcherBaseline?: boolean;
  readonly watcherFresh?: boolean;
  readonly halted?: boolean;
  readonly signer?: 'present' | 'absent';
  readonly member?: SolanaSendMemberVerdict;
  readonly genesis?: string;
}

function railConfig(signer: 'present' | 'absent'): SolanaRailConfig {
  return {
    ...loadSolanaRailConfig({}),
    brakes: { enabled: true, requests: true, sender: true, reconciler: true },
    cluster: 'devnet',
    programId: PROGRAM,
    usdcMint: MINT,
    claimAuthority: fixture.claimAuthority.address,
    feePayer: fixture.feePayer.address,
    vault: fixture.vault,
    cronOwner: true,
    signer,
    priorityFeeCapMicrolamports: 100_000n,
    feePayerMinLamports: 10_000_000n,
    vaultLowAtomic: 1_000_000n,
    incomplete: [],
  };
}

function harness(options: HarnessOptions = {}) {
  const events: string[] = [];
  const chain = new FakeSolanaChain(events);
  if (options.genesis) chain.genesis = options.genesis;
  chain.confirmed.set(fixture.vault, vaultAccount(fixture));
  chain.confirmed.set(fixture.vaultTokenAccount, tokenAccount(50_000_000n));
  chain.confirmed.set(fixture.feePayer.address, systemAccount(5_000_000_000n));
  const ledger = new InMemorySolanaLedger(events);
  const env: Record<string, string> = options.railOff
    ? {}
    : {
        SOLANA_WITHDRAW_ENABLED: 'true',
        SOLANA_RPC_URL: RPC_URL,
        ...options.env,
      };
  const config = options.railOff
    ? loadSolanaRailConfig({})
    : railConfig(options.signer ?? 'present');
  const status = {
    ensureFresh: jest.fn(async () => ({
      checkedAt: Date.now(),
      config,
      attestation: { ok: true },
      incomplete: config.incomplete,
    })),
  };
  const latch = {
    isHalted: jest.fn(async () => options.halted ?? false),
    recordCause: jest.fn(async () => ({ recorded: true, first: true })),
  };
  const watcher = {
    watcherBaselineExists: jest.fn(async () => options.watcherBaseline ?? true),
    isWatcherHeartbeatFresh: jest.fn(
      async (_now?: Date) => options.watcherFresh ?? true,
    ),
  };
  const rpcFactory = jest.fn(() => chain);
  const gate = new SolanaLoopGate(
    status as never,
    latch as never,
    watcher,
    rpcFactory,
    env,
  );
  const heartbeat = {
    record: jest.fn(
      async (_flow: string, tick: () => Promise<'ran' | 'gated'>) => tick(),
    ),
  };
  const members = {
    check: jest.fn(async () => options.member ?? ({ ok: true } as const)),
  };
  const signerSource = jest.fn(async () => fixture.signer());
  const alerts = { payoutNeedsReview: jest.fn(), balanceLow: jest.fn() };
  let now = T0;
  const sender = new SolanaSenderService(
    ledger,
    gate,
    latch as never,
    heartbeat as never,
    members,
    signerSource,
    alerts as never,
    () => now,
  );
  const findDue = jest.spyOn(ledger, 'findDueReserved');
  return {
    chain,
    ledger,
    env,
    status,
    latch,
    watcher,
    rpcFactory,
    heartbeat,
    members,
    alerts,
    sender,
    events,
    findDue,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

async function seeded(
  h: ReturnType<typeof harness>,
  overrides: Parameters<typeof reservedRow>[1] = {},
) {
  const row = await reservedRow(fixture, overrides);
  h.ledger.put(row);
  return row;
}

describe('SolanaSenderService (contract v0 §9.1)', () => {
  describe('gates', () => {
    it('given no SOLANA_* env > then the tick is gated with no read, no RPC and no heartbeat write', async () => {
      const h = harness({ railOff: true });

      await expect(h.sender.tick()).resolves.toBe('gated');

      expect(h.status.ensureFresh).not.toHaveBeenCalled();
      expect(h.findDue).not.toHaveBeenCalled();
      expect(h.rpcFactory).not.toHaveBeenCalled();
      expect(h.events).toEqual([]);
      // `record` itself writes nothing for a gated tick (§9.6).
      expect(h.heartbeat.record).toHaveBeenCalledWith(
        'solana_sender',
        expect.any(Function),
        T0,
      );
    });

    it.each<[string, HarnessOptions]>([
      [
        'the sender brake',
        { env: { SOLANA_WITHDRAW_SENDER_ENABLED: 'false' } },
      ],
      [
        'the settlement switch',
        { env: { WITHDRAWAL_SETTLEMENTS_ENABLED: 'false' } },
      ],
      [
        'the master withdrawals switch',
        { env: { WITHDRAWALS_ENABLED: 'false' } },
      ],
      ['a set halt latch', { halted: true }],
      ['signer=absent', { signer: 'absent' }],
      ['a missing watcher baseline', { watcherBaseline: false }],
      ['a stale watcher heartbeat', { watcherFresh: false }],
    ])('given %s > then no row is leased', async (_label, options) => {
      const h = harness(options);
      const row = await seeded(h);

      await expect(h.sender.tick()).resolves.toBe('gated');

      expect(h.ledger.get(row._id).solana_claim_state).toBe('reserved');
      expect(h.chain.sent).toEqual([]);
    });

    it('given a genesis mismatch > then the state is unchanged and nothing is sent', async () => {
      const h = harness({
        genesis: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
      });
      const row = await seeded(h);

      await expect(h.sender.tick()).resolves.toBe('gated');

      expect(h.ledger.get(row._id)).toEqual(row);
      expect(h.chain.sent).toEqual([]);
    });
  });

  describe('a due row', () => {
    it('persists the signed attempt with majority before broadcasting it, then records the broadcast', async () => {
      const h = harness();
      const row = await seeded(h);
      h.chain.onSend = (wire) => {
        // At broadcast time the exact wire is already durable.
        const stored = h.ledger.get(row._id);
        expect(stored.solana_claim_state).toBe('submitted');
        expect(stored.solana_attempts?.[0]).toMatchObject({
          n: 1,
          outcome: 'persisted',
          wire_base64: wire,
        });
      };

      await expect(h.sender.tick()).resolves.toBe('ran');

      expect(h.events.indexOf('ledger:persist')).toBeLessThan(
        h.events.indexOf('rpc:sendTransaction'),
      );
      expect(h.chain.sent).toHaveLength(1);
      expect(h.chain.sent[0]).toMatchObject({
        skipPreflight: false,
        minContextSlot: h.chain.latest.contextSlot,
      });
      const stored = h.ledger.get(row._id);
      const [attempt] = stored.solana_attempts!;
      expect(attempt).toMatchObject({
        n: 1,
        blockhash: h.chain.latest.blockhash,
        last_valid_block_height: '650',
        expires_at: Number(h.chain.clockUnix + 300n),
        outcome: 'broadcast',
        broadcast_at: T0,
        created_at: T0,
      });
      expect(stored.solana_lease_owner).toBeUndefined();

      // The wire is the vendored claim transaction, fully signed, for this row.
      const decoded = decodeClaimWire(attempt.wire_base64, PROGRAM);
      expect(decoded.ok).toBe(true);
      if (decoded.ok) {
        expect(decoded.tuple).toMatchObject({
          signature: attempt.signature,
          blockhash: attempt.blockhash,
          feePayer: fixture.feePayer.address,
          claimAuthority: fixture.claimAuthority.address,
          vault: fixture.vault,
          recipient: fixture.recipient.address,
          payoutIdHex: row.solana_payout_id,
          amount: 3_972_030n,
          expiresAt: h.chain.clockUnix + 300n,
        });
      }
    });

    it('stamps broadcast_at when the send returned, never before the persist', async () => {
      const h = harness();
      const row = await seeded(h);
      // The clock moves while the row is worked and while the send is in flight.
      h.chain.onSend = () => h.advance(1_500);
      const lease = h.ledger.lease.bind(h.ledger);
      jest.spyOn(h.ledger, 'lease').mockImplementation(async (input) => {
        const leased = await lease(input);
        h.advance(250);
        return leased;
      });

      await h.sender.tick();

      const [attempt] = h.ledger.get(row._id).solana_attempts!;
      expect(attempt.created_at).toEqual(new Date(T0.getTime() + 250));
      expect(attempt.broadcast_at).toEqual(new Date(T0.getTime() + 1_750));
    });

    it('given the persist CAS is lost > then the signed transaction is never broadcast', async () => {
      const h = harness();
      const row = await seeded(h);
      h.ledger.persistScript.push('lost');

      await h.sender.tick();

      expect(h.chain.sent).toEqual([]);
      expect(h.ledger.get(row._id).solana_attempts).toBeUndefined();
    });

    it('takes at most 5 rows per tick', async () => {
      const h = harness();
      for (let i = 0; i < SOLANA_SENDER_BATCH + 2; i += 1) await seeded(h);

      await h.sender.tick();

      expect(SOLANA_SENDER_BATCH).toBe(5);
      expect(h.chain.sent).toHaveLength(5);
    });
  });

  describe('send-time re-checks', () => {
    it.each<[string, SolanaSendMemberVerdict, string]>([
      [
        'a frozen or disabled member',
        { ok: false, kind: 'review', reviewReason: 'account_blocked' },
        'needs_review',
      ],
      [
        'a member off the allowlist',
        { ok: false, kind: 'review', reviewReason: 'allowlist_removed' },
        'needs_review',
      ],
      [
        'a closed market valve',
        { ok: false, kind: 'hold', holdReason: 'settlements_paused' },
        'reserved',
      ],
    ])('given %s > then nothing is signed', async (_label, member, state) => {
      const h = harness({ member });
      const row = await seeded(h);

      await h.sender.tick();

      expect(h.ledger.get(row._id).solana_claim_state).toBe(state);
      expect(h.chain.sent).toEqual([]);
      expect(h.events).not.toContain('rpc:simulateUnsignedTransaction');
    });

    it('given a row whose stored tuple no longer matches its consent > then T6 consent_invalid sets the latch', async () => {
      const h = harness();
      const row = await seeded(h, { solana_amount_atomic: '3972031' });

      await h.sender.tick();

      expect(h.ledger.get(row._id)).toMatchObject({
        solana_claim_state: 'needs_review',
        solana_review_reason: 'consent_invalid',
      });
      expect(h.latch.recordCause).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'consent_invalid',
          key: `consent_invalid:${String(row._id)}`,
          setBy: 'sender',
        }),
      );
      expect(h.alerts.payoutNeedsReview).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'consent_invalid' }),
      );
      expect(h.chain.sent).toEqual([]);
    });

    it('given a row bound to another deployment > then T6 deployment_mismatch sets the latch', async () => {
      const h = harness();
      const row = await seeded(h, {
        solana_vault_token_account: fixture.recipientTokenAccount,
      });

      await h.sender.tick();

      expect(h.ledger.get(row._id).solana_review_reason).toBe(
        'deployment_mismatch',
      );
      expect(h.latch.recordCause).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'deployment_mismatch' }),
      );
    });

    it('given a paused program > then T3 program_paused retries in 60 s', async () => {
      const h = harness();
      h.chain.confirmed.set(
        fixture.vault,
        vaultAccount(fixture, { paused: true }),
      );
      const row = await seeded(h);

      await h.sender.tick();

      expect(h.ledger.get(row._id)).toMatchObject({
        solana_claim_state: 'reserved',
        solana_hold_reason: 'program_paused',
        solana_next_attempt_at: new Date(T0.getTime() + 60_000),
      });
    });

    it('given a vault below the amount > then T3 vault_low and the alert', async () => {
      const h = harness();
      h.chain.confirmed.set(fixture.vaultTokenAccount, tokenAccount(1n));
      const row = await seeded(h);

      await h.sender.tick();

      expect(h.ledger.get(row._id).solana_hold_reason).toBe('vault_low');
      // The observed balance and the configured limit, as the watcher sends them.
      expect(h.alerts.balanceLow).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'vault_low',
          cluster: 'devnet',
          balance: 1n,
          threshold: 1_000_000n,
        }),
      );
    });

    it('given a fee payer at or below its minimum > then T3 fee_payer_low and the alert', async () => {
      const h = harness();
      h.chain.confirmed.set(
        fixture.feePayer.address,
        systemAccount(10_000_000n),
      );
      const row = await seeded(h);

      await h.sender.tick();

      expect(h.ledger.get(row._id).solana_hold_reason).toBe('fee_payer_low');
      expect(h.alerts.balanceLow).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'fee_payer_low',
          balance: 10_000_000n,
          threshold: 10_000_000n,
        }),
      );
    });

    it('given a vault whose claim authority is not our signer > then the row is held and the sender stops', async () => {
      const h = harness();
      h.chain.confirmed.set(
        fixture.vault,
        vaultAccount(fixture, { claimAuthority: fixture.feePayer.address }),
      );
      const first = await seeded(h);
      const second = await seeded(h);

      await h.sender.tick();

      expect(h.ledger.get(first._id).solana_hold_reason).toBe(
        'config_mismatch',
      );
      expect(h.ledger.get(second._id).solana_claim_state).toBe('reserved');
      expect(h.ledger.get(second._id).solana_hold_reason).toBeUndefined();
      expect(h.chain.sent).toEqual([]);
    });

    it('given every allowed attempt used > then T6 attempts_exhausted', async () => {
      const h = harness();
      const row = await seeded(h, { solana_attempt_limit: 0 });

      await h.sender.tick();

      expect(h.ledger.get(row._id).solana_review_reason).toBe(
        'attempts_exhausted',
      );
    });

    it('given the receipt already exists at confirmed > then T5 with no attempt and no broadcast', async () => {
      const h = harness();
      const row = await seeded(h);
      h.chain.confirmed.set(
        row.solana_receipt_address!,
        await receiptAccount(row),
      );

      await h.sender.tick();

      const stored = h.ledger.get(row._id);
      expect(stored.solana_claim_state).toBe('submitted');
      expect(stored.solana_receipt_seen_at).toEqual(T0);
      expect(stored.solana_attempts).toBeUndefined();
      expect(h.chain.sent).toEqual([]);
    });

    it('given an RPC timeout fetching the blockhash > then T3 rpc_error and no attempt', async () => {
      const h = harness();
      h.chain.failing.add('getLatestBlockhash');
      const row = await seeded(h);

      await h.sender.tick();

      expect(h.ledger.get(row._id)).toMatchObject({
        solana_claim_state: 'reserved',
        solana_hold_reason: 'rpc_error',
      });
      expect(h.ledger.get(row._id).solana_attempts).toBeUndefined();
    });

    it('given the sender brake closes while signing > then T3 settlements_paused and nothing is persisted', async () => {
      const h = harness();
      const row = await seeded(h);
      h.members.check.mockImplementation(async () => {
        h.env.SOLANA_WITHDRAW_SENDER_ENABLED = 'false';
        return { ok: true };
      });

      await h.sender.tick();

      expect(h.ledger.get(row._id).solana_hold_reason).toBe(
        'settlements_paused',
      );
      expect(h.ledger.get(row._id).solana_attempts).toBeUndefined();
      expect(h.chain.sent).toEqual([]);
    });
  });

  describe('the signed wire check (§9.1 step 6)', () => {
    const thief = () => address(testKey('thief').address);
    const buildWith = (
      change: (
        input: Parameters<typeof buildClaimTransaction>[0],
      ) => Parameters<typeof buildClaimTransaction>[0],
    ) =>
      jest
        .mocked(buildClaimTransaction)
        .mockImplementationOnce((input) =>
          sdk.buildClaimTransaction(change(input)),
        );
    const decodeAs = (change: Record<string, unknown>) =>
      jest
        .mocked(decodeClaimWire)
        .mockImplementationOnce((wire, program): ClaimWireResult => {
          const decoded = sdk.decodeClaimWire(wire, program);
          return decoded.ok
            ? { ok: true, tuple: { ...decoded.tuple, ...change } }
            : decoded;
        });

    it.each<[string, () => void]>([
      [
        'another recipient',
        () => buildWith((input) => ({ ...input, recipient: thief() })),
      ],
      [
        'another expires_at',
        () =>
          buildWith((input) => ({ ...input, expiresAt: input.expiresAt + 1n })),
      ],
      ['another fee payer', () => decodeAs({ feePayer: thief() })],
      ['another claim authority', () => decodeAs({ claimAuthority: thief() })],
    ])(
      'given a signed wire with %s > then T6 simulation_rejected and the latch; nothing is persisted or sent',
      async (_label, tamper) => {
        const h = harness();
        const row = await seeded(h);
        tamper();

        await h.sender.tick();

        const stored = h.ledger.get(row._id);
        expect(stored).toMatchObject({
          solana_claim_state: 'needs_review',
          solana_review_reason: 'simulation_rejected',
        });
        expect(stored.solana_attempts).toBeUndefined();
        expect(h.events).not.toContain('ledger:persist');
        expect(h.chain.sent).toEqual([]);
        expect(h.latch.recordCause).toHaveBeenCalledWith(
          expect.objectContaining({
            reason: 'bug',
            key: `bug:wire_mismatch:${String(row._id)}`,
            setBy: 'sender',
          }),
        );
        expect(h.alerts.payoutNeedsReview).toHaveBeenCalledWith(
          expect.objectContaining({ reason: 'simulation_rejected' }),
        );
      },
    );
  });

  describe('unsigned simulation classes (§9.1 step 5)', () => {
    const programError = (code: number) => ({
      err: { InstructionError: [3, { Custom: code }] },
      unitsConsumed: 20_000n,
      logs: [],
    });

    it('given retry (6012) > then T3 due now with sim_retries + 1', async () => {
      const h = harness();
      h.chain.simulation = programError(6012);
      const row = await seeded(h, { solana_sim_retries: 1 });

      await h.sender.tick();

      expect(h.ledger.get(row._id)).toMatchObject({
        solana_claim_state: 'reserved',
        solana_next_attempt_at: T0,
        solana_sim_retries: 2,
      });
      expect(h.ledger.get(row._id).solana_hold_reason).toBeUndefined();
    });

    it('given the fifth retry > then T6 simulation_rejected', async () => {
      const h = harness();
      h.chain.simulation = programError(6012);
      const row = await seeded(h, { solana_sim_retries: 4 });

      await h.sender.tick();

      expect(h.ledger.get(row._id).solana_review_reason).toBe(
        'simulation_rejected',
      );
    });

    it('given day cap (6011) > then T3 day_cap until the next UTC midnight plus 60 s', async () => {
      const h = harness();
      h.chain.simulation = programError(6011);
      const row = await seeded(h);

      await h.sender.tick();

      expect(h.ledger.get(row._id)).toMatchObject({
        solana_hold_reason: 'day_cap',
        solana_next_attempt_at: new Date('2026-10-04T00:01:00.000Z'),
      });
    });

    it('given a bug-class error (6013) > then T6 simulation_rejected and the latch', async () => {
      const h = harness();
      h.chain.simulation = programError(6013);
      const row = await seeded(h);

      await h.sender.tick();

      expect(h.ledger.get(row._id).solana_review_reason).toBe(
        'simulation_rejected',
      );
      expect(h.latch.recordCause).toHaveBeenCalledWith(
        expect.objectContaining({ setBy: 'sender' }),
      );
    });

    it('given a config-class error (6001) > then T3 config_mismatch and the latch', async () => {
      const h = harness();
      h.chain.simulation = programError(6001);
      const row = await seeded(h);

      await h.sender.tick();

      expect(h.ledger.get(row._id).solana_hold_reason).toBe('config_mismatch');
      expect(h.latch.recordCause).toHaveBeenCalled();
    });

    it('given already_claimed (Custom 0 at the claim index) > then T5', async () => {
      const h = harness();
      h.chain.simulation = programError(0);
      const row = await seeded(h);

      await h.sender.tick();

      expect(h.ledger.get(row._id)).toMatchObject({
        solana_claim_state: 'submitted',
        solana_receipt_seen_at: T0,
      });
    });
  });

  describe('broadcast outcomes (§9.1 step 7)', () => {
    it('given a definitive preflight rejection > then preflight_rejected with its code, still submitted', async () => {
      const h = harness();
      const row = await seeded(h);
      h.chain.sendError = new SolanaRpcError(
        'rpc',
        'Solana RPC sendTransaction error -32002',
        {
          code: -32002,
          transactionError: { InstructionError: [3, { Custom: 6016 }] },
        },
      );

      await h.sender.tick();

      const stored = h.ledger.get(row._id);
      expect(stored.solana_claim_state).toBe('submitted');
      expect(stored.solana_attempts?.[0]).toMatchObject({
        outcome: 'preflight_rejected',
        error_code: 6016,
        error_name: 'InsufficientVaultBalance',
      });
    });

    it('given a network error on send > then send_unknown, still submitted', async () => {
      const h = harness();
      const row = await seeded(h);
      h.chain.sendError = new SolanaRpcError(
        'timeout',
        'Solana RPC sendTransaction timed out',
      );

      await h.sender.tick();

      expect(h.ledger.get(row._id).solana_attempts?.[0].outcome).toBe(
        'send_unknown',
      );
    });
  });

  describe('post-commit kick (§9 table)', () => {
    const cronEnv = process.env.CRON_ENABLED;
    afterEach(() => {
      if (cronEnv === undefined) delete process.env.CRON_ENABLED;
      else process.env.CRON_ENABLED = cronEnv;
    });

    it('on the cron owner > then runs one tick now', async () => {
      process.env.CRON_ENABLED = 'true';
      const h = harness();
      const row = await seeded(h);

      h.sender.kick();
      h.sender.kick(); // a kick while a tick runs is a no-op (the busy flag)

      // The kicked tick starts synchronously; wait for it to finish.
      expect(h.heartbeat.record).toHaveBeenCalledTimes(1);
      await expect(h.heartbeat.record.mock.results[0].value).resolves.toBe(
        'ran',
      );
      expect(h.ledger.get(row._id).solana_claim_state).toBe('submitted');
      expect(h.chain.sent).toHaveLength(1);
    });

    it('off the cron owner (the production web service) > then does nothing', async () => {
      process.env.CRON_ENABLED = 'false';
      const h = harness();
      await seeded(h);

      h.sender.kick();
      await new Promise((resolve) => setImmediate(resolve));

      expect(h.heartbeat.record).not.toHaveBeenCalled();
      expect(h.chain.sent).toEqual([]);
    });

    it('never rejects, even when the tick fails', async () => {
      process.env.CRON_ENABLED = 'true';
      const h = harness();
      h.heartbeat.record.mockRejectedValueOnce(new Error('boom'));
      jest
        .spyOn(
          (h.sender as unknown as { logger: { error: () => void } }).logger,
          'error',
        )
        .mockImplementation(() => undefined);

      expect(() => h.sender.kick()).not.toThrow();
      await new Promise((resolve) => setImmediate(resolve));
    });
  });

  it('never logs the RPC URL, a wallet address or a signature', async () => {
    const h = harness();
    const logged: string[] = [];
    const spies = (['log', 'warn', 'error', 'debug'] as const).map((level) =>
      jest
        .spyOn(
          (
            h.sender as unknown as {
              logger: Record<string, (m: string) => void>;
            }
          ).logger,
          level,
        )
        .mockImplementation((message: string) => {
          logged.push(String(message));
        }),
    );
    await seeded(h, { solana_amount_atomic: '3972031' });
    h.chain.sendError = new SolanaRpcError('timeout', 'x');
    await seeded(h);

    await h.sender.tick();

    const text = logged.join('\n');
    expect(text).not.toMatch(/rpc\.example|key-abc123/);
    expect(text).not.toContain(fixture.recipient.address);
    expect(text).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{43,88}/);
    spies.forEach((spy) => spy.mockRestore());
  });
});
