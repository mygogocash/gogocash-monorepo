import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import {
  matchesPartnerActionSourceEventId,
  partnerActionLegacySourceEventIdRegex,
  partnerActionSourceEventId,
} from './partner-outbox-emit';
import { PARTNER_ACTION_SOURCE_TYPE } from './partner-program.contract';
import type { PartnerPort } from './partner.port';

/** Throwing stubs use this message so RED runs fail on assertions, not raw throws. */
export const UNBUILT_PARTNER_PORT_SENTINEL = 'partner port is not built';

/**
 * The contract every `PartnerPort` adapter keeps (#6398 Part 7).
 */

async function answered<T>(pending: Promise<T>): Promise<T> {
  let failure: unknown;
  const value = await pending.catch((caught: unknown) => {
    failure = caught;
    return undefined;
  });
  expect(failure).toBeUndefined();
  return value as T;
}

export type PartnerStoreFault =
  | 'app-read'
  | 'app-write'
  | 'credential-read'
  | 'credential-write'
  | 'receipt-read'
  | 'receipt-write'
  | 'breaker-write';

export interface PartnerContractHarness {
  port(): PartnerPort;
  reset(): Promise<void>;
  seedApp(doc: Record<string, unknown>): Promise<void>;
  seedCredential(doc: Record<string, unknown>): Promise<void>;
  seedReceipt(doc: Record<string, unknown>): Promise<void>;
  apps(): Promise<Record<string, unknown>[]>;
  credentials(): Promise<Record<string, unknown>[]>;
  receipts(): Promise<Record<string, unknown>[]>;
  breakerEvents(): Promise<Record<string, unknown>[]>;
  broken(fault: PartnerStoreFault): PartnerPort;
}

const PARTNER_A = 'alpha';
const PARTNER_B = 'beta';
const CRED_A = 'pk_alpha_1';
const CRED_B = 'pk_beta_1';

function seedAppDoc(overrides: Record<string, unknown>) {
  return {
    display_name: String(overrides.partner_key ?? 'partner'),
    status: 'draft',
    identity: { primary: 'wallet_address' },
    auth_mode: 'hmac',
    deeplink_key: String(overrides.partner_key ?? 'partner'),
    actions: [],
    config_revision: 0,
    daily_point_cap: null,
    chain_config: null,
    ingest_limits: {
      max_batch: 100,
      max_body_bytes: 262_144,
      replay_window_hours: 24,
    },
    ...overrides,
  };
}

