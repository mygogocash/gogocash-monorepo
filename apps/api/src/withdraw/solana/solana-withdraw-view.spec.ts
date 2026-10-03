import { Types } from 'mongoose';

import { WithdrawSchema } from '../schemas/withdraw.schema';
import {
  projectWithdrawRowForDataExport,
  projectWithdrawRowForMember,
  projectWithdrawRowsForMember,
  solanaWithdrawStatusView,
} from './solana-withdraw-view';

const ID = new Types.ObjectId('cddbbad6db231771bc0060be');
const RECIPIENT = 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4';
const RECEIPT = '8ozizdVK9uxjW7HSYXVyquw3Yn2BfNLkPTPLByfieR62';
const SIGNATURE =
  '5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru';
const CREATED = new Date('2026-10-02T06:21:10.000Z');
const FINALIZED = new Date('2026-10-02T06:22:00.000Z');

function row(overrides: Record<string, unknown> = {}) {
  return {
    _id: ID,
    user_id: new Types.ObjectId(),
    method: 'solana_usdc',
    withdraw_mode: 'solana_claim',
    status: 'pending',
    currency: 'THB',
    amount_total: 100,
    amount_net: 90,
    createdAt: CREATED,
    solana_cluster: 'devnet',
    solana_recipient: RECIPIENT,
    solana_amount_atomic: '2673002',
    solana_deducted_minor: '10000',
    solana_fee_minor: '1000',
    solana_receipt_address: RECEIPT,
    solana_claim_state: 'submitted',
    solana_consent_message: Buffer.from('message bytes'),
    solana_consent_signature: SIGNATURE,
    solana_consent_nonce: '75443685f715416cc93848184b356559',
    solana_payout_id: 'c'.repeat(64),
    solana_attempts: [{ n: 1, signature: SIGNATURE, wire_base64: 'AAAA' }],
    solana_lease_owner: 'sender-1',
    solana_hold_reason: 'rpc_error',
    solana_review_reason: 'attempts_exhausted',
    ...overrides,
  };
}

