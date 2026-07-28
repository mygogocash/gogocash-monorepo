import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';

import { UserIdentityService } from 'src/user/user-identity.service';

import type { AuthenticatedPartnerRequest } from './partner-credential.guard';
import { PartnerIngestService } from './partner-ingest.service';
import { PartnerRegistryService } from './partner-registry.service';
import { PartnerEventReceipt } from './schemas/partner-event-receipt.schema';

/**
 * In-memory stand-in for the PartnerEventReceipt collection. We need:
 *
 * - `create` to throw a Mongo E11000 duplicate-key error when a doc with
 *   the same `(partner_key, event_id)` already exists (this is the
 *   idempotency contract).
 * - `findOne({ partner_key, event_id })` to return the stored doc so the
 *   fast-path duplicate check works.
 *
 * We keep the assertion surface tiny so tests can peek at `rows` to
 * verify shape without a full Mongoose adapter.
 */
class InMemoryReceiptModel {
  public readonly rows: Array<Record<string, unknown>> = [];

  create = jest.fn(async (arg: Record<string, unknown>) => {
    const clash = this.rows.find(
      (r) =>
        r.partner_key === arg.partner_key && r.event_id === arg.event_id,
    );
    if (clash) {
      const err = new Error('E11000 duplicate key error') as Error & {
        code: number;
      };
      err.code = 11000;
      throw err;
    }
    const row = { ...arg, _id: new Types.ObjectId(), createdAt: new Date() };
    this.rows.push(row);
    return row;
  });

  findOne = jest.fn((filter: Record<string, unknown>) => {
    const match = this.rows.find((r) =>
      Object.entries(filter).every(([k, v]) => (r as Record<string, unknown>)[k] === v),
    );
    return {
      lean: jest.fn().mockResolvedValue(match ?? null),
    };
  });
}

/**
 * A partner registry stub returning the canonical MiniPay-shaped config.
 * The two actions we exercise here cover the important verification-mode
 * branches: `signup` is `first_party count` (no amount required, no chain
 * provenance) and `transfer` is `chain_receipt amount_minor` (amount
 * forbidden, chain provenance required).
 */
function makeRegistry(
  overrides: Partial<Awaited<ReturnType<PartnerRegistryService['getByKey']>>> = {},
): PartnerRegistryService {
  const base = {
    partner_key: 'minipay',
    display_name: 'MiniPay',
    status: 'sandbox' as const,
    identity: { primary: 'wallet_address' as const },
    auth_mode: 'hmac',
    deeplink_key: 'minipay',
    daily_point_cap: null,
    config_revision: 3,
    chain_config: {
      chain_id: 42_220,
      confirmations: 1,
      token_allowlist: ['0xceb0000000000000000000000000000000000001'],
    },
    ingest_limits: {
      max_batch: 100,
      max_body_bytes: 262_144,
      replay_window_hours: 24,
    },
    actions: [
      {
        action_key: 'signup',
        verification_mode: 'first_party' as const,
        rank_bearing: false,
        value_kind: 'count' as const,
        settlement_hold_hours: 0,
        per_user_cap: 1,
        enabled: true,
      },
      {
        action_key: 'transfer',
        verification_mode: 'chain_receipt' as const,
        rank_bearing: true,
        value_kind: 'amount_minor' as const,
        settlement_hold_hours: 0,
        per_user_cap: null,
        enabled: true,
      },
      {
        action_key: 'ecosystem_interaction',
        verification_mode: 'partner_attested' as const,
        rank_bearing: false,
        value_kind: 'count' as const,
        settlement_hold_hours: 24,
        per_user_cap: null,
        enabled: true,
      },
      {
        action_key: 'disabled_ping',
        verification_mode: 'first_party' as const,
        rank_bearing: false,
        value_kind: 'count' as const,
        settlement_hold_hours: 0,
        per_user_cap: null,
        enabled: false,
      },
    ],
    ...overrides,
  };
  return {
    getByKey: jest.fn().mockResolvedValue(base),
  } as unknown as PartnerRegistryService;
}

async function makeService(
  model: InMemoryReceiptModel,
  registry: PartnerRegistryService,
  identityFindByProviderExternal: jest.Mock,
): Promise<PartnerIngestService> {
  const identities = {
    findByProviderExternal: identityFindByProviderExternal,
  } as unknown as UserIdentityService;
  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      PartnerIngestService,
      { provide: getModelToken(PartnerEventReceipt.name), useValue: model },
      { provide: PartnerRegistryService, useValue: registry },
      { provide: UserIdentityService, useValue: identities },
    ],
  }).compile();
  return moduleRef.get(PartnerIngestService);
}

