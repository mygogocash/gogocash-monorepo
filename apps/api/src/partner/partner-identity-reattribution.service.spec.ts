import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';

import { MongoQuestOutboxAdapter } from 'src/quest-task-engine/quest-outbox.mongo.adapter';
import { QuestOutboxPort } from 'src/quest-task-engine/quest-outbox.port';

import { PartnerIdentityReattributionService } from './partner-identity-reattribution.service';
import { PartnerPort } from './partner.port';
import { PartnerRegistryService } from './partner-registry.service';
import { partnerPortFromModels } from './testing/partner-port-test-adapter';

const USER_ID = new Types.ObjectId();
const RECEIPT_ID = new Types.ObjectId();

function liveSignupAction() {
  return {
    action_key: 'signup',
    verification_mode: 'first_party' as const,
    rank_bearing: false,
    value_kind: 'count' as const,
    settlement_hold_hours: 0,
    per_user_cap: 1,
    enabled: true,
  };
}

function makeRegistry(
  overrides: Record<string, unknown> = {},
): PartnerRegistryService {
  return {
    getByKey: jest.fn().mockResolvedValue({
      partner_key: 'minipay',
      status: 'live',
      config_revision: 3,
      actions: [liveSignupAction()],
      ...overrides,
    }),
  } as unknown as PartnerRegistryService;
}

type ReceiptRow = {
  _id: Types.ObjectId;
  partner_key: string;
  credential_env: 'live' | 'sandbox';
  event_id: string;
  action_key: string;
  outcome: string;
  quarantine_reason: string | null;
  user_id: Types.ObjectId | null;
  identity_provider: string;
  external_user_id: string;
  occurred_at: Date | null;
  amount_minor: number | null;
  tx_hash: string | null;
  log_index: number | null;
  chain_id: number | null;
  config_revision: number;
};

function makeReceiptModel(rows: ReceiptRow[]) {
  const matches = (
    filter: Record<string, unknown>,
    candidate: ReceiptRow,
  ): boolean =>
    Object.entries(filter).every(([key, value]) => {
      const current = (candidate as Record<string, unknown>)[key];
      return current === value;
    });

  return {
    find: jest.fn((filter: Record<string, unknown>) => ({
      lean: jest.fn(async () => rows.filter((row) => matches(filter, row))),
    })),
    findOneAndUpdate: jest.fn(
      async (
        filter: Record<string, unknown>,
        update: { $set?: Record<string, unknown> },
      ) => {
        const row = rows.find((candidate) => matches(filter, candidate));
        if (!row) return null;
        Object.assign(row, update.$set ?? {});
        return row;
      },
    ),
    updateOne: jest.fn(
      async (
        filter: Record<string, unknown>,
        update: { $set?: Record<string, unknown> },
      ) => {
        const row = rows.find((candidate) => matches(filter, candidate));
        if (!row) return { matchedCount: 0, modifiedCount: 0 };
        Object.assign(row, update.$set ?? {});
        return { matchedCount: 1, modifiedCount: 1 };
      },
    ),
    updateMany: jest.fn(),
  };
}

function makeOutboxModel() {
  const rows: Array<Record<string, unknown>> = [];
  return {
    rows,
    create: jest.fn(async (doc: Record<string, unknown>) => {
      const clash = rows.find(
        (row) =>
          row.source_type === doc.source_type &&
          row.source_event_id === doc.source_event_id,
      );
      if (clash) {
        const err = new Error('E11000 duplicate key error') as Error & {
          code: number;
        };
        err.code = 11000;
        throw err;
      }
      rows.push(doc);
      return doc;
    }),
    findOne: jest.fn((filter: Record<string, unknown>) => {
      const match = rows.find((row) => {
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
    }),
  };
}

async function makeService(input: {
  receiptModel: ReturnType<typeof makeReceiptModel>;
  outboxModel: ReturnType<typeof makeOutboxModel>;
  registry: PartnerRegistryService;
}): Promise<PartnerIdentityReattributionService> {
  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      PartnerIdentityReattributionService,
      {
        provide: PartnerPort,
        useValue: partnerPortFromModels({ receipts: input.receiptModel }),
      },
      {
        provide: QuestOutboxPort,
        useValue: new MongoQuestOutboxAdapter(input.outboxModel as never),
      },
      {
        provide: PartnerRegistryService,
        useValue: input.registry,
      },
    ],
  }).compile();
  return moduleRef.get(PartnerIdentityReattributionService);
}