describe('Solana withdraw views (contract v0 §7.1, §8.3)', () => {
  describe('solanaWithdrawStatusView (GET withdrawals/:id)', () => {
    it('renders the §7.1 example exactly for a submitted row', () => {
      expect(solanaWithdrawStatusView(row())).toEqual({
        withdrawal_id: 'cddbbad6db231771bc0060be',
        status: 'pending',
        claim_state: 'submitted',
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
        created_at: '2026-10-02T06:21:10.000Z',
        finalized_at: null,
        next_poll_ms: 3000,
      });
    });

    it.each([
      ['reserved', 'processing', 5000],
      ['sending', 'processing', 5000],
      ['submitted', 'processing', 3000],
      ['needs_review', 'processing', 60000],
      ['finalized', 'paid', null],
      ['released', 'cancelled', null],
    ])('%s > display %s, next poll %s', (state, display, poll) => {
      const view = solanaWithdrawStatusView(row({ solana_claim_state: state }));
      expect(view.display_state).toBe(display);
      expect(view.next_poll_ms).toBe(poll);
    });

    it('finalized by our signature on devnet > receipt, signature and a tx explorer link with ?cluster=devnet', () => {
      const view = solanaWithdrawStatusView(
        row({
          status: 'paid',
          solana_claim_state: 'finalized',
          solana_signature: SIGNATURE,
          solana_finalized_at: FINALIZED,
        }),
      );
      expect(view).toMatchObject({
        receipt_address: RECEIPT,
        signature: SIGNATURE,
        explorer_url: `https://explorer.solana.com/tx/${SIGNATURE}?cluster=devnet`,
        finalized_at: '2026-10-02T06:22:00.000Z',
      });
    });

    it('finalized by a foreign transaction on mainnet > no signature, the receipt address link, no cluster suffix', () => {
      const view = solanaWithdrawStatusView(
        row({
          status: 'paid',
          solana_cluster: 'mainnet',
          solana_claim_state: 'finalized',
          solana_signature: SIGNATURE,
          solana_landed_by_foreign_tx: true,
          solana_finalized_at: FINALIZED,
        }),
      );
      expect(view).toMatchObject({
        receipt_address: RECEIPT,
        signature: null,
        explorer_url: `https://explorer.solana.com/address/${RECEIPT}`,
      });
    });

    it('never returns hold or review reasons, consent bytes, attempts or the payout id', () => {
      const text = JSON.stringify(
        solanaWithdrawStatusView(row({ solana_claim_state: 'needs_review' })),
      );
      for (const secret of [
        'rpc_error',
        'attempts_exhausted',
        'AAAA',
        'c'.repeat(64),
        '75443685f715416cc93848184b356559',
        'sender-1',
      ]) {
        expect(text).not.toContain(secret);
      }
      expect(text).not.toContain(SIGNATURE);
    });

    it('an unknown stored state > display null, no poll hint (never invents a state)', () => {
      const view = solanaWithdrawStatusView(
        row({ solana_claim_state: 'weird' }),
      );
      expect(view.display_state).toBeNull();
      expect(view.next_poll_ms).toBeNull();
    });
  });

  describe('projectWithdrawRowForMember (legacy member lists)', () => {
    it('drops consent bytes, signatures, attempts, payout id, lease and review fields from a Solana row', () => {
      const projected = projectWithdrawRowForMember(row());
      const keys = Object.keys(projected).filter((key) =>
        key.startsWith('solana_'),
      );
      expect(keys.sort()).toEqual([
        'solana_claim_state',
        'solana_cluster',
        'solana_display_state',
      ]);
      expect(projected).toMatchObject({
        method: 'solana_usdc',
        status: 'pending',
        amount_total: 100,
        solana_claim_state: 'submitted',
        solana_cluster: 'devnet',
        solana_display_state: 'processing',
      });
      expect(JSON.stringify(projected)).not.toContain(SIGNATURE);
    });

    it('leaves a bank row exactly as it was (same object)', () => {
      const bank = {
        _id: new Types.ObjectId(),
        method: 'bank_transfer',
        status: 'pending',
        account_number: '1234',
      };
      expect(projectWithdrawRowForMember(bank)).toBe(bank);
    });

    it('strips stray solana_* fields from any other row too', () => {
      const odd = { method: 'bank_transfer', solana_attempts: [{ n: 1 }] };
      expect(projectWithdrawRowForMember(odd)).toEqual({
        method: 'bank_transfer',
      });
    });

    it('passes null and arrays through, and maps a list', () => {
      expect(projectWithdrawRowForMember(null)).toBeNull();
      const out = projectWithdrawRowsForMember([row(), { method: 'x' }]);
      expect(out).toHaveLength(2);
      expect(out[0]).not.toHaveProperty('solana_consent_message');
    });
  });
  describe('projectWithdrawRowForDataExport (PDPA access export)', () => {
    /** Operational internals and staff evidence: never the member's own data. */
    const WITHHELD = [
      'solana_slot_active',
      'solana_lease_owner',
      'solana_lease_until',
      'solana_next_attempt_at',
      'solana_hold_reason',
      'solana_review_reason',
      'solana_attempt_limit',
      'solana_sim_retries',
      'solana_receipt_seen_at',
      'solana_release_proof',
    ];

    function exportRow() {
      return row({
        solana_claim_state: 'needs_review',
        solana_consent_domain: 'app-staging.gogocash.co',
        solana_consent_uri: 'https://app-staging.gogocash.co',
        solana_consent_issued_at_ms: CREATED.getTime(),
        solana_consent_expiration_ms: CREATED.getTime() + 300_000,
        solana_consented_at: CREATED,
        solana_challenge_id: 'bc01b9050c0f77c14430cea2',
        solana_attempts: [
          {
            n: 1,
            signature: SIGNATURE,
            blockhash: 'EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N',
            last_valid_block_height: '123',
            expires_at: 1_790_000_000,
            wire_base64: 'AQID-signed-transaction',
            created_at: CREATED,
            broadcast_at: CREATED,
            outcome: 'broadcast',
            error_code: null,
            error_name: null,
          },
        ],
        solana_slot_active: true,
        solana_lease_until: FINALIZED,
        solana_next_attempt_at: FINALIZED,
        solana_attempt_limit: 5,
        solana_sim_retries: 0,
        solana_receipt_seen_at: FINALIZED,
        solana_release_proof: {
          acknowledged_by: 'admin-7',
          reason: 'staff note about the member',
          rpc_provider_label: 'helius',
        },
      });
    }

    it('keeps the member consent evidence, recipient, amounts and receipt', () => {
      const projected = projectWithdrawRowForDataExport(exportRow()) as Record<
        string,
        unknown
      >;
      expect(projected).toMatchObject({
        method: 'solana_usdc',
        status: 'pending',
        amount_total: 100,
        solana_cluster: 'devnet',
        solana_recipient: RECIPIENT,
        solana_amount_atomic: '2673002',
        solana_deducted_minor: '10000',
        solana_fee_minor: '1000',
        solana_receipt_address: RECEIPT,
        solana_claim_state: 'needs_review',
        solana_consent_signature: SIGNATURE,
        solana_consent_nonce: '75443685f715416cc93848184b356559',
        solana_consent_domain: 'app-staging.gogocash.co',
        solana_consent_uri: 'https://app-staging.gogocash.co',
        solana_consent_issued_at_ms: CREATED.getTime(),
        solana_consent_expiration_ms: CREATED.getTime() + 300_000,
        solana_consented_at: CREATED,
        solana_challenge_id: 'bc01b9050c0f77c14430cea2',
        solana_payout_id: 'c'.repeat(64),
      });
      expect(projected.solana_consent_message).toEqual(
        Buffer.from('message bytes'),
      );
    });

    it('drops hold and review reasons, the lease, staff release evidence and attempt wire bytes', () => {
      const projected = projectWithdrawRowForDataExport(exportRow()) as Record<
        string,
        unknown
      >;
      for (const field of WITHHELD) expect(projected).not.toHaveProperty(field);
      expect(projected.solana_attempts).toEqual([
        {
          n: 1,
          signature: SIGNATURE,
          created_at: CREATED,
          broadcast_at: CREATED,
          outcome: 'broadcast',
        },
      ]);
      const text = JSON.stringify(projected);
      for (const secret of [
        'AQID-signed-transaction',
        'sender-1',
        'rpc_error',
        'attempts_exhausted',
        'staff note about the member',
        'admin-7',
      ]) {
        expect(text).not.toContain(secret);
      }
    });

    it('classifies every solana_* schema path: exported unless listed as withheld', () => {
      const paths = Object.keys(WithdrawSchema.paths).filter((path) =>
        path.startsWith('solana_'),
      );
      expect(paths.length).toBeGreaterThan(40);
      const seeded = Object.fromEntries(
        paths.map((path) => [path, `value-of-${path}`]),
      );
      const projected = projectWithdrawRowForDataExport({
        _id: ID,
        method: 'solana_usdc',
        ...seeded,
        solana_attempts: [],
      }) as Record<string, unknown>;
      for (const path of paths) {
        expect({ path, kept: path in projected }).toEqual({
          path,
          kept: !WITHHELD.includes(path),
        });
      }
    });

    it('leaves a bank row exactly as it was (same object)', () => {
      const bank = {
        _id: new Types.ObjectId(),
        method: 'bank_transfer',
        status: 'paid',
        account_number: '1234',
        chain_record_lease_owner: 'legacy',
      };
      expect(projectWithdrawRowForDataExport(bank)).toBe(bank);
    });
  });
});
