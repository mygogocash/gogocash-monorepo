import { Types } from 'mongoose';

import { loadSolanaRailConfig } from './solana-rail-config';
import {
  solanaAdminRailView,
  solanaAdminRowView,
  type SolanaAdminRailViewInput,
} from './solana-admin-views';

/**
 * #2991 — the admin row view and the `GET rail` body (contract v0 §7.3,
 * "Admin row view and GET rail body"). Pure.
 */
const NOW = new Date('2026-10-03T06:00:00.000Z');
const ID = new Types.ObjectId('cddbbad6db231771bc0060be');
const USER = new Types.ObjectId('64f0000000000000004a9011');
const SIG = '5'.repeat(88);
const BLOCKHASH = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';

function row(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    _id: ID,
    user_id: USER,
    market: 'TH',
    method: 'solana_usdc',
    status: 'pending',
    createdAt: new Date('2026-10-03T05:00:00.000Z'),
    solana_cluster: 'devnet',
    solana_claim_state: 'needs_review',
    solana_review_reason: 'attempts_exhausted',
    solana_payout_id: 'ab'.repeat(32),
    solana_recipient: 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4',
    solana_receipt_address: '3abi6WfgCceNoMX3Gq5HcqhBePA6T6oNuy7ahhWUQNJR',
    solana_amount_atomic: '2673002',
    solana_deducted_minor: '10000',
    solana_fee_minor: '1000',
    solana_attempt_limit: 5,
    solana_sim_retries: 0,
    solana_consent_message: Buffer.from('consent bytes'),
    solana_consent_signature: 'consent-signature-base58',
    solana_consent_nonce: '75443685f715416cc93848184b356559',
    solana_attempts: [
      {
        n: 1,
        signature: SIG,
        blockhash: BLOCKHASH,
        last_valid_block_height: '1000',
        expires_at: 1_790_910_565,
        wire_base64: 'AQIDBAUG',
        created_at: new Date('2026-10-03T05:00:01.000Z'),
        broadcast_at: null,
        outcome: 'dead',
      },
    ],
    ...extra,
  };
}

describe('solanaAdminRowView (contract v0 §7.3)', () => {
  it('returns exactly the §7.3 row view fields', () => {
    expect(solanaAdminRowView(row(), NOW)).toEqual({
      withdrawal_id: 'cddbbad6db231771bc0060be',
      user_id: '64f0000000000000004a9011',
      market: 'TH',
      cluster: 'devnet',
      status: 'pending',
      claim_state: 'needs_review',
      hold_reason: null,
      review_reason: 'attempts_exhausted',
      payout_id: 'ab'.repeat(32),
      recipient: 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4',
      amount_atomic: '2673002',
      deducted_minor: '10000',
      fee_minor: '1000',
      attempt_limit: 5,
      sim_retries: 0,
      lease_live: false,
      attempts: [
        {
          n: 1,
          signature: SIG,
          blockhash: BLOCKHASH,
          last_valid_block_height: '1000',
          expires_at: 1_790_910_565,
          created_at: '2026-10-03T05:00:01.000Z',
          broadcast_at: null,
          outcome: 'dead',
          error_code: null,
          error_name: null,
        },
      ],
      receipt_address: '3abi6WfgCceNoMX3Gq5HcqhBePA6T6oNuy7ahhWUQNJR',
      signature: null,
      landed_by_foreign_tx: false,
      finalized_at: null,
      released_at: null,
      created_at: '2026-10-03T05:00:00.000Z',
    });
  });

  it('never contains the wire bytes, the consent message, its signature or its nonce', () => {
    const text = JSON.stringify(solanaAdminRowView(row(), NOW));
    expect(text).not.toContain('AQIDBAUG');
    expect(text).not.toContain('wire_base64');
    expect(text).not.toContain('consent');
    expect(text).not.toContain('75443685f715416cc93848184b356559');
  });

  it('reports a lease as live only while solana_lease_until is in the future', () => {
    const live = solanaAdminRowView(
      row({
        solana_claim_state: 'sending',
        solana_lease_owner: 'worker-1',
        solana_lease_until: new Date(NOW.getTime() + 1),
      }),
      NOW,
    );
    const expired = solanaAdminRowView(
      row({ solana_lease_until: new Date(NOW.getTime()) }),
      NOW,
    );
    expect(live.lease_live).toBe(true);
    expect(expired.lease_live).toBe(false);
    expect(JSON.stringify(live)).not.toContain('worker-1');
  });

  it('shows a finalized row with its landing and attempt errors', () => {
    const view = solanaAdminRowView(
      row({
        status: 'paid',
        solana_claim_state: 'finalized',
        solana_review_reason: undefined,
        solana_signature: SIG,
        solana_finalized_at: new Date('2026-10-03T05:10:00.000Z'),
        solana_attempts: [
          {
            n: 1,
            signature: SIG,
            blockhash: BLOCKHASH,
            last_valid_block_height: '1000',
            expires_at: 1_790_910_565,
            wire_base64: 'AQID',
            created_at: new Date('2026-10-03T05:00:01.000Z'),
            broadcast_at: new Date('2026-10-03T05:00:02.000Z'),
            outcome: 'failed',
            error_code: 6010,
            error_name: 'ExceedsMaxPerClaim',
          },
        ],
      }),
      NOW,
    );
    expect(view).toMatchObject({
      status: 'paid',
      claim_state: 'finalized',
      review_reason: null,
      signature: SIG,
      finalized_at: '2026-10-03T05:10:00.000Z',
    });
    expect(view.attempts[0]).toMatchObject({
      broadcast_at: '2026-10-03T05:00:02.000Z',
      outcome: 'failed',
      error_code: 6010,
      error_name: 'ExceedsMaxPerClaim',
    });
  });

  it('marks a foreign landing and tolerates missing optional fields as null', () => {
    const view = solanaAdminRowView(
      {
        _id: ID,
        user_id: USER,
        solana_landed_by_foreign_tx: true,
      },
      NOW,
    );
    expect(view).toMatchObject({
      market: null,
      claim_state: null,
      attempts: [],
      attempt_limit: null,
      sim_retries: null,
      landed_by_foreign_tx: true,
      created_at: null,
    });
  });
});

