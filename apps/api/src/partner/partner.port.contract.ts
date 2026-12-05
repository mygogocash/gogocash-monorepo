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
  | 'breaker-write'
  | 'chain-claim-write';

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
  chainClaims(): Promise<Record<string, unknown>[]>;
  broken(fault: PartnerStoreFault): PartnerPort;
}

const PARTNER_A = 'alpha';
const PARTNER_B = 'beta';
const CRED_A = 'pk_alpha_1';
const CRED_B = 'pk_beta_1';

/** One verified Transfer log, as the chain receipt verifier pins it. */
function chainClaimDoc(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    partner_key: PARTNER_A,
    chain_id: 42_220,
    tx_hash:
      '0x00000000000000000000000000000000000000000000000000000000000c1a10',
    log_index: 0,
    event_id: 'evt-claim-1',
    token_address: '0xceb0000000000000000000000000000000000001',
    recipient: '0xabc0000000000000000000000000000000000042',
    amount_minor: '1000000',
    confirmations: 3,
    ...overrides,
  };
}

const CHAIN_CLAIM_FIELDS = [
  'partner_key',
  'chain_id',
  'tx_hash',
  'log_index',
  'event_id',
  'token_address',
  'recipient',
  'amount_minor',
  'confirmations',
] as const;

function claimFields(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(CHAIN_CLAIM_FIELDS.map((k) => [k, row[k]]));
}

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
      await h.seedCredential({
        partner_key: PARTNER_A,
        credential_id: 'pk_alpha_revoked',
        env: 'live',
        status: 'revoked',
        secret_hash: 'h4',
        secret_salt: 's4',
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
      const linked = new Types.ObjectId();
      await h.seedReceipt({
        _id: linked,
        partner_key: PARTNER_A,
        event_id: 'linked',
        credential_env: 'live',
        action_key: 'signup',
        identity_provider: 'minipay',
        external_user_id: '0x1',
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: new Types.ObjectId(),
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
      const decoyId = new Types.ObjectId();
      await h.seedReceipt({
        _id: decoyId,
        partner_key: PARTNER_A,
        credential_env: 'live',
        action_key: 'signup',
        event_id: 'promote-decoy',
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
      const stillQuarantined = (await h.receipts()).find(
        (row) => String(row._id) === String(decoyId),
      );
      expect(stillQuarantined?.outcome).toBe('quarantined');
      expect(stillQuarantined?.user_id ?? null).toBeNull();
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
      await h.seedCredential({
        partner_key: PARTNER_B,
        credential_id: CRED_B,
        env: 'live',
        status: 'active',
        secret_hash: 'hb',
        secret_salt: 'sb',
      });
      const first = await answered(
        h.port().revokePartnerCredential(PARTNER_A, CRED_A),
      );
      expect(first.status).toBe('revoked');
      const again = await answered(
        h.port().revokePartnerCredential(PARTNER_A, CRED_A),
      );
      expect(again.status).toBe('revoked');
      const other = (await h.credentials()).find(
        (row) => row.credential_id === CRED_B,
      );
      expect(other?.status).toBe('active');
    });

    it('mutateAndSavePartnerApp writes the mutated field and misses an unknown key', async () => {
      await h.seedApp(
        seedAppDoc({ partner_key: PARTNER_A, display_name: 'A' }),
      );
      const saved = await answered(
        h.port().mutateAndSavePartnerApp(PARTNER_A, (doc) => {
          doc.display_name = 'Renamed';
        }),
      );
      expect(saved.display_name).toBe('Renamed');
      expectPlainRow(saved);
      const stored = (await h.apps()).find(
        (row) => row.partner_key === PARTNER_A,
      );
      expect(stored?.display_name).toBe('Renamed');
      await expect(
        h.port().mutateAndSavePartnerApp('missing', () => undefined),
      ).rejects.toThrow();
    });

    it('createPartnerApp stores a plain app row', async () => {
      const created = await answered(
        h.port().createPartnerApp(seedAppDoc({ partner_key: PARTNER_A })),
      );
      expect(created.partner_key).toBe(PARTNER_A);
      expectPlainRow(created);
      expect(await h.apps()).toHaveLength(1);
    });

    it('updatePartnerAppSeedOwnedFields returns the after image or null', async () => {
      await h.seedApp(
        seedAppDoc({ partner_key: PARTNER_A, display_name: 'A' }),
      );
      const updated = await answered(
        h.port().updatePartnerAppSeedOwnedFields(PARTNER_A, {
          display_name: 'Seeded',
        }),
      );
      expect(updated?.display_name).toBe('Seeded');
      if (updated) expectPlainRow(updated);
      expect(
        await answered(
          h.port().updatePartnerAppSeedOwnedFields('missing', {
            display_name: 'Nope',
          }),
        ),
      ).toBeNull();
    });

    it('listPartnerCredentials filters by env and leaves date order unasserted', async () => {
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
        credential_id: 'pk_alpha_sandbox',
        env: 'sandbox',
        status: 'active',
        secret_hash: 'hs',
        secret_salt: 'ss',
      });
      const live = await answered(
        h.port().listPartnerCredentials({
          partner_key: PARTNER_A,
          env: 'live',
        }),
      );
      expect(live.map((row) => row.credential_id)).toEqual([CRED_A]);
      for (const row of live) expectPlainRow(row);
      const both = await answered(
        h.port().listPartnerCredentials({ partner_key: PARTNER_A }),
      );
      expect(both.map((row) => row.credential_id).sort()).toEqual(
        [CRED_A, 'pk_alpha_sandbox'].sort(),
      );
    });

    it('createPartnerCredential stores a plain credential row', async () => {
      const created = await answered(
        h.port().createPartnerCredential({
          partner_key: PARTNER_A,
          credential_id: CRED_A,
          env: 'live',
          status: 'active',
          secret_hash: 'h',
          secret_salt: 's',
        }),
      );
      expect(created.credential_id).toBe(CRED_A);
      expectPlainRow(created);
      expect(await h.credentials()).toHaveLength(1);
    });

    it('findPartnerCredentialForVerify returns the secrets for that id only', async () => {
      await h.seedCredential({
        partner_key: PARTNER_A,
        credential_id: CRED_A,
        env: 'live',
        status: 'active',
        secret_hash: 'hash-a',
        secret_salt: 'salt-a',
      });
      await h.seedCredential({
        partner_key: PARTNER_B,
        credential_id: CRED_B,
        env: 'live',
        status: 'active',
        secret_hash: 'hash-b',
        secret_salt: 'salt-b',
      });
      const row = await answered(
        h.port().findPartnerCredentialForVerify(CRED_A),
      );
      expect(row?.credential_id).toBe(CRED_A);
      expect(row?.secret_hash).toBe('hash-a');
      expect(row?.secret_salt).toBe('salt-a');
      if (row) expectPlainRow(row);
      expect(
        await answered(h.port().findPartnerCredentialForVerify('missing')),
      ).toBeNull();
    });

    it('touchPartnerCredentialLastUsed writes last_used_at', async () => {
      await h.seedCredential({
        partner_key: PARTNER_A,
        credential_id: CRED_A,
        env: 'live',
        status: 'active',
        secret_hash: 'h',
        secret_salt: 's',
      });
      const at = new Date('2026-11-26T03:00:00.000Z');
      await answered(h.port().touchPartnerCredentialLastUsed(CRED_A, at));
      const stored = (await h.credentials()).find(
        (row) => row.credential_id === CRED_A,
      );
      expect(new Date(String(stored?.last_used_at)).toISOString()).toBe(
        at.toISOString(),
      );
    });

    it('countAcceptedLivePartnerReceiptsSince counts live accepted rows in the window', async () => {
      const start = new Date('2026-11-26T00:00:00.000Z');
      await h.seedReceipt({
        partner_key: PARTNER_A,
        event_id: 'in-window',
        credential_env: 'live',
        action_key: 'signup',
        outcome: 'accepted',
        config_revision: 1,
        createdAt: new Date('2026-11-26T01:00:00.000Z'),
      });
      await h.seedReceipt({
        partner_key: PARTNER_A,
        event_id: 'sandbox',
        credential_env: 'sandbox',
        action_key: 'signup',
        outcome: 'accepted',
        config_revision: 1,
        createdAt: new Date('2026-11-26T01:00:00.000Z'),
      });
      await h.seedReceipt({
        partner_key: PARTNER_A,
        event_id: 'old',
        credential_env: 'live',
        action_key: 'signup',
        outcome: 'accepted',
        config_revision: 1,
        createdAt: new Date('2026-11-25T01:00:00.000Z'),
      });
      await h.seedReceipt({
        partner_key: PARTNER_B,
        event_id: 'other',
        credential_env: 'live',
        action_key: 'signup',
        outcome: 'accepted',
        config_revision: 1,
        createdAt: new Date('2026-11-26T01:00:00.000Z'),
      });
      expect(
        await answered(
          h
            .port()
            .countAcceptedLivePartnerReceiptsSince(` ${PARTNER_A} `, start),
        ),
      ).toBe(1);
    });

    it('stampIdentityQuarantineUserId sets user_id and leaves the outcome quarantined', async () => {
      const receiptId = new Types.ObjectId();
      const userId = new Types.ObjectId();
      const decoyId = new Types.ObjectId();
      await h.seedReceipt({
        _id: receiptId,
        partner_key: PARTNER_A,
        event_id: 'stamp',
        credential_env: 'live',
        action_key: 'signup',
        identity_provider: 'minipay',
        external_user_id: '0x9',
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: null,
        config_revision: 1,
      });
      await h.seedReceipt({
        _id: decoyId,
        partner_key: PARTNER_A,
        event_id: 'stamp-decoy',
        credential_env: 'live',
        action_key: 'signup',
        identity_provider: 'minipay',
        external_user_id: '0x9',
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_KILL_SWITCH_TRIPPED',
        user_id: null,
        config_revision: 1,
      });
      await answered(h.port().stampIdentityQuarantineUserId(receiptId, userId));
      const rows = await h.receipts();
      const stamped = rows.find((row) => String(row._id) === String(receiptId));
      const decoy = rows.find((row) => String(row._id) === String(decoyId));
      expect(String(stamped?.user_id)).toBe(String(userId));
      expect(stamped?.outcome).toBe('quarantined');
      expect(decoy?.user_id ?? null).toBeNull();
    });

    it('createPartnerCircuitBreakerEvent stores a plain breaker row', async () => {
      const created = await answered(
        h.port().createPartnerCircuitBreakerEvent({
          partner_key: PARTNER_A,
          reason: 'kill_switch',
          attempted_points: 0,
        }),
      );
      expect(created.reason).toBe('kill_switch');
      expect(created.partner_key).toBe(PARTNER_A);
      expectPlainRow(created);
      expect(await h.breakerEvents()).toHaveLength(1);
    });

    describe('claimChainLog, the chain claim pin (#6398 Part 9b)', () => {
      it('claimChainLog stores the claim field for field and answers claimed', async () => {
        const doc = chainClaimDoc();
        expect(await answered(h.port().claimChainLog(doc))).toBe('claimed');
        const rows = await h.chainClaims();
        expect(rows).toHaveLength(1);
        expect(claimFields(rows[0])).toEqual(claimFields(doc));
      });

      it('claimChainLog answers duplicate for a second claim of the same log and keeps the first row', async () => {
        expect(await answered(h.port().claimChainLog(chainClaimDoc()))).toBe(
          'claimed',
        );
        // Another partner, and the same partner under a new event id: both lose.
        expect(
          await answered(
            h
              .port()
              .claimChainLog(
                chainClaimDoc({ partner_key: PARTNER_B, event_id: 'evt-b' }),
              ),
          ),
        ).toBe('duplicate');
        expect(
          await answered(
            h.port().claimChainLog(chainClaimDoc({ event_id: 'evt-claim-2' })),
          ),
        ).toBe('duplicate');
        const rows = await h.chainClaims();
        expect(rows).toHaveLength(1);
        expect(claimFields(rows[0])).toEqual(claimFields(chainClaimDoc()));
      });

      it('claimChainLog claims a log that differs from a claimed one in only chain_id, only log_index or only tx_hash', async () => {
        expect(await answered(h.port().claimChainLog(chainClaimDoc()))).toBe(
          'claimed',
        );
        const decoys = [
          chainClaimDoc({ chain_id: 44_787, event_id: 'evt-chain' }),
          chainClaimDoc({ log_index: 1, event_id: 'evt-log' }),
          chainClaimDoc({
            tx_hash:
              '0x00000000000000000000000000000000000000000000000000000000000c1a11',
            event_id: 'evt-tx',
          }),
        ];
        for (const decoy of decoys) {
          expect(await answered(h.port().claimChainLog(decoy))).toBe('claimed');
        }
        const rows = await h.chainClaims();
        expect(rows.map((r) => r.event_id).sort()).toEqual(
          ['evt-chain', 'evt-claim-1', 'evt-log', 'evt-tx'].sort(),
        );
      });

      it('claimChainLog answers claimed exactly once when eight claims of one log arrive at once', async () => {
        const attempts = Array.from({ length: 8 }, (_, i) =>
          h.port().claimChainLog(chainClaimDoc({ event_id: `evt-race-${i}` })),
        );
        const answers = await answered(Promise.all(attempts));
        expect(answers.filter((a) => a === 'claimed')).toHaveLength(1);
        expect(answers.filter((a) => a === 'duplicate')).toHaveLength(7);
        const rows = await h.chainClaims();
        expect(rows).toHaveLength(1);
        expect(rows[0].event_id).toBe(`evt-race-${answers.indexOf('claimed')}`);
      });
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
      it('chain-claim-write: a store failure that is not a duplicate throws, never answers duplicate', async () => {
        let answer: unknown;
        let failure: unknown;
        try {
          answer = await h
            .broken('chain-claim-write')
            .claimChainLog(chainClaimDoc());
        } catch (error) {
          failure = error;
        }
        expect(answer).toBeUndefined();
        expect(failure).toBeInstanceOf(Error);
        expect(String((failure as Error).message)).not.toBe(
          UNBUILT_PARTNER_PORT_SENTINEL,
        );
        expect(await h.chainClaims()).toHaveLength(0);
      });
    });
  });
}
