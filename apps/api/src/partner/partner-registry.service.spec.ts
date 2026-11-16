import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test, TestingModule } from '@nestjs/testing';

import {
  MINIPAY_DRAFT_ACTIONS,
  MINIPAY_PARTNER_KEY,
} from './partner-program.contract';
import { MongoPartnerAppAdapter } from './partner-app.mongo.adapter';
import { PartnerAppPort } from './partner-app.port';
import { PartnerRegistryService } from './partner-registry.service';
import { PartnerApp } from './schemas/partner-app.schema';

/**
 * Minimal Mongoose model stand-in — every method is a `jest.fn()` so a test
 * can dial in the exact shape the code under test needs. We deliberately
 * do NOT boot mongodb-memory-server here: the registry's contract is
 * "canonicalize on write, refuse to serve bad rows on read", which is a
 * pure-TypeScript property. An in-memory Mongo would only add wall-clock
 * without exercising a rule that isn't already covered.
 */
type MockModel = {
  find: jest.Mock;
  findOne: jest.Mock;
  create: jest.Mock;
  findOneAndUpdate: jest.Mock;
};

function makeModel(): MockModel {
  return {
    find: jest.fn(),
    findOne: jest.fn(),
    create: jest.fn(),
    findOneAndUpdate: jest.fn(),
  };
}

/** A stand-in for a hydrated document: the adapter reads it with `toObject()`. */
function hydrated<T extends object>(row: T): T & { toObject: () => T } {
  return { ...row, toObject: () => ({ ...row }) };
}

async function makeService(model: MockModel): Promise<PartnerRegistryService> {
  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      PartnerRegistryService,
      { provide: getModelToken(PartnerApp.name), useValue: model },
      {
        provide: PartnerAppPort,
        useValue: new MongoPartnerAppAdapter(model as never),
      },
    ],
  }).compile();
  return moduleRef.get(PartnerRegistryService);
}