describe('solanaAdminRailView (contract v0 §7.3)', () => {
  const config = {
    ...loadSolanaRailConfig({}),
    brakes: { enabled: true, requests: true, sender: false, reconciler: true },
    cluster: 'devnet' as const,
    programId: 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje',
    vault: 'BQyRg4RpUM1HjmQQU3oP9qfYD4ZPbW4q5gx4cXYGwbgN',
  };

  function input(
    extra: Partial<SolanaAdminRailViewInput> = {},
  ): SolanaAdminRailViewInput {
    return {
      config,
      settlements: true,
      incomplete: [],
      attested: true,
      latch: {
        halted: true,
        reason: 'vault_config_changed',
        at: new Date('2026-10-03T05:30:00.000Z'),
        version: 3,
        causes: [
          {
            key: 'vault_config_changed:a:b:c:1:2',
            reason: 'vault_config_changed',
            at: new Date('2026-10-03T05:30:00.000Z'),
            set_by: 'watcher',
            evidence: { observed_slot: '990', max_per_day: '2' },
          },
        ],
      },
      observation: {
        observedAt: new Date('2026-10-03T05:59:00.000Z'),
        paused: false,
        vaultBalanceAtomic: '50000000',
        feePayerLamports: '5000000000',
        maxPerClaim: '5000000',
        maxPerDay: '20000000',
        currentDay: '20729',
        claimedToday: '3972030',
      },
      outstandingAtomic: 7_944_060n,
      needsReviewCount: 1,
      heartbeatAgeSeconds: {
        solana_sender: 4,
        solana_reconciler: null,
        solana_watcher: 61,
      },
      ...extra,
    };
  }

  it('returns exactly the §7.3 GET rail body', () => {
    expect(solanaAdminRailView(input())).toEqual({
      flags: {
        enabled: true,
        requests: true,
        sender: false,
        reconciler: true,
        settlements: true,
      },
      cluster: 'devnet',
      program_id: 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje',
      vault: 'BQyRg4RpUM1HjmQQU3oP9qfYD4ZPbW4q5gx4cXYGwbgN',
      onchain_paused: false,
      vault_balance_atomic: '50000000',
      fee_payer_lamports: '5000000000',
      max_per_claim: '5000000',
      max_per_day: '20000000',
      day: 20729,
      claimed_today: '3972030',
      outstanding_atomic: '7944060',
      needs_review_count: 1,
      latch: {
        halted: true,
        reason: 'vault_config_changed',
        at: '2026-10-03T05:30:00.000Z',
        version: 3,
        causes: [
          {
            reason: 'vault_config_changed',
            at: '2026-10-03T05:30:00.000Z',
            set_by: 'watcher',
            evidence: { observed_slot: '990', max_per_day: '2' },
          },
        ],
      },
      config: { complete: true, missing: [] },
      heartbeat_age_seconds: {
        solana_sender: 4,
        solana_reconciler: null,
        solana_watcher: 61,
      },
      observed_at: '2026-10-03T05:59:00.000Z',
    });
  });

  it('reports unknown values as null: no observation, no latch document, no rail config', () => {
    const view = solanaAdminRailView(
      input({
        config: loadSolanaRailConfig({}),
        incomplete: ['SOLANA_CLUSTER', 'environment_attestation'],
        attested: false,
        latch: null,
        observation: null,
        outstandingAtomic: null,
        needsReviewCount: 0,
      }),
    );
    expect(view).toMatchObject({
      cluster: null,
      program_id: null,
      vault: null,
      onchain_paused: null,
      vault_balance_atomic: null,
      fee_payer_lamports: null,
      max_per_claim: null,
      max_per_day: null,
      day: null,
      claimed_today: null,
      outstanding_atomic: null,
      latch: { halted: false, reason: null, at: null, version: 0, causes: [] },
      config: {
        complete: false,
        missing: ['SOLANA_CLUSTER', 'environment_attestation'],
      },
      observed_at: null,
    });
  });

  it.each([
    ['without a halted flag', { version: 4, causes: [] }],
    ['with halted null', { halted: null, version: 4, causes: [] }],
  ])(
    'shows a latch document %s as halted, as the gates read it (§7.8 fails closed)',
    (_label, latch) => {
      const view = solanaAdminRailView(input({ latch: latch as never }));
      expect(view.latch).toMatchObject({ halted: true, version: 4 });
    },
  );

  it('shows a latch document that says halted: false as clear', () => {
    const view = solanaAdminRailView(
      input({ latch: { halted: false, version: 5, causes: [] } }),
    );
    expect(view.latch).toEqual({
      halted: false,
      reason: null,
      at: null,
      version: 5,
      causes: [],
    });
  });

  it('is never complete without attestation, even with no missing name', () => {
    expect(
      solanaAdminRailView(input({ attested: false })).config.complete,
    ).toBe(false);
  });

  it('never carries the RPC URL, a keypair or the cause key', () => {
    const view = JSON.stringify(
      solanaAdminRailView(
        input({
          config: {
            ...config,
            rpcProviderLabel: 'helius-devnet',
          },
        }),
      ),
    );
    expect(view).not.toMatch(/https?:\/\//);
    expect(view).not.toContain('KEYPAIR');
    expect(view).not.toContain('vault_config_changed:a:b:c');
  });
});