describe('PartnerIdentityReattributionService', () => {
  describe('reattributeQuarantined > given a LIVE PARTNER_IDENTITY_UNLINKED receipt > then promotes to accepted and emits QuestOutbox', () => {
    it('stamps user_id, flips outcome, and queues the award so partner retry is not required', async () => {
      const occurredAt = new Date('2026-07-30T10:00:00.000Z');
      const rows: ReceiptRow[] = [
        {
          _id: RECEIPT_ID,
          partner_key: 'minipay',
          credential_env: 'live',
          event_id: 'evt-pre-link',
          action_key: 'signup',
          outcome: 'quarantined',
          quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
          user_id: null,
          identity_provider: 'minipay',
          external_user_id: '0xabc',
          occurred_at: occurredAt,
          amount_minor: null,
          tx_hash: null,
          log_index: null,
          chain_id: null,
          config_revision: 3,
        },
      ];
      const receiptModel = makeReceiptModel(rows);
      const outboxModel = makeOutboxModel();
      const service = await makeService({
        receiptModel,
        outboxModel,
        registry: makeRegistry(),
      });

      const promoted = await service.reattributeQuarantined({
        userId: USER_ID,
        provider: 'minipay',
        externalUserId: '0xabc',
      });

      expect(promoted).toBe(1);
      expect(rows[0]).toMatchObject({
        outcome: 'accepted',
        quarantine_reason: null,
        user_id: USER_ID,
      });
      expect(outboxModel.rows).toHaveLength(1);
      expect(outboxModel.rows[0]).toMatchObject({
        source_type: 'partner_action',
        source_event_id: 'partner:minipay:evt-pre-link',
        aggregate_id: USER_ID.toHexString(),
        event_type: 'partner_action_recorded',
      });
      expect(outboxModel.rows[0]!.payload).toMatchObject({
        config_revision: 3,
      });
      // Must not use the legacy stamp-only updateMany path — that left
      // outcome=quarantined forever and partner retries returned duplicate.
      expect(receiptModel.updateMany).not.toHaveBeenCalled();
    });

    it('does not treat a neighbouring evt-2 outbox row as matching evt and creates the outbox row for evt', async () => {
      const rows: ReceiptRow[] = [
        {
          _id: RECEIPT_ID,
          partner_key: 'minipay',
          credential_env: 'live',
          event_id: 'evt',
          action_key: 'signup',
          outcome: 'quarantined',
          quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
          user_id: null,
          identity_provider: 'minipay',
          external_user_id: '0xabc',
          occurred_at: new Date('2026-07-30T10:00:00.000Z'),
          amount_minor: null,
          tx_hash: null,
          log_index: null,
          chain_id: null,
          config_revision: 3,
        },
      ];
      const receiptModel = makeReceiptModel(rows);
      const outboxModel = makeOutboxModel();
      outboxModel.rows.push({
        source_type: 'partner_action',
        source_event_id: 'partner:minipay:evt-2',
        aggregate_id: USER_ID.toHexString(),
        event_type: 'partner_action_recorded',
        status: 'pending',
      });
      const service = await makeService({
        receiptModel,
        outboxModel,
        registry: makeRegistry(),
      });

      const promoted = await service.reattributeQuarantined({
        userId: USER_ID,
        provider: 'minipay',
        externalUserId: '0xabc',
      });

      expect(promoted).toBe(1);
      expect(rows[0]).toMatchObject({
        outcome: 'accepted',
        quarantine_reason: null,
        user_id: USER_ID,
      });
      expect(outboxModel.create).toHaveBeenCalledTimes(1);
      expect(outboxModel.rows).toHaveLength(2);
      expect(
        outboxModel.rows.some(
          (row) => row.source_event_id === 'partner:minipay:evt',
        ),
      ).toBe(true);
    });
  });

  describe('reattributeQuarantined > given a sandbox identity quarantine > then accepts without outbox', () => {
    it('flips the receipt to accepted and leaves QuestOutbox empty', async () => {
      const rows: ReceiptRow[] = [
        {
          _id: RECEIPT_ID,
          partner_key: 'minipay',
          credential_env: 'sandbox',
          event_id: 'evt-sandbox-pre-link',
          action_key: 'signup',
          outcome: 'quarantined',
          quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
          user_id: null,
          identity_provider: 'minipay',
          external_user_id: '0xabc',
          occurred_at: new Date(),
          amount_minor: null,
          tx_hash: null,
          log_index: null,
          chain_id: null,
          config_revision: 3,
        },
      ];
      const receiptModel = makeReceiptModel(rows);
      const outboxModel = makeOutboxModel();
      const service = await makeService({
        receiptModel,
        outboxModel,
        registry: makeRegistry(),
      });

      const promoted = await service.reattributeQuarantined({
        userId: USER_ID,
        provider: 'minipay',
        externalUserId: '0xabc',
      });

      expect(promoted).toBe(1);
      expect(rows[0]?.outcome).toBe('accepted');
      expect(outboxModel.rows).toHaveLength(0);
    });
  });

  describe('reattributeQuarantined > given PartnerApp.status blocks ingest > then does not mint on delayed identity link', () => {
    it.each([
      ['suspended', 'live'],
      ['draft', 'live'],
      ['sandbox', 'live'],
    ] as const)(
      'status=%s + credential_env=%s stamps user_id, keeps quarantine, and skips QuestOutbox',
      async (status, credentialEnv) => {
        const rows: ReceiptRow[] = [
          {
            _id: RECEIPT_ID,
            partner_key: 'minipay',
            credential_env: credentialEnv,
            event_id: `evt-status-${status}`,
            action_key: 'signup',
            outcome: 'quarantined',
            quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
            user_id: null,
            identity_provider: 'minipay',
            external_user_id: '0xabc',
            occurred_at: new Date('2026-08-02T10:00:00.000Z'),
            amount_minor: null,
            tx_hash: null,
            log_index: null,
            chain_id: null,
            config_revision: 3,
          },
        ];
        const receiptModel = makeReceiptModel(rows);
        const outboxModel = makeOutboxModel();
        const service = await makeService({
          receiptModel,
          outboxModel,
          registry: makeRegistry({ status }),
        });

        const promoted = await service.reattributeQuarantined({
          userId: USER_ID,
          provider: 'minipay',
          externalUserId: '0xabc',
        });

        expect(promoted).toBe(0);
        expect(rows[0]).toMatchObject({
          outcome: 'quarantined',
          quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
          user_id: USER_ID,
        });
        expect(outboxModel.create).not.toHaveBeenCalled();
        expect(outboxModel.rows).toHaveLength(0);
        expect(receiptModel.updateOne).toHaveBeenCalled();
        expect(receiptModel.findOneAndUpdate).not.toHaveBeenCalled();
      },
    );
  });

  describe('reattributeQuarantined > given the promote path fails > then it swallows and returns 0', () => {
    it('never propagates errors so the calling link() is not blocked', async () => {
      const receiptModel = {
        find: jest.fn(() => ({
          lean: jest.fn().mockRejectedValue(new Error('mongo blew up')),
        })),
        findOneAndUpdate: jest.fn(),
        updateMany: jest.fn(),
      };
      const service = await makeService({
        receiptModel: receiptModel as never,
        outboxModel: makeOutboxModel(),
        registry: makeRegistry(),
      });
      const stamped = await service.reattributeQuarantined({
        userId: new Types.ObjectId(),
        provider: 'minipay',
        externalUserId: '0xabc',
      });
      expect(stamped).toBe(0);
    });
  });

  describe('reattributeQuarantined > given a blank identity > then it short-circuits', () => {
    it('does not scan when provider or externalUserId is empty', async () => {
      const receiptModel = makeReceiptModel([]);
      const service = await makeService({
        receiptModel,
        outboxModel: makeOutboxModel(),
        registry: makeRegistry(),
      });
      await service.reattributeQuarantined({
        userId: new Types.ObjectId(),
        provider: '',
        externalUserId: '0xabc',
      });
      await service.reattributeQuarantined({
        userId: new Types.ObjectId(),
        provider: 'minipay',
        externalUserId: '',
      });
      expect(receiptModel.find).not.toHaveBeenCalled();
    });
  });
});
