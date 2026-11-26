import type { Provider } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';

import { MongoQuestOutboxAdapter } from 'src/quest-task-engine/quest-outbox.mongo.adapter';
import { QuestOutboxPort } from 'src/quest-task-engine/quest-outbox.port';
import { UserIdentityService } from 'src/user/user-identity.service';

import type { CeloActionVerifier } from './chain/celo-action-verifier';
import { CELO_ACTION_VERIFIER } from './chain/celo-action-verifier';
import { PartnerCircuitBreakerService } from './partner-circuit-breaker.service';
import type { AuthenticatedPartnerRequest } from './partner-credential.guard';
import { PartnerIdentityReattributionService } from './partner-identity-reattribution.service';
import { PartnerIngestService } from './partner-ingest.service';
import { PartnerPort } from './partner.port';
import { PartnerRegistryService } from './partner-registry.service';
import { partnerPortFromModels } from './testing/partner-port-test-adapter';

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

  countDocuments = jest.fn(async (filter: Record<string, unknown>) => {
    return this.rows.filter((r) =>
      Object.entries(filter).every(([k, v]) => {
        if (
          k === 'createdAt' &&
          v &&
          typeof v === 'object' &&
          '$gte' in (v as object)
        ) {
          const since = (v as { $gte: Date }).$gte;
          const created = (r as { createdAt?: Date }).createdAt;
          return created instanceof Date && created >= since;
        }
        return (r as Record<string, unknown>)[k] === v;
      }),
    ).length;
  });

  create = jest.fn(async (arg: Record<string, unknown>) => {
    const clash = this.rows.find(
      (r) => r.partner_key === arg.partner_key && r.event_id === arg.event_id,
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
      Object.entries(filter).every(
        ([k, v]) => (r as Record<string, unknown>)[k] === v,
      ),
    );
    return {
      lean: jest.fn().mockResolvedValue(match ?? null),
    };
  });

  findOneAndUpdate = jest.fn(
    async (
      filter: Record<string, unknown>,
      update: { $set?: Record<string, unknown> },
    ) => {
      const match = this.rows.find((r) =>
        Object.entries(filter).every(
          ([k, v]) => (r as Record<string, unknown>)[k] === v,
        ),
      );
      if (!match) return null;
      Object.assign(match, update.$set ?? {});
      return match;
    },
  );

  updateOne = jest.fn(
    async (
      filter: Record<string, unknown>,
      update: { $set?: Record<string, unknown> },
    ) => {
      const match = this.rows.find((r) =>
        Object.entries(filter).every(
          ([k, v]) => (r as Record<string, unknown>)[k] === v,
        ),
      );
      if (!match) return { modifiedCount: 0 };
      Object.assign(match, update.$set ?? {});
      return { modifiedCount: 1 };
    },
  );
}

/**
 * A partner registry stub returning the canonical MiniPay-shaped config.
 * The two actions we exercise here cover the important verification-mode
 * branches: `signup` is `first_party count` (no amount required, no chain
 * provenance) and `transfer` is `chain_receipt amount_minor` (amount
 * forbidden, chain provenance required).
 */