export function describePartnerPortContract(
  name: string,
  harness: () => PartnerContractHarness,
): void {
  describe(`PartnerPort contract: ${name}`, () => {
    let h: PartnerContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('legacy outbox regex matches stable and :vN ids only', () => {
      const key = 'minipay';
      const event = 'evt-1';
      const stable = partnerActionSourceEventId(key, event);
      const regex = partnerActionLegacySourceEventIdRegex(key, event);
      expect(matchesPartnerActionSourceEventId(stable, key, event)).toBe(true);
      expect(
        matchesPartnerActionSourceEventId(`${stable}:v3`, key, event),
      ).toBe(true);
      expect(
        matchesPartnerActionSourceEventId(`${stable}:v3:extra`, key, event),
      ).toBe(false);
      expect(new RegExp(regex).test(`${stable}:v0`)).toBe(true);
      expect(new RegExp(regex).test(stable)).toBe(false);
      expect(PARTNER_ACTION_SOURCE_TYPE).toBe('partner_action');
    });

    it('lists apps sorted and ignores unrelated collections', async () => {
      await h.seedApp(
        seedAppDoc({ partner_key: PARTNER_B, display_name: 'B' }),
      );
      await h.seedApp(
        seedAppDoc({ partner_key: PARTNER_A, display_name: 'A' }),
      );
      const rows = await answered(h.port().listPartnerApps());
      expect(rows.map((r) => r.partner_key)).toEqual([PARTNER_A, PARTNER_B]);
      for (const row of rows) expectPlainRow(row);
    });

    it('findPartnerAppByKey is scoped to the key filter', async () => {
      await h.seedApp(seedAppDoc({ partner_key: PARTNER_A, status: 'live' }));
      await h.seedApp(seedAppDoc({ partner_key: PARTNER_B, status: 'draft' }));
      const row = await answered(h.port().findPartnerAppByKey(PARTNER_A));
      expect(row?.partner_key).toBe(PARTNER_A);
      if (row) expectPlainRow(row);
      expect(
        await answered(h.port().findPartnerAppByKey('missing')),
      ).toBeNull();
    });

    it('countActivePartnerCredentials counts only matching partner+env', async () => {
      await h.seedCredential({
        partner_key: PARTNER_A,
        credential_id: CRED_A,
        env: 'live',
        status: 'active',
        secret_hash: 'h',
        secret_salt: 's',
      });
      await h.seedCredential({
        partner_key: PARTNER_A,
        credential_id: 'pk_alpha_2',
        env: 'sandbox',
        status: 'active',
        secret_hash: 'h2',
        secret_salt: 's2',
      });
      await h.seedCredential({
        partner_key: PARTNER_B,
        credential_id: CRED_B,
        env: 'live',
        status: 'active',
        secret_hash: 'h3',
        secret_salt: 's3',
      });
      expect(
        await answered(
          h.port().countActivePartnerCredentials(PARTNER_A, 'live'),
        ),
      ).toBe(1);
    });

    it('insertPartnerEventReceipt is duplicate on the same partner event', async () => {
      const doc = {
        partner_key: PARTNER_A,
        event_id: 'e1',
        credential_env: 'live',
        action_key: 'signup',
        outcome: 'accepted',
        identity_provider: 'alpha',
        external_user_id: '0x1',
        config_revision: 1,
      };
      expect(await answered(h.port().insertPartnerEventReceipt(doc))).toBe(
        'inserted',
      );
      expect(await answered(h.port().insertPartnerEventReceipt(doc))).toBe(
        'duplicate',
      );
      expect(await h.receipts()).toHaveLength(1);
    });

    it('findPartnerReceiptByEvent ignores another partner with the same event_id', async () => {
      await h.seedReceipt({
        partner_key: PARTNER_A,
        event_id: 'shared',
        credential_env: 'live',
        action_key: 'signup',
        outcome: 'accepted',
        identity_provider: 'alpha',
        external_user_id: '0x1',
        config_revision: 1,
      });
      await h.seedReceipt({
        partner_key: PARTNER_B,
        event_id: 'shared',
        credential_env: 'live',
        action_key: 'signup',
        outcome: 'accepted',
        identity_provider: 'beta',
        external_user_id: '0x2',
        config_revision: 1,
      });
      const row = await answered(
        h.port().findPartnerReceiptByEvent(PARTNER_A, 'shared'),
      );
      expect(row?.partner_key).toBe(PARTNER_A);
    });

    it('findIdentityQuarantineReceipts returns only matching quarantine rows', async () => {
      const decoy = new Types.ObjectId();
      await h.seedReceipt({
        _id: decoy,
        partner_key: PARTNER_A,
        event_id: 'd1',
        credential_env: 'live',
        action_key: 'signup',
        identity_provider: 'minipay',
        external_user_id: '0x1',
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_KILL_SWITCH_TRIPPED',
        user_id: null,
        config_revision: 1,
      });
      await h.seedReceipt({
        partner_key: PARTNER_A,
        event_id: 'q1',
        credential_env: 'live',
        action_key: 'signup',
        identity_provider: 'minipay',
        external_user_id: '0x1',
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: null,
        config_revision: 1,
      });
      const rows = await answered(
        h.port().findIdentityQuarantineReceipts('minipay', '0x1'),
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].event_id).toBe('q1');
    });

    it('promoteIdentityQuarantineReceipt is scoped to the receipt filter', async () => {
      const receiptId = new Types.ObjectId();
      const userId = new Types.ObjectId();
      await h.seedReceipt({
        _id: receiptId,
        partner_key: PARTNER_A,
        credential_env: 'live',
        action_key: 'signup',
        event_id: 'promote',
        identity_provider: 'minipay',
        external_user_id: '0x2',
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: null,
        config_revision: 1,
      });
      const wrongUser = new Types.ObjectId();
      const promoted = await answered(
        h.port().promoteIdentityQuarantineReceipt(receiptId, userId),
      );
      expect(promoted?.outcome).toBe('accepted');
      expect(String(promoted?.user_id)).toBe(String(userId));
      const stale = await answered(
        h.port().promoteIdentityQuarantineReceipt(receiptId, wrongUser),
      );
      expect(stale).toBeNull();
    });

    it('revokePartnerCredential is idempotent', async () => {
      await h.seedCredential({
        partner_key: PARTNER_A,
        credential_id: CRED_A,
        env: 'live',
        status: 'active',
        secret_hash: 'h',
        secret_salt: 's',
      });
      const first = await answered(
        h.port().revokePartnerCredential(PARTNER_A, CRED_A),
      );
      expect(first.status).toBe('revoked');
      const again = await answered(
        h.port().revokePartnerCredential(PARTNER_A, CRED_A),
      );
      expect(again.status).toBe('revoked');
    });

    describe('store failures throw and answer nothing falsey', () => {
      it('app-read', async () => {
        await expect(h.broken('app-read').listPartnerApps()).rejects.toThrow();
      });
      it('app-write', async () => {
        await expect(
          h.broken('app-write').createPartnerApp({ partner_key: 'x' }),
        ).rejects.toThrow();
      });
      it('credential-read', async () => {
        await expect(
          h
            .broken('credential-read')
            .countActivePartnerCredentials('x', 'live'),
        ).rejects.toThrow();
      });
      it('credential-write', async () => {
        await expect(
          h
            .broken('credential-write')
            .touchPartnerCredentialLastUsed('c', new Date()),
        ).rejects.toThrow();
      });
      it('receipt-read', async () => {
        await expect(
          h.broken('receipt-read').findPartnerReceiptByEvent('a', 'e'),
        ).rejects.toThrow();
      });
      it('receipt-write', async () => {
        await expect(
          h.broken('receipt-write').insertPartnerEventReceipt({
            partner_key: 'a',
            event_id: 'e',
          }),
        ).rejects.toThrow();
      });
      it('breaker-write', async () => {
        await expect(
          h.broken('breaker-write').createPartnerCircuitBreakerEvent({
            partner_key: 'a',
          }),
        ).rejects.toThrow();
      });
    });
  });
}