const SANDBOX_PARTNER: AuthenticatedPartnerRequest = {
  partner_key: 'minipay',
  credential_id: 'pk_test_sandbox',
  env: 'sandbox',
};

const LIVE_PARTNER: AuthenticatedPartnerRequest = {
  partner_key: 'minipay',
  credential_id: 'pk_test_live',
  env: 'live',
};

const KNOWN_WALLET = '0xabc0000000000000000000000000000000000042';
const RESOLVED_USER_ID = new Types.ObjectId();

function nowIso(): string {
  return new Date().toISOString();
}

describe('PartnerIngestService', () => {
  describe('POST /partner/v1/events > given a mixed batch > then each event resolves independently', () => {
    it('accepts a valid signup, dedupes on repeat, quarantines an unknown wallet, and rejects a malformed event without breaking the batch', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(async (_provider: string, external: string) => {
        // Only the known wallet resolves to a user; every other wallet is
        // unlinked and should quarantine rather than 400.
        if (external === KNOWN_WALLET) {
          return { user_id: RESOLVED_USER_ID } as never;
        }
        return null;
      });
      const service = await makeService(model, makeRegistry(), findIdentity);

      // Pre-seed a duplicate so the second event with the same event_id
      // arrives on-top of an existing receipt.
      await model.create({
        partner_key: 'minipay',
        event_id: 'evt-existing',
        outcome: 'accepted',
      });

      const result = await service.ingestBatch({
        partner: SANDBOX_PARTNER,
        events: [
          {
            event_id: 'evt-accept-known',
            action_key: 'signup',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
          {
            event_id: 'evt-existing',
            action_key: 'signup',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
          {
            event_id: 'evt-quarantine-unknown',
            action_key: 'signup',
            occurred_at: nowIso(),
            wallet: '0x0000000000000000000000000000000000000abc',
          },
          {
            // Malformed: unknown action_key. The service must reject this
            // event only, not tank the whole batch.
            event_id: 'evt-reject-unknown-action',
            action_key: 'not_a_real_action',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
        ],
      });

      const byId = Object.fromEntries(
        result.outcomes.map((o) => [o.event_id, o]),
      );
      expect(byId['evt-accept-known']!.outcome).toBe('accepted');
      expect(byId['evt-accept-known']!.would_match_tasks).toEqual(['signup']);
      expect(byId['evt-existing']!.outcome).toBe('duplicate');
      expect(byId['evt-quarantine-unknown']!.outcome).toBe('quarantined');
      expect(byId['evt-quarantine-unknown']!.quarantine_reason).toBe(
        'PARTNER_IDENTITY_UNLINKED',
      );
      expect(byId['evt-reject-unknown-action']!.outcome).toBe('rejected');
      expect(byId['evt-reject-unknown-action']!.rejection_code).toBe(
        'UNKNOWN_ACTION',
      );
      // Every event lands a receipt row (duplicate uses the pre-seeded one,
      // so we expect 3 new rows on top of the 1 pre-seed).
      expect(model.rows).toHaveLength(4);
    });
  });

  describe('POST /partner/v1/events > given a chain_receipt event > then amount-in-body is a per-event reject', () => {
    it('rejects amount on chain_receipt without touching neighboring events', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(async () => ({
        user_id: RESOLVED_USER_ID,
      } as never));
      const service = await makeService(model, makeRegistry(), findIdentity);

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-chain-bad-amount',
            action_key: 'transfer',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
            amount: 100_000, // ← forbidden for chain_receipt
            tx_hash: '0xdeadbeef',
            log_index: 0,
            chain_id: 42_220,
          },
          {
            event_id: 'evt-signup-parallel',
            action_key: 'signup',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
        ],
      });

      expect(result.outcomes[0]!.outcome).toBe('rejected');
      expect(result.outcomes[0]!.rejection_code).toBe(
        'AMOUNT_FORBIDDEN_FOR_CHAIN_RECEIPT',
      );
      // Neighboring event still succeeds — one bad event does NOT collapse
      // the batch.
      expect(result.outcomes[1]!.outcome).toBe('accepted');
    });
  });

  describe('POST /partner/v1/events > given a sandbox credential > then no outbox is written', () => {
    it('records the receipt with credential_env=sandbox and surfaces would_match_tasks', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(async () => ({
        user_id: RESOLVED_USER_ID,
      } as never));
      const service = await makeService(model, makeRegistry(), findIdentity);

      const result = await service.ingestBatch({
        partner: SANDBOX_PARTNER,
        events: [
          {
            event_id: 'evt-sandbox-1',
            action_key: 'signup',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
        ],
      });

      expect(result.outcomes[0]!.outcome).toBe('accepted');
      expect(result.outcomes[0]!.would_match_tasks).toEqual(['signup']);
      expect(model.rows).toHaveLength(1);
      expect(model.rows[0]).toMatchObject({
        credential_env: 'sandbox',
        partner_key: 'minipay',
        event_id: 'evt-sandbox-1',
        outcome: 'accepted',
        user_id: RESOLVED_USER_ID,
      });
      // Explicitly assert we do NOT expose an outbox-style side effect —
      // the ingest service must never write anywhere other than the
      // receipt collection in Phase 6.
      expect(model.create).toHaveBeenCalledTimes(1);
    });

    it('omits would_match_tasks for live credentials so integrators do not confuse a preview with a settled reward', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(async () => ({
        user_id: RESOLVED_USER_ID,
      } as never));
      const service = await makeService(model, makeRegistry(), findIdentity);

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-live-1',
            action_key: 'signup',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
        ],
      });

      expect(result.outcomes[0]!.outcome).toBe('accepted');
      expect(result.outcomes[0]!.would_match_tasks).toBeUndefined();
    });
  });

  describe('POST /partner/v1/events > given disabled or misconfigured actions > then rejection codes are stable', () => {
    it('rejects disabled actions with ACTION_DISABLED', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(async () => ({
        user_id: RESOLVED_USER_ID,
      } as never));
      const service = await makeService(model, makeRegistry(), findIdentity);

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-disabled',
            action_key: 'disabled_ping',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
        ],
      });
      expect(result.outcomes[0]!.rejection_code).toBe('ACTION_DISABLED');
    });

    it('rejects chain_receipt without tx_hash/log_index/chain_id as CHAIN_PROVENANCE_MISSING', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(async () => ({
        user_id: RESOLVED_USER_ID,
      } as never));
      const service = await makeService(model, makeRegistry(), findIdentity);

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-missing-provenance',
            action_key: 'transfer',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
            // no tx_hash/log_index/chain_id
          },
        ],
      });
      expect(result.outcomes[0]!.rejection_code).toBe(
        'CHAIN_PROVENANCE_MISSING',
      );
    });

    it('rejects amount_minor partner_attested actions with no amount as AMOUNT_REQUIRED', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(async () => ({
        user_id: RESOLVED_USER_ID,
      } as never));
      // ecosystem_interaction is partner_attested count in the default
      // registry — override to amount_minor to force the AMOUNT_REQUIRED
      // path without touching chain_receipt semantics.
      const registry = makeRegistry({
        actions: [
          {
            action_key: 'ecosystem_interaction',
            verification_mode: 'partner_attested',
            rank_bearing: false,
            value_kind: 'amount_minor',
            settlement_hold_hours: 24,
            per_user_cap: null,
            enabled: true,
          },
        ],
      });
      const service = await makeService(model, registry, findIdentity);

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-missing-amount',
            action_key: 'ecosystem_interaction',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
            // no amount
          },
        ],
      });
      expect(result.outcomes[0]!.rejection_code).toBe('AMOUNT_REQUIRED');
    });
  });

  describe('POST /partner/v1/events > given a replayed occurred_at > then REPLAY_WINDOW_EXCEEDED', () => {
    it('rejects an event whose occurred_at is older than the partner replay window', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(async () => ({
        user_id: RESOLVED_USER_ID,
      } as never));
      const service = await makeService(model, makeRegistry(), findIdentity);

      const twoDaysAgo = new Date(
        Date.now() - 48 * 3_600_000,
      ).toISOString();
      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-stale',
            action_key: 'signup',
            occurred_at: twoDaysAgo,
            wallet: KNOWN_WALLET,
          },
        ],
      });
      expect(result.outcomes[0]!.rejection_code).toBe(
        'REPLAY_WINDOW_EXCEEDED',
      );
    });
  });

  describe('POST /partner/v1/events > given no identity string > then IDENTITY_MISSING', () => {
    it('rejects a wallet-primary partner event that carries neither wallet nor external_user_id', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(async () => null as never);
      const service = await makeService(model, makeRegistry(), findIdentity);

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-no-id',
            action_key: 'signup',
            occurred_at: nowIso(),
          },
        ],
      });
      expect(result.outcomes[0]!.rejection_code).toBe('IDENTITY_MISSING');
    });
  });
});