describe('PartnerRegistryService', () => {
  let model: MockModel;
  let service: PartnerRegistryService;

  beforeEach(async () => {
    model = makeModel();
    service = await makeService(model);
  });

  describe('create', () => {
    it('rejects a partner_key that is blank after trimming', async () => {
      // The empty-key case can slip past a naive `if (!key)` because
      // whitespace is truthy — normaliseKey trims first, then rejects.
      await expect(
        service.create({
          partner_key: '   ',
          display_name: 'Bad',
          identity: { primary: 'wallet_address' },
        } as never),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects when canonicalization throws (contract violation)', async () => {
      // partner_attested + rank_bearing:true is the case the contract
      // throws on hard (see canonicalizePartnerAction). If canonicalize
      // ever quietly downgrades this to false, the service would happily
      // persist a display-only action tagged as leaderboard-bearing, and
      // the next ingest could mint points from an unverified attestation.
      model.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      });
      await expect(
        service.create({
          partner_key: 'newpartner',
          display_name: 'New',
          identity: { primary: 'wallet_address' },
          actions: [
            {
              action_key: 'attested',
              verification_mode: 'partner_attested',
              rank_bearing: true, // ← contract violation
              value_kind: 'count',
              settlement_hold_hours: 0,
              per_user_cap: null,
              enabled: true,
            },
          ],
        } as never),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects duplicate partner_key with 409', async () => {
      model.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue({ partner_key: 'dup' }),
      });
      await expect(
        service.create({
          partner_key: 'dup',
          display_name: 'Dup',
          identity: { primary: 'wallet_address' },
        } as never),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('requires chain_config when any action is chain_receipt', async () => {
      // A chain_receipt action without a chain_config is nonsense — there
      // is no chain to receipt against, so a bad ingest could accept
      // amount_minor from anywhere. Refuse it on write.
      model.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      });
      await expect(
        service.create({
          partner_key: 'chained',
          display_name: 'Chained',
          identity: { primary: 'wallet_address' },
          actions: [
            {
              action_key: 'transfer',
              verification_mode: 'chain_receipt',
              rank_bearing: true,
              value_kind: 'amount_minor',
              settlement_hold_hours: 0,
              per_user_cap: null,
              enabled: true,
            },
          ],
        } as never),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('getByKey', () => {
    it('normalises the incoming key to lowercase before looking up', async () => {
      // Partner keys are canonically lowercase (matches the schema slug).
      // A GET on "MiniPay" must resolve the same row as "minipay" or
      // support tickets will spiral chasing "the row exists but the API
      // says 404".
      model.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          partner_key: 'minipay',
          status: 'draft',
          identity: { primary: 'wallet_address' },
          auth_mode: 'hmac',
          actions: [],
          deeplink_key: 'minipay',
          config_revision: 0,
          daily_point_cap: null,
          chain_config: null,
          ingest_limits: {
            max_batch: 100,
            max_body_bytes: 262_144,
            replay_window_hours: 24,
          },
        }),
      });
      const summary = await service.getByKey('  MiniPay  ');
      expect(model.findOne).toHaveBeenCalledWith({ partner_key: 'minipay' });
      expect(summary.partner_key).toBe('minipay');
    });

    it('throws NotFound when the partner does not exist', async () => {
      model.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      });
      await expect(service.getByKey('ghost')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('seedMiniPayDraft', () => {
    it('inserts the MiniPay draft when nothing exists (created: true)', async () => {
      // Fresh install path. The seed must produce exactly the epic's
      // canonical action set — not a subset, not a superset — because
      // any drift here silently changes what the customer app sees on
      // day one.
      model.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue(null),
      });
      model.create.mockImplementation(async (arg: unknown) => {
        return {
          ...(arg as object),
          toObject: () => ({ ...(arg as object) }),
        };
      });

      const result = await service.seedMiniPayDraft();
      expect(result.created).toBe(true);
      expect(model.create).toHaveBeenCalledTimes(1);
      const createArg = model.create.mock.calls[0][0] as {
        partner_key: string;
        actions: { action_key: string }[];
        status: string;
      };
      expect(createArg.partner_key).toBe(MINIPAY_PARTNER_KEY);
      expect(createArg.status).toBe('draft');
      // Guard against a well-meaning "add a new default action" from
      // silently shipping — the epic pins these 8 shapes.
      expect(createArg.actions.map((a) => a.action_key).sort()).toEqual(
        MINIPAY_DRAFT_ACTIONS.map((a) => a.action_key).sort(),
      );
    });

    it('is idempotent when the partner already exists (created: false)', async () => {
      // Repeated seed calls must NOT throw a 409 and must NOT create a
      // second row. This is what lets an operator safely re-run the seed
      // as part of a runbook.
      model.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue({
          partner_key: MINIPAY_PARTNER_KEY,
          status: 'sandbox',
          identity: { primary: 'wallet_address' },
          auth_mode: 'hmac',
          actions: [...MINIPAY_DRAFT_ACTIONS],
          deeplink_key: MINIPAY_PARTNER_KEY,
          config_revision: 5,
          daily_point_cap: null,
          chain_config: null,
          ingest_limits: {
            max_batch: 100,
            max_body_bytes: 262_144,
            replay_window_hours: 24,
          },
        }),
      });
      model.findOneAndUpdate.mockResolvedValue(
        hydrated({
          partner_key: MINIPAY_PARTNER_KEY,
          status: 'draft',
          identity: { primary: 'wallet_address' },
          auth_mode: 'hmac',
          actions: [...MINIPAY_DRAFT_ACTIONS],
          deeplink_key: MINIPAY_PARTNER_KEY,
          config_revision: 5,
          daily_point_cap: null,
          chain_config: null,
          ingest_limits: {
            max_batch: 100,
            max_body_bytes: 262_144,
            replay_window_hours: 24,
          },
        }),
      );

      const result = await service.seedMiniPayDraft();
      expect(result.created).toBe(false);
      expect(model.create).not.toHaveBeenCalled();
      expect(model.findOneAndUpdate).toHaveBeenCalledTimes(1);
    });
  });
});