function makeRegistry(
  overrides: Partial<
    Awaited<ReturnType<PartnerRegistryService['getByKey']>>
  > = {},
): PartnerRegistryService {
  const base = {
    partner_key: 'minipay',
    display_name: 'MiniPay',
    // Default live so LIVE credential fixtures exercise the money path.
    // Sandbox-status cases pass `{ status: 'sandbox' }` explicitly.
    status: 'live' as const,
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

/**
 * In-memory QuestOutbox stand-in for Phase 8. The single unique index we
 * care about here is (source_type, source_event_id) — the seam that keeps a
 * retry of the same event from double-crediting downstream. A create() call
 * with an existing (source_type, source_event_id) throws E11000, matching
 * the Mongo driver's shape so the ingest service's dedup branch runs.
 */
class InMemoryOutboxModel {
  public readonly rows: Array<Record<string, unknown>> = [];

  create = jest.fn(async (arg: Record<string, unknown>) => {
    const clash = this.rows.find(
      (r) =>
        r.source_type === arg.source_type &&
        r.source_event_id === arg.source_event_id,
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
    const match = this.rows.find((row) => {
      if (
        filter.source_type !== undefined &&
        row.source_type !== filter.source_type
      ) {
        return false;
      }
      const eventFilter = filter.source_event_id;
      if (typeof eventFilter === 'string') {
        return row.source_event_id === eventFilter;
      }
      if (
        eventFilter &&
        typeof eventFilter === 'object' &&
        typeof (eventFilter as { $regex?: string }).$regex === 'string'
      ) {
        return new RegExp((eventFilter as { $regex: string }).$regex).test(
          String(row.source_event_id ?? ''),
        );
      }
      return true;
    });
    return {
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(match ?? null),
      }),
      lean: jest.fn().mockResolvedValue(match ?? null),
    };
  });
}

/**
 * A default breaker that always accepts. Tests exercising the trip path pass
 * a bespoke stub via `breakerOverride` so the whole suite doesn't need to
 * import the real @nestjs/mongoose model wiring for the breaker's own
 * `PartnerCircuitBreakerEvent` collection.
 */
function passingBreaker(): PartnerCircuitBreakerService {
  return {
    evaluate: jest.fn().mockResolvedValue({ outcome: 'accept' as const }),
  } as unknown as PartnerCircuitBreakerService;
}

async function makeService(
  model: InMemoryReceiptModel,
  registry: PartnerRegistryService,
  identityFindByProviderExternal: jest.Mock,
  overrides?: {
    outboxModel?: InMemoryOutboxModel;
    breaker?: PartnerCircuitBreakerService;
    chainVerifier?: CeloActionVerifier | null;
    withIdentityReattributor?: boolean;
  },
): Promise<{
  service: PartnerIngestService;
  outboxModel: InMemoryOutboxModel;
  breaker: PartnerCircuitBreakerService;
}> {
  const identities = {
    findByProviderExternal: identityFindByProviderExternal,
  } as unknown as UserIdentityService;
  const outboxModel = overrides?.outboxModel ?? new InMemoryOutboxModel();
  const breaker = overrides?.breaker ?? passingBreaker();
  const providers: Provider[] = [
    PartnerIngestService,
    {
      provide: PartnerPort,
      useValue: partnerPortFromModels({ receipts: model }),
    },
    {
      provide: QuestOutboxPort,
      useValue: new MongoQuestOutboxAdapter(outboxModel as never),
    },
    { provide: PartnerRegistryService, useValue: registry },
    { provide: UserIdentityService, useValue: identities },
    { provide: PartnerCircuitBreakerService, useValue: breaker },
  ];
  if (overrides?.withIdentityReattributor) {
    providers.push(PartnerIdentityReattributionService);
  }
  if (overrides && 'chainVerifier' in overrides) {
    providers.push({
      provide: CELO_ACTION_VERIFIER,
      useValue: overrides.chainVerifier,
    });
  }
  const moduleRef: TestingModule = await Test.createTestingModule({
    providers,
  }).compile();
  return {
    service: moduleRef.get(PartnerIngestService),
    outboxModel,
    breaker,
  };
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
      const findIdentity = jest.fn(
        async (_provider: string, external: string) => {
          // Only the known wallet resolves to a user; every other wallet is
          // unlinked and should quarantine rather than 400.
          if (external === KNOWN_WALLET) {
            return { user_id: RESOLVED_USER_ID } as never;
          }
          return null;
        },
      );
      const { service } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
      );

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
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
      );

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
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service, outboxModel } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
      );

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
      // Explicitly assert we do NOT emit a QuestOutbox row for a sandbox
      // credential — the whole point of sandbox is that a partner integrator
      // can dry-run the ingest surface without paying out real points. A
      // regression here would mean sandbox events start crediting.
      expect(model.create).toHaveBeenCalledTimes(1);
      expect(outboxModel.rows).toHaveLength(0);
      expect(outboxModel.create).not.toHaveBeenCalled();
    });

    it('omits would_match_tasks for live credentials so integrators do not confuse a preview with a settled reward', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
      );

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
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
      );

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
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
      );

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

    it('given chain_receipt with provenance and no verifier > then fails closed', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
      );

      const result = await service.ingestBatch({
        partner: SANDBOX_PARTNER,
        events: [
          {
            event_id: 'evt-chain-accept',
            action_key: 'transfer',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
            tx_hash:
              '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            log_index: 0,
            chain_id: 42_220,
          },
        ],
      });

      expect(result.outcomes[0]!.outcome).toBe('rejected');
      expect(result.outcomes[0]!.rejection_code).toBe(
        'CHAIN_VERIFICATION_FAILED',
      );
      expect(model.rows.some((r) => r.event_id === 'evt-chain-accept')).toBe(
        true,
      );
    });

    it('given chain_receipt and verifier rejects WASH_TRANSFER > then maps to CHAIN_VERIFICATION_FAILED', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const chainVerifier: CeloActionVerifier = {
        verify: jest.fn().mockResolvedValue({
          ok: false,
          reason: 'WASH_TRANSFER',
          detail: 'self-transfer',
        }),
      };
      const { service } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
        { chainVerifier },
      );

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-wash',
            action_key: 'transfer',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
            tx_hash:
              '0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
            log_index: 1,
            chain_id: 42_220,
          },
        ],
      });

      expect(result.outcomes[0]!.outcome).toBe('rejected');
      expect(result.outcomes[0]!.rejection_code).toBe(
        'CHAIN_VERIFICATION_FAILED',
      );
      expect(chainVerifier.verify).toHaveBeenCalledTimes(1);
    });

    it('given chain_receipt > then passes the partner event_id to the verifier (#6587)', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const chainVerifier: CeloActionVerifier = {
        verify: jest.fn().mockResolvedValue({
          ok: false,
          reason: 'WASH_TRANSFER',
          detail: 'self-transfer',
        }),
      };
      const { service } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
        { chainVerifier },
      );

      await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-pass-through',
            action_key: 'transfer',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
            tx_hash:
              '0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
            log_index: 2,
            chain_id: 42_220,
          },
        ],
      });

      expect(chainVerifier.verify).toHaveBeenCalledWith(
        expect.objectContaining({ event_id: 'evt-pass-through' }),
      );
    });

    it('given chain_receipt action and null chain_config > then fails closed', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service } = await makeService(
        model,
        makeRegistry({ chain_config: null }),
        findIdentity,
      );

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-no-chain-config',
            action_key: 'transfer',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
            tx_hash:
              '0xdddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
            log_index: 2,
            chain_id: 42_220,
          },
        ],
      });

      expect(result.outcomes[0]!.outcome).toBe('rejected');
      expect(result.outcomes[0]!.rejection_code).toBe(
        'CHAIN_VERIFICATION_FAILED',
      );
    });

    it('rejects amount_minor partner_attested actions with no amount as AMOUNT_REQUIRED', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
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
      const { service } = await makeService(model, registry, findIdentity);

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
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
      );

      const twoDaysAgo = new Date(Date.now() - 48 * 3_600_000).toISOString();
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
      expect(result.outcomes[0]!.rejection_code).toBe('REPLAY_WINDOW_EXCEEDED');
    });
  });

  describe('POST /partner/v1/events > given no identity string > then IDENTITY_MISSING', () => {
    it('rejects a wallet-primary partner event that carries neither wallet nor external_user_id', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(async () => null as never);
      const { service } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
      );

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

  describe('POST /partner/v1/events > given PartnerApp.status blocks ingest > then no outbox is emitted', () => {
    it('given suspended status + live credential > then rejects and skips QuestOutbox', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service, outboxModel } = await makeService(
        model,
        makeRegistry({ status: 'suspended' }),
        findIdentity,
      );

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-suspended-live',
            action_key: 'signup',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
        ],
      });

      expect(result.outcomes[0]!.outcome).toBe('rejected');
      expect(result.outcomes[0]!.rejection_code).toBe('PARTNER_STATUS_BLOCKED');
      expect(outboxModel.rows).toHaveLength(0);
      expect(model.rows).toHaveLength(1);
      expect(model.rows[0]!.outcome).toBe('rejected');
    });

    it('given sandbox status + live credential > then rejects (status/env mismatch)', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service, outboxModel } = await makeService(
        model,
        makeRegistry({ status: 'sandbox' }),
        findIdentity,
      );

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-sandbox-live-cred',
            action_key: 'signup',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
        ],
      });

      expect(result.outcomes[0]!.outcome).toBe('rejected');
      expect(result.outcomes[0]!.rejection_code).toBe('PARTNER_STATUS_BLOCKED');
      expect(outboxModel.rows).toHaveLength(0);
    });

    it('given status changes to suspended during a live batch > then rechecks before outbox emission', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const initialRegistry = makeRegistry();
      const liveConfig = await initialRegistry.getByKey('minipay');
      const registry = {
        getByKey: jest
          .fn()
          .mockResolvedValueOnce(liveConfig)
          .mockResolvedValueOnce({
            ...liveConfig,
            status: 'suspended',
            config_revision: liveConfig.config_revision + 1,
          }),
      } as unknown as PartnerRegistryService;
      const { service, outboxModel } = await makeService(
        model,
        registry,
        findIdentity,
      );

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-suspended-during-batch',
            action_key: 'signup',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
        ],
      });

      expect(result.outcomes[0]).toMatchObject({
        event_id: 'evt-suspended-during-batch',
        outcome: 'rejected',
        rejection_code: 'PARTNER_STATUS_BLOCKED',
      });
      expect(registry.getByKey).toHaveBeenCalledTimes(2);
      expect(outboxModel.rows).toHaveLength(0);
    });
  });

  // #1060 Phase 8 — LIVE outbox emission + circuit-breaker gating. The
  // scenarios below are the R0 money-path receipts: they prove that an
  // accepted live event durably queues a QuestOutbox row (with settlement
  // hold honored) and that a tripped breaker parks the event as a
  // quarantine receipt with NO outbox side-effect.
  describe('POST /partner/v1/events > given a LIVE accepted event > then a QuestOutbox row is emitted', () => {
    it('writes a partner_action outbox row with the honored settlement_hold_hours and rank_bearing flag from the frozen registry', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service, outboxModel } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
      );

      // occurred_at must be inside the 24h replay window; capture it here so
      // we can pin `available_at` = occurred_at + settlement_hold_hours.
      const occurredIso = nowIso();
      const occurredMs = new Date(occurredIso).getTime();
      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-live-outbox',
            action_key: 'ecosystem_interaction',
            occurred_at: occurredIso,
            wallet: KNOWN_WALLET,
          },
        ],
      });

      expect(result.outcomes[0]!.outcome).toBe('accepted');
      expect(outboxModel.rows).toHaveLength(1);
      const outbox = outboxModel.rows[0]!;
      expect(outbox.source_type).toBe('partner_action');
      // Deterministic source_event_id shape: `partner:<key>:<event>` — must
      // NOT include config_revision or a revision bump can double-mint.
      expect(outbox.source_event_id).toBe('partner:minipay:evt-live-outbox');
      expect(outbox.payload).toMatchObject({ config_revision: 3 });
      expect(outbox.aggregate_id).toBe(RESOLVED_USER_ID.toHexString());
      expect(outbox.event_type).toBe('partner_action_recorded');
      // ecosystem_interaction is settlement_hold_hours=24 in the fixture, so
      // available_at MUST be occurred_at + 24h. A 0 here would mean the
      // outbox worker could mint before the partner's own hold window.
      expect((outbox.occurred_at as Date).toISOString()).toBe(occurredIso);
      expect((outbox.available_at as Date).getTime()).toBe(
        occurredMs + 24 * 3_600_000,
      );
      // rank_bearing false → downstream routes ledger via `partnersoft:`
      // (display-only) prefix, keeping this off the leaderboard scan.
      const payload = outbox.payload as Record<string, unknown>;
      expect(payload.rank_bearing).toBe(false);
      expect(payload.partner_key).toBe('minipay');
      expect(payload.action_key).toBe('ecosystem_interaction');
      expect(payload.user_id).toBe(RESOLVED_USER_ID.toHexString());
    });

    it('does not double-emit the outbox row on retry of the same event_id (uniq_quest_outbox_source_event dedup path)', async () => {
      // The receipt model E11000s on duplicate (partner_key, event_id); the
      // outbox model E11000s on duplicate (source_type, source_event_id).
      // A partner retrying with the same event_id must land at most one
      // outbox row — otherwise the money-path processes the same event
      // twice.
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service, outboxModel } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
      );

      const events = {
        event_id: 'evt-live-dedup',
        action_key: 'signup',
        occurred_at: nowIso(),
        wallet: KNOWN_WALLET,
      };
      const first = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [events],
      });
      const second = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [events],
      });

      expect(first.outcomes[0]!.outcome).toBe('accepted');
      // The receipt fast-path returns `duplicate` on the second attempt
      // (already-seen check), so the outbox emitter must not run twice.
      expect(second.outcomes[0]!.outcome).toBe('duplicate');
      expect(outboxModel.rows).toHaveLength(1);
    });

    it('given a PARTNER_IDENTITY_UNLINKED quarantine whose wallet later links > then retry promotes to accepted with one outbox', async () => {
      // Concrete trigger: partner posts before the user links → quarantine;
      // link() reattribute may have failed or raced; partner retries after
      // the identity exists. Without promote-on-retry the early duplicate
      // path permanently black-holes the award.
      const model = new InMemoryReceiptModel();
      await model.create({
        partner_key: 'minipay',
        credential_env: 'live',
        event_id: 'evt-pre-link-retry',
        action_key: 'signup',
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: null,
        identity_provider: 'minipay',
        external_user_id: KNOWN_WALLET,
        occurred_at: new Date(),
        amount_minor: null,
        tx_hash: null,
        log_index: null,
        chain_id: null,
        config_revision: 3,
      });
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service, outboxModel } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
        { withIdentityReattributor: true },
      );

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-pre-link-retry',
            action_key: 'signup',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
        ],
      });

      expect(result.outcomes[0]).toMatchObject({
        event_id: 'evt-pre-link-retry',
        outcome: 'accepted',
      });
      expect(model.rows[0]).toMatchObject({
        outcome: 'accepted',
        quarantine_reason: null,
        user_id: RESOLVED_USER_ID,
      });
      expect(outboxModel.rows).toHaveLength(1);
      expect(outboxModel.rows[0]!.source_event_id).toBe(
        'partner:minipay:evt-pre-link-retry',
      );
    });

    it('given a quarantined receipt with chain fields > then retry copies amount_minor, tx_hash, log_index and chain_id onto the outbox', async () => {
      // Step 33 stores null in all four, and the outbox maps a missing
      // value to null, so a dropped copy looks identical. This row does not.
      const model = new InMemoryReceiptModel();
      await model.create({
        partner_key: 'minipay',
        credential_env: 'live',
        event_id: 'evt-pre-link-retry-fields',
        action_key: 'signup',
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: null,
        identity_provider: 'minipay',
        external_user_id: KNOWN_WALLET,
        occurred_at: new Date('2026-11-15T05:00:00.000Z'),
        amount_minor: 1500,
        tx_hash: '0xabc123',
        log_index: 7,
        chain_id: 42220,
        config_revision: 3,
      });
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service, outboxModel } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
        { withIdentityReattributor: true },
      );

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-pre-link-retry-fields',
            action_key: 'signup',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
        ],
      });

      expect(result.outcomes[0]).toMatchObject({
        event_id: 'evt-pre-link-retry-fields',
        outcome: 'accepted',
      });
      expect(outboxModel.rows).toHaveLength(1);
      const payload = outboxModel.rows[0]!.payload as Record<string, unknown>;
      expect(payload.amount_minor).toBe(1500);
      expect(payload.tx_hash).toBe('0xabc123');
      expect(payload.log_index).toBe(7);
      expect(payload.chain_id).toBe(42220);
    });

    it('given outbox written then receipt missing then config_revision bumps > then retry does not emit a second outbox', async () => {
      // Concrete double-credit trigger (pre-fix):
      // 1) LIVE accept emits QuestOutbox `partner:key:evt:v3`, then crashes
      //    before the receipt write.
      // 2) Admin edits the partner (rank_bearing / hold) → config_revision=4.
      // 3) Partner retries the same event_id. Receipt uniqueness still open,
      //    so ingest runs again; with `:vN` in source_event_id a NEW outbox
      //    row was created → two awards for one event.
      const model = new InMemoryReceiptModel();
      const outboxModel = new InMemoryOutboxModel();
      outboxModel.rows.push({
        source_type: 'partner_action',
        source_event_id: 'partner:minipay:evt-rev-race:v3',
        aggregate_id: RESOLVED_USER_ID.toHexString(),
        event_type: 'partner_action_recorded',
        status: 'pending',
      });
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service } = await makeService(
        model,
        makeRegistry({ config_revision: 4 }),
        findIdentity,
        { outboxModel },
      );

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-rev-race',
            action_key: 'signup',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
        ],
      });

      expect(result.outcomes[0]!.outcome).toBe('accepted');
      expect(model.rows).toHaveLength(1);
      expect(outboxModel.rows).toHaveLength(1);
      expect(outboxModel.rows[0]!.source_event_id).toBe(
        'partner:minipay:evt-rev-race:v3',
      );
    });

    it('given evt-2 already has an outbox row > when evt arrives > then evt is not matched by evt-2 and emits its own outbox row', async () => {
      const model = new InMemoryReceiptModel();
      const outboxModel = new InMemoryOutboxModel();
      outboxModel.rows.push({
        source_type: 'partner_action',
        source_event_id: 'partner:minipay:evt-2',
        aggregate_id: RESOLVED_USER_ID.toHexString(),
        event_type: 'partner_action_recorded',
        status: 'pending',
      });
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
        { outboxModel },
      );

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt',
            action_key: 'signup',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
        ],
      });

      expect(result.outcomes[0]!.outcome).toBe('accepted');
      expect(outboxModel.create).toHaveBeenCalledTimes(1);
      expect(outboxModel.rows).toHaveLength(2);
      expect(
        outboxModel.rows.some(
          (row) => row.source_event_id === 'partner:minipay:evt',
        ),
      ).toBe(true);
    });

    it('is display-only for a non-rank-bearing action so the quest engine does not route it to the leaderboard namespace', async () => {
      // Not asserting the ledger row itself here — that lives in the
      // quest-task-engine spec. What we CAN pin at ingest is that the outbox
      // payload carries `rank_bearing: false` for a partner_attested action,
      // which is the flag the quest engine reads to pick the ledger
      // idempotency prefix. If this field flips to `true`, a display-only
      // action starts landing under `quest:` — and onto the leaderboard.
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const { service, outboxModel } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
      );

      await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-display-only',
            action_key: 'signup',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
        ],
      });

      expect(outboxModel.rows).toHaveLength(1);
      const payload = outboxModel.rows[0]!.payload as Record<string, unknown>;
      expect(payload.rank_bearing).toBe(false);
      expect(payload.verification_mode).toBe('first_party');
    });
  });

  describe('POST /partner/v1/events > given a LIVE event with the kill switch tripped > then the event is quarantined with no outbox', () => {
    it('records PARTNER_KILL_SWITCH_TRIPPED and does not enqueue a QuestOutbox row', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const trippingBreaker = {
        evaluate: jest.fn().mockResolvedValue({
          outcome: 'quarantine' as const,
          reason: 'kill_switch',
          breaker_event_id: '507f1f77bcf86cd799439011',
        }),
      } as unknown as PartnerCircuitBreakerService;
      const { service, outboxModel } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
        { breaker: trippingBreaker },
      );

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-killed',
            action_key: 'signup',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
        ],
      });

      expect(result.outcomes[0]!.outcome).toBe('quarantined');
      expect(result.outcomes[0]!.quarantine_reason).toBe(
        'PARTNER_KILL_SWITCH_TRIPPED',
      );
      // Receipt exists so ops can replay when the kill switch clears; outbox
      // stays untouched so no partial money-path write happens in the
      // meantime.
      expect(model.rows).toHaveLength(1);
      expect(outboxModel.rows).toHaveLength(0);
    });

    it('records PARTNER_DAILY_CAP_EXHAUSTED when the breaker returns daily_point_cap_exhausted', async () => {
      const model = new InMemoryReceiptModel();
      const findIdentity = jest.fn(
        async () =>
          ({
            user_id: RESOLVED_USER_ID,
          }) as never,
      );
      const trippingBreaker = {
        evaluate: jest.fn().mockResolvedValue({
          outcome: 'quarantine' as const,
          reason: 'daily_point_cap_exhausted',
          breaker_event_id: '507f1f77bcf86cd799439022',
        }),
      } as unknown as PartnerCircuitBreakerService;
      const { service, outboxModel } = await makeService(
        model,
        makeRegistry(),
        findIdentity,
        { breaker: trippingBreaker },
      );

      const result = await service.ingestBatch({
        partner: LIVE_PARTNER,
        events: [
          {
            event_id: 'evt-capped',
            action_key: 'signup',
            occurred_at: nowIso(),
            wallet: KNOWN_WALLET,
          },
        ],
      });

      expect(result.outcomes[0]!.outcome).toBe('quarantined');
      expect(result.outcomes[0]!.quarantine_reason).toBe(
        'PARTNER_DAILY_CAP_EXHAUSTED',
      );
      expect(outboxModel.rows).toHaveLength(0);
    });
  });
});
