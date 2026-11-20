import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CreditScoresService } from './credit-scores.service';
import { CREDIT_SCORES_PORT_PROVIDER } from './credit-scores.mongo.adapter';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { CreditScoreConfig } from './schemas/credit-score-config.schema';
import {
  CreditScoreAudit,
  CreditScoreAuditSchema,
} from './schemas/credit-score-audit.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
import { Membership } from '../membership/schemas/membership.schema';
import { createConnection, model, Types } from 'mongoose';
import { REVENUECAT_OPTIONS } from 'src/customer-billing/revenuecat.types';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';

const revenueCatOptions = {
  acceptedEnvironment: 'production',
  apiBaseUrl: 'https://api.revenuecat.com/v1',
  apiKey: 'secret',
  enabled: true,
  entitlementId: 'gogopass',
  productIds: ['gogopass_annual_thb', 'gogopass_monthly_thb'],
  purchaseOpensAt: null,
  restoreBehavior: 'keep_original',
  tierId: '65f0c0ffee1234567890abce',
  webhookAuthorization: 'authorization',
  webhookHmacSecret: 'a'.repeat(64),
} as const;

describe('CreditScoresService', () => {
  let service: CreditScoresService;
  let userModel: any;
  let creditScoreConfigModel: any;
  let creditScoreAuditModel: any;
  let conversionModel: any;
  let membershipModel: any;
  let adminActivity: any;
  let latestAuditExec: jest.Mock;
  let latestAuditSort: jest.Mock;

  beforeEach(async () => {
    userModel = {
      find: jest.fn().mockReturnThis(),
      findById: jest.fn().mockReturnThis(),
      findByIdAndUpdate: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
      countDocuments: jest.fn().mockReturnThis(),
      // #4070: the rating read's compare-and-set write. Matches by default.
      updateOne: jest.fn(() => ({
        exec: jest.fn().mockResolvedValue({
          acknowledged: true,
          matchedCount: 1,
          modifiedCount: 1,
        }),
      })),
    };

    creditScoreConfigModel = {
      findOne: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({
        toObject: () => ({
          tiers: [{ name: 'Gold', min_score: 500, max_score: 1000 }],
          weights: {
            conversion_count: 0.25,
            total_spend: 0.25,
            referral_count: 0.25,
            account_age_days: 0.25,
          },
          max_score: 1000,
        }),
      }),
      findOneAndUpdate: jest.fn().mockReturnThis(),
    };

    latestAuditExec = jest.fn().mockResolvedValue(null);
    latestAuditSort = jest.fn(() => ({
      lean: jest.fn(() => ({ exec: latestAuditExec })),
    }));
    creditScoreAuditModel = {
      find: jest.fn().mockReturnThis(),
      sort: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({
        toObject: () => ({ change_type: 'manual_override' }),
      }),
      // #4070 slice 2: the newest audit row for one member. Its own chain, so
      // the list reads above keep their array answer.
      findOne: jest.fn(() => ({ sort: latestAuditSort })),
    };

    conversionModel = {
      countDocuments: jest.fn().mockReturnThis(),
      aggregate: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue([]),
    };

    membershipModel = {
      findOne: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnThis(),
      exec: jest.fn().mockResolvedValue(null),
    };

    adminActivity = {
      append: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CreditScoresService,
        CREDIT_SCORES_PORT_PROVIDER,
        { provide: getModelToken(User.name), useValue: userModel },
        {
          provide: getModelToken(CreditScoreConfig.name),
          useValue: creditScoreConfigModel,
        },
        {
          provide: getModelToken(CreditScoreAudit.name),
          useValue: creditScoreAuditModel,
        },
        { provide: getModelToken(Conversion.name), useValue: conversionModel },
        { provide: getModelToken(Membership.name), useValue: membershipModel },
        { provide: AdminActivityService, useValue: adminActivity },
        { provide: REVENUECAT_OPTIONS, useValue: revenueCatOptions },
      ],
    }).compile();

    service = module.get<CreditScoresService>(CreditScoresService);
  });

  it('returns the default config without writing on a viewer read', async () => {
    const config = await service.getConfig();
    expect(config).toBeDefined();
    expect(config.max_score).toBe(1000);
    expect(creditScoreConfigModel.create).not.toHaveBeenCalled();
  });

  it('throws NotFoundException when overriding score for missing user', async () => {
    const validId = new Types.ObjectId().toHexString();
    userModel.exec.mockResolvedValue(null);

    await expect(
      service.override(validId, 600, 'good performance', {
        id: 'admin1',
        label: 'Admin',
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('executes score override and logs audit activity', async () => {
    const validId = new Types.ObjectId().toHexString();
    userModel.exec.mockResolvedValue({
      _id: validId,
      credit_score: 100,
      credit_tier: 'Bronze',
    });

    const audit = await service.override(validId, 600, 'bonus adjustment', {
      id: 'admin1',
      label: 'Admin',
    });
    expect(audit).toBeDefined();
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'credit_score.overridden',
        entity_id: validId,
      }),
    );
  });

  it("override > stores the acting admin's name and role on the audit row (#4070)", async () => {
    const validId = new Types.ObjectId().toHexString();
    userModel.exec.mockResolvedValue({
      _id: validId,
      credit_score: 690,
      credit_tier: 'Silver',
    });

    await service.override(validId, 700, 'goodwill', {
      id: 'admin-7',
      label: 'nok.s',
      role: 'approver',
    });

    expect(creditScoreAuditModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        change_type: 'manual_override',
        admin_id: 'admin-7',
        admin_label: 'nok.s',
        admin_role: 'approver',
      }),
    );
  });

  it('override > a session with no role stores admin_role null, never a guess (#4070)', async () => {
    const validId = new Types.ObjectId().toHexString();
    userModel.exec.mockResolvedValue({
      _id: validId,
      credit_score: 690,
      credit_tier: 'Silver',
    });

    await service.override(validId, 700, 'goodwill', {
      id: 'admin-7',
      label: 'nok.s',
    });

    expect(creditScoreAuditModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ admin_label: 'nok.s', admin_role: null }),
    );
  });

  // #4786: once the nightly purge has erased a member (`anonymized_at`), an
  // override puts no score or tier back on the row and writes neither the
  // audit row nor the activity log. The 30-day grace window is not refused.
  describe('override > an erased member (#4786)', () => {
    const ACTOR = { id: 'admin-7', label: 'nok.s', role: 'approver' };
    // The words the admin contact edits already answer with (#4422).
    const ERASED_MESSAGE =
      "This member's personal data was removed, so their profile and contacts can't be changed.";
    const VIETNAM_ONLY: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['VN'] },
      countrySet: ['VN'],
    };
    const UserDocumentModel = createConnection().model(User.name, UserSchema);
    /** What the purge writes (UserService.purgeDueAccountDeletions). */
    const PURGE = {
      anonymized_at: new Date('2026-10-02T03:00:00.000Z'),
      disabled: true,
      credit_score: 0,
      credit_tier: 'none',
    };
    /** A Thai member whose deletion is due, before or after the purge. */
    const member = (id: string, fields: Record<string, unknown> = {}) => ({
      _id: new Types.ObjectId(id),
      market: 'TH',
      credit_score: 690,
      credit_tier: 'Silver',
      deletion_requested_at: new Date('2026-09-01T05:00:00.000Z'),
      deletion_scheduled_for: new Date('2026-10-01T05:00:00.000Z'),
      anonymized_at: null,
      ...fields,
    });

    /**
     * One stored row that the read and both write shapes share. The read
     * answers `shape(row)`. `updateOne` matches its filter as Mongo does (a
     * null value also matches a missing field).
     */
    function storeMember(
      row: Record<string, unknown>,
      shape: (stored: Record<string, unknown>) => unknown = (stored) => ({
        ...stored,
      }),
    ) {
      const stored = { ...row };
      userModel.findById.mockImplementation(() => ({
        lean: () => ({ exec: async () => shape(stored) }),
      }));
      userModel.findByIdAndUpdate.mockImplementation(
        (_id: unknown, update: { $set: Record<string, unknown> }) => ({
          exec: async () => {
            Object.assign(stored, update.$set);
            return null;
          },
        }),
      );
      userModel.updateOne.mockImplementation(
        (
          filter: Record<string, unknown>,
          update: { $set: Record<string, unknown> },
        ) => ({
          exec: async () => {
            const hit = Object.entries(filter).every(([key, value]) =>
              key === '_id'
                ? String(value) === String(stored._id)
                : (stored[key] ?? null) === value,
            );
            if (hit) Object.assign(stored, update.$set);
            return {
              acknowledged: true,
              matchedCount: hit ? 1 : 0,
              modifiedCount: hit ? 1 : 0,
            };
          },
        }),
      );
      return stored;
    }

    function expectNoScoreAndNoLogRow(stored: Record<string, unknown>) {
      expect(stored.credit_score).toBe(0);
      expect(stored.credit_tier).toBe('none');
      expect(creditScoreAuditModel.create).not.toHaveBeenCalled();
      expect(adminActivity.append).not.toHaveBeenCalled();
    }

    it.each([
      ['a lean', (stored: Record<string, unknown>) => ({ ...stored })],
      // A hydrated document copies none of its schema paths when spread, so
      // the check must read anonymized_at from the document itself.
      [
        'a hydrated Mongoose',
        (stored: Record<string, unknown>) =>
          UserDocumentModel.hydrate({ ...stored }),
      ],
    ])(
      'given %s erased member document > then 409 in the contact edits words, before any write',
      async (_label, shape) => {
        const validId = new Types.ObjectId().toHexString();
        const stored = storeMember(member(validId, PURGE), shape);

        await expect(
          service.override(validId, 700, 'goodwill', ACTOR),
        ).rejects.toMatchObject({ status: 409, message: ERASED_MESSAGE });
        expectNoScoreAndNoLogRow(stored);
        expect(userModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(userModel.updateOne).not.toHaveBeenCalled();
      },
    );

    it("given an admin outside the member's countries > then the country refusal comes first and nothing is written", async () => {
      const validId = new Types.ObjectId().toHexString();
      const stored = storeMember(member(validId, PURGE));

      await expect(
        service.override(validId, 700, 'goodwill', ACTOR, VIETNAM_ONLY),
      ).rejects.toMatchObject({ status: 403, message: ADMIN_GEO_OUT_OF_SCOPE });
      expectNoScoreAndNoLogRow(stored);
    });

    it('given a member still in the 30-day deletion grace window > then the override is written as before', async () => {
      const validId = new Types.ObjectId().toHexString();
      const stored = storeMember(member(validId));

      await service.override(validId, 700, 'goodwill', ACTOR);

      expect(stored.credit_score).toBe(700);
      expect(stored.credit_tier).toBe('Gold');
      expect(creditScoreAuditModel.create).toHaveBeenCalledTimes(1);
      expect(creditScoreAuditModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ previous_score: 690, new_score: 700 }),
      );
      expect(adminActivity.append).toHaveBeenCalledTimes(1);
    });

    it('given the purge erases the member after the read and before the write > then 409 and the score stays erased', async () => {
      const validId = new Types.ObjectId().toHexString();
      const stored = storeMember(member(validId));
      // The config read runs between the member read and the score write.
      creditScoreConfigModel.exec.mockImplementation(async () => {
        Object.assign(stored, PURGE);
        return null;
      });

      await expect(
        service.override(validId, 700, 'goodwill', ACTOR),
      ).rejects.toMatchObject({ status: 409, message: ERASED_MESSAGE });
      expectNoScoreAndNoLogRow(stored);
    });
  });

  describe('override > a blank reason (#4070)', () => {
    const ACTOR = { id: 'admin-7', label: 'nok.s', role: 'approver' };
    // The real audit schema, so `create` refuses a blank reason the way
    // production does.
    const AuditModel = model(
      `CreditScoreAudit4070_${Date.now()}_blank_reason`,
      CreditScoreAuditSchema,
    );

    function storedMember(validId: string) {
      const stored: Record<string, unknown> = {
        _id: validId,
        credit_score: 690,
        credit_tier: 'Silver',
      };
      userModel.findById.mockImplementation(() => ({
        lean: () => ({ exec: async () => ({ ...stored }) }),
      }));
      userModel.updateOne.mockImplementation(
        (_filter: unknown, update: { $set: Record<string, unknown> }) => ({
          exec: async () => {
            Object.assign(stored, update.$set);
            return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
          },
        }),
      );
      creditScoreAuditModel.create.mockImplementation(
        async (row: Record<string, unknown>) => {
          const doc = new AuditModel(row);
          await doc.validate();
          return doc;
        },
      );
      return stored;
    }

    it.each([
      ['an empty', ''],
      ['a whitespace-only', '   '],
    ])(
      'refuses %s reason with 400 before anything is written, so the score is unchanged',
      async (_label, reason) => {
        const validId = new Types.ObjectId().toHexString();
        const stored = storedMember(validId);

        await expect(
          service.override(validId, 700, reason, ACTOR),
        ).rejects.toThrow(BadRequestException);

        expect(stored.credit_score).toBe(690);
        expect(stored.credit_tier).toBe('Silver');
        expect(userModel.findByIdAndUpdate).not.toHaveBeenCalled();
        expect(userModel.updateOne).not.toHaveBeenCalled();
        expect(creditScoreAuditModel.create).not.toHaveBeenCalled();
        expect(adminActivity.append).not.toHaveBeenCalled();
        expect(userModel.findById).not.toHaveBeenCalled();
      },
    );

    it('stores the reason trimmed on the audit row and the activity log', async () => {
      const validId = new Types.ObjectId().toHexString();
      const stored = storedMember(validId);

      await service.override(validId, 700, '  goodwill  ', ACTOR);

      expect(stored.credit_score).toBe(700);
      expect(creditScoreAuditModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'goodwill' }),
      );
      expect(adminActivity.append).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({ reason: 'goodwill' }),
        }),
      );
    });
  });

  it("getAudit > reads the member's rows newest first (#4070)", async () => {
    const validId = new Types.ObjectId().toHexString();
    userModel.exec.mockResolvedValue({ _id: validId });

    await service.getAudit(validId);

    expect(String(creditScoreAuditModel.find.mock.calls[0][0].user_id)).toBe(
      validId,
    );
    expect(creditScoreAuditModel.sort).toHaveBeenCalledWith({ createdAt: -1 });
  });

  it('getOrRefreshCustomerRating > given valid user > computes, persists, and returns rating payload', async () => {
    const validId = new Types.ObjectId().toHexString();
    const createdAt = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    creditScoreConfigModel.exec.mockResolvedValue({
      tiers: [
        { name: 'Bronze', min_score: 0, max_score: 200 },
        { name: 'Silver', min_score: 201, max_score: 500 },
        { name: 'Gold', min_score: 501, max_score: 800 },
        { name: 'Platinum', min_score: 801, max_score: 1000 },
      ],
      weights: {
        conversion_count: 0.25,
        total_spend: 0.25,
        referral_count: 0.25,
        account_age_days: 0.25,
      },
      max_score: 1000,
    });

    // findById used twice (user lookup in calculateScore + optional refresh path)
    userModel.findById.mockReturnValue({
      lean: () => ({
        exec: jest.fn().mockResolvedValue({
          _id: validId,
          credit_score: 0,
          credit_tier: 'none',
          email_verified: true,
          mobile: '+66810000000',
          username: 'demo',
          birthdate: '1990-01-01',
          createdAt,
        }),
      }),
    });
    userModel.countDocuments.mockReturnValue({
      exec: jest.fn().mockResolvedValue(2), // referrals
    });
    conversionModel.countDocuments.mockReturnValue({
      exec: jest.fn().mockResolvedValue(4),
    });
    conversionModel.aggregate.mockReturnValue({
      exec: jest.fn().mockResolvedValue([{ total: 5000 }]),
    });

    const result = await service.getOrRefreshCustomerRating(validId);

    expect(result.score).toBeGreaterThanOrEqual(0);
    expect(result.max_score).toBe(1000);
    expect(['Bronze', 'Silver', 'Gold', 'Platinum', 'none']).toContain(
      result.tier,
    );
    expect(result.breakdown).toEqual(
      expect.objectContaining({
        conversion_count: 4,
        total_spend: 5000,
        referral_count: 2,
      }),
    );
    expect(result.verification).toEqual({
      email_verified: true,
      phone_verified: true,
      profile_complete: true,
    });
    expect(userModel.updateOne).toHaveBeenCalled();
  });

  it('getOrRefreshCustomerRating > given an active provider membership > applies the 20% boost once to the freshly computed base score', async () => {
    const validId = new Types.ObjectId().toHexString();
    const baseBreakdown = {
      conversion_count: 4,
      total_spend: 5000,
      referral_count: 2,
      account_age_days: 10,
      weighted_conversion: 0.01,
      weighted_spend: 0.0125,
      weighted_referral: 0.01,
      weighted_age: 0.0068,
      raw_total: 0.501,
      final_score: 501,
    };
    jest.spyOn(service, 'getConfig').mockResolvedValue({
      tiers: [
        { name: 'Silver', min_score: 0, max_score: 500 },
        { name: 'Gold', min_score: 501, max_score: 800 },
        { name: 'Platinum', min_score: 801, max_score: 1000 },
      ],
      max_score: 1000,
    } as any);
    jest.spyOn(service, 'calculateScore').mockResolvedValue(baseBreakdown);
    userModel.findById.mockReturnValue({
      lean: () => ({
        exec: jest.fn().mockResolvedValue({
          _id: validId,
          credit_score: 0,
          credit_tier: 'none',
          email_verified: true,
          mobile: '+66810000000',
          username: 'member',
          birthdate: '1990-01-01',
        }),
      }),
    });
    conversionModel.countDocuments.mockReturnValue({
      exec: jest.fn().mockResolvedValue(0),
    });
    conversionModel.aggregate.mockReturnValue({
      exec: jest.fn().mockResolvedValue([]),
    });
    const ratingAt = new Date();
    membershipModel.findOne.mockReturnValue({
      lean: () => ({
        exec: jest.fn().mockResolvedValue({
          // last_verified_at must be strictly before the service's qualify
          // clock. Stamping `new Date()` inside lean() is 1ms *after* the
          // pre-query `now` on a loaded CI worker and drops the boost
          // (Depot CI / api · tests on #1977).
          end_date: new Date(ratingAt.getTime() + 86_400_000),
          last_verified_at: new Date(ratingAt.getTime() - 60_000),
          provider_entitlement_id: 'gogopass',
          provider_environment: 'production',
          provider_product_id: 'gogopass_monthly_thb',
          source: 'revenuecat',
          start_date: new Date(ratingAt.getTime() - 86_400_000),
          status: 'active',
          tier_id: revenueCatOptions.tierId,
        }),
      }),
    });

    const result = await service.getOrRefreshCustomerRating(validId);

    expect(membershipModel.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        last_verified_at: { $gte: expect.any(Date) },
        provider_entitlement_id: 'gogopass',
        provider_environment: 'production',
        provider_product_id: {
          $in: ['gogopass_annual_thb', 'gogopass_monthly_thb'],
        },
        tier_id: revenueCatOptions.tierId,
      }),
    );

    expect(result).toEqual(
      expect.objectContaining({
        score: 601,
        tier: 'Gold',
        breakdown: expect.objectContaining({
          base_score: 501,
          gogopass_bonus_score: 100,
          final_score: 601,
        }),
      }),
    );
    expect(userModel.updateOne).toHaveBeenCalledWith(
      { _id: expect.anything(), credit_score: 0, credit_tier: 'none' },
      { $set: { credit_score: 601, credit_tier: 'Gold' } },
    );
  });

  it('getOrRefreshCustomerRating > given last_verified_at 1ms after the pre-query clock > still applies the boost', async () => {
    jest.useFakeTimers();
    const queryAt = new Date('2026-08-17T12:00:00.000Z');
    jest.setSystemTime(queryAt);

    const validId = new Types.ObjectId().toHexString();
    jest.spyOn(service, 'getConfig').mockResolvedValue({
      tiers: [
        { name: 'Silver', min_score: 0, max_score: 500 },
        { name: 'Gold', min_score: 501, max_score: 800 },
        { name: 'Platinum', min_score: 801, max_score: 1000 },
      ],
      max_score: 1000,
    } as any);
    jest.spyOn(service, 'calculateScore').mockResolvedValue({
      conversion_count: 4,
      total_spend: 5000,
      referral_count: 2,
      account_age_days: 10,
      weighted_conversion: 0.01,
      weighted_spend: 0.0125,
      weighted_referral: 0.01,
      weighted_age: 0.0068,
      raw_total: 0.501,
      final_score: 501,
    });
    userModel.findById.mockReturnValue({
      lean: () => ({
        exec: jest.fn().mockResolvedValue({
          _id: validId,
          credit_score: 0,
          credit_tier: 'none',
          email_verified: true,
          mobile: '+66810000000',
          username: 'member',
          birthdate: '1990-01-01',
        }),
      }),
    });
    membershipModel.findOne.mockImplementation(() => {
      jest.setSystemTime(new Date(queryAt.getTime() + 1));
      return {
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            end_date: new Date(queryAt.getTime() + 86_400_000),
            last_verified_at: new Date(),
            provider_entitlement_id: 'gogopass',
            provider_environment: 'production',
            provider_product_id: 'gogopass_monthly_thb',
            source: 'revenuecat',
            start_date: new Date(queryAt.getTime() - 86_400_000),
            status: 'active',
            tier_id: revenueCatOptions.tierId,
          }),
        }),
      };
    });

    try {
      const result = await service.getOrRefreshCustomerRating(validId);
      expect(result).toEqual(
        expect.objectContaining({
          score: 601,
          breakdown: expect.objectContaining({
            base_score: 501,
            gogopass_bonus_score: 100,
            final_score: 601,
          }),
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('getOrRefreshCustomerRating > given missing user > throws NotFoundException', async () => {
    const validId = new Types.ObjectId().toHexString();
    userModel.findById.mockReturnValue({
      lean: () => ({ exec: jest.fn().mockResolvedValue(null) }),
    });
    await expect(service.getOrRefreshCustomerRating(validId)).rejects.toThrow(
      NotFoundException,
    );
  });

  // #1426 — the config is round-tripped by the admin UI: it GETs this object and
  // PUTs it straight back. The schema has `timestamps: true`, so a raw lean()
  // document carries _id/__v/createdAt/updatedAt, none of which are on
  // UpdateCreditScoreConfigDto. With forbidNonWhitelisted: true that made every
  // save 400, so "admin-editable" never actually worked.
  describe('getConfig > round-trip safety', () => {
    const MONGO_METADATA = ['_id', '__v', 'createdAt', 'updatedAt'];

    it('given a stored config > then strips Mongo metadata so the admin PUT validates', async () => {
      creditScoreConfigModel.exec.mockResolvedValue({
        _id: new Types.ObjectId(),
        __v: 3,
        createdAt: new Date(),
        updatedAt: new Date(),
        tiers: [
          {
            name: 'Bronze',
            min_score: 0,
            max_score: 200,
            color: '#CD7F32',
            benefits: ['Basic cashback'],
            benefit_keys: ['cashback_every_purchase'],
          },
        ],
        weights: {
          conversion_count: 0.25,
          total_spend: 0.25,
          referral_count: 0.25,
          account_age_days: 0.25,
        },
        max_score: 1000,
      });

      const config = await service.getConfig();

      for (const key of MONGO_METADATA) {
        expect(config).not.toHaveProperty(key);
      }
      expect(Object.keys(config).sort()).toEqual([
        'max_score',
        'tiers',
        'weights',
      ]);
      // Nested tiers must be clean too — a sub-document _id would fail the same way.
      for (const tier of config.tiers) {
        for (const key of MONGO_METADATA) {
          expect(tier).not.toHaveProperty(key);
        }
      }
    });

    it('given a config seeded before benefit_keys existed > then backfills an empty list', async () => {
      creditScoreConfigModel.exec.mockResolvedValue({
        _id: new Types.ObjectId(),
        tiers: [
          {
            name: 'Bronze',
            min_score: 0,
            max_score: 200,
            color: '#CD7F32',
            benefits: ['Basic cashback'],
            // no benefit_keys — the pre-#1426 shape
          },
        ],
        weights: {},
        max_score: 1000,
      });

      const config = await service.getConfig();

      // Never undefined: the app maps over this, and a missing array would throw
      // rather than degrade to an empty ladder.
      expect(config.tiers[0].benefit_keys).toEqual([]);
    });
  });

  /**
   * #1426 P0 — updateConfig had ZERO coverage. It also had no validation, which
   * was harmless only because the PUT 400'd on unrelated grounds so nothing could
   * ever be saved. Now that a save can succeed, these are the guards standing
   * between an admin form and a silently mis-scored member base.
   */
  describe('updateConfig > guards (#1426)', () => {
    const ACTOR = { id: 'admin1', label: 'Admin' };
    const VALID_TIERS = [
      { name: 'Bronze', min_score: 0, max_score: 200, color: '#CD7F32' },
      { name: 'Silver', min_score: 201, max_score: 1000, color: '#C0C0C0' },
    ];

    beforeEach(() => {
      // Stored config the patch is validated and merged against.
      creditScoreConfigModel.exec.mockResolvedValue({
        _id: new Types.ObjectId(),
        tiers: [
          {
            name: 'Bronze',
            min_score: 0,
            max_score: 200,
            color: '#CD7F32',
            benefits: ['Basic cashback'],
            benefit_keys: ['cashback_every_purchase'],
          },
          {
            name: 'Silver',
            min_score: 201,
            max_score: 1000,
            color: '#C0C0C0',
            benefits: ['Priority support'],
            benefit_keys: ['priority_support'],
          },
        ],
        weights: {
          conversion_count: 0.25,
          total_spend: 0.25,
          referral_count: 0.25,
          account_age_days: 0.25,
        },
        max_score: 1000,
      });
      creditScoreConfigModel.findOneAndUpdate = jest.fn().mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            tiers: VALID_TIERS,
            weights: {},
            max_score: 1000,
          }),
        }),
      });
    });

    it('given contiguous bands covering 0..max_score > then it saves', async () => {
      await expect(
        service.updateConfig({ tiers: VALID_TIERS }, ACTOR),
      ).resolves.toBeTruthy();
      expect(creditScoreConfigModel.findOneAndUpdate).toHaveBeenCalled();
    });

    it('given overlapping bands > then rejects instead of silently first-match-winning', async () => {
      // determineTier is inclusive on both bounds and returns the FIRST match in
      // stored order, so an overlap does not error — it just resolves to whichever
      // tier sits earlier in the array.
      await expect(
        service.updateConfig(
          {
            tiers: [
              {
                name: 'Bronze',
                min_score: 0,
                max_score: 300,
                color: '#CD7F32',
              },
              {
                name: 'Silver',
                min_score: 201,
                max_score: 1000,
                color: '#C0C0C0',
              },
            ],
          },
          ACTOR,
        ),
      ).rejects.toThrow(/overlap/i);
      expect(creditScoreConfigModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given a gap between bands > then rejects instead of resolving to the none sentinel', async () => {
      await expect(
        service.updateConfig(
          {
            tiers: [
              {
                name: 'Bronze',
                min_score: 0,
                max_score: 200,
                color: '#CD7F32',
              },
              {
                name: 'Silver',
                min_score: 250,
                max_score: 1000,
                color: '#C0C0C0',
              },
            ],
          },
          ACTOR,
        ),
      ).rejects.toThrow(/201-249/);
    });

    it('given bands that stop short of max_score > then rejects', async () => {
      await expect(
        service.updateConfig(
          {
            tiers: [
              {
                name: 'Bronze',
                min_score: 0,
                max_score: 900,
                color: '#CD7F32',
              },
            ],
          },
          ACTOR,
        ),
      ).rejects.toThrow(/highest tier must end at max_score/i);
    });

    it('given percentage-scale weights > then rejects the ~100x score inflation', async () => {
      // THE dangerous case. finalScore = round(rawTotal * max_score) where
      // rawTotal sums normalized 0-1 factors times their weights, so 40/35/25
      // passes @IsNumber(), looks reasonable in a form, and inflates every score
      // by ~100x. The admin panel's inputs read as percentages today.
      await expect(
        service.updateConfig(
          {
            weights: {
              conversion_count: 40,
              total_spend: 35,
              referral_count: 25,
              account_age_days: 0,
            },
          },
          ACTOR,
        ),
      ).rejects.toThrow(/0-1 fraction/i);
    });

    it('given weights that do not sum to 1 > then rejects so max_score stays the real ceiling', async () => {
      await expect(
        service.updateConfig(
          {
            weights: {
              conversion_count: 0.1,
              total_spend: 0.1,
              referral_count: 0.1,
              account_age_days: 0.1,
            },
          },
          ACTOR,
        ),
      ).rejects.toThrow(/sum to 1/i);
    });

    it('given a partial weight patch > then it is judged against the merged whole', async () => {
      // Every weight field is optional on the DTO. Swapping two halves while the
      // total stays 1 must be allowed.
      await expect(
        service.updateConfig(
          { weights: { conversion_count: 0.4, total_spend: 0.1 } },
          ACTOR,
        ),
      ).resolves.toBeTruthy();
    });

    it('given a tier PUT omitting benefit_keys > then it carries them forward instead of wiping', async () => {
      // `$set: { tiers }` is a whole-array replace, and benefit_keys drives the
      // customer app's ladder — losing it empties every member's benefits list.
      await service.updateConfig({ tiers: VALID_TIERS }, ACTOR);

      const [[, update]] = creditScoreConfigModel.findOneAndUpdate.mock.calls;
      const saved = update.$set.tiers;
      expect(saved[0].benefit_keys).toEqual(['cashback_every_purchase']);
      expect(saved[0].benefits).toEqual(['Basic cashback']);
      expect(saved[1].benefit_keys).toEqual(['priority_support']);
    });

    it('given an explicit benefit_keys value > then the caller wins over the stored one', async () => {
      await service.updateConfig(
        {
          tiers: [
            {
              name: 'Bronze',
              min_score: 0,
              max_score: 200,
              color: '#CD7F32',
              benefit_keys: ['all_quests'],
            },
            {
              name: 'Silver',
              min_score: 201,
              max_score: 1000,
              color: '#C0C0C0',
            },
          ],
        },
        ACTOR,
      );

      const [[, update]] = creditScoreConfigModel.findOneAndUpdate.mock.calls;
      expect(update.$set.tiers[0].benefit_keys).toEqual(['all_quests']);
    });

    it('given a max_score raised without new tiers > then rejects because the bands no longer cover it', async () => {
      await expect(
        service.updateConfig({ max_score: 2000 }, ACTOR),
      ).rejects.toThrow(/highest tier must end at max_score/i);
    });
  });

  describe('getOrRefreshCustomerRating > tier ladder (#1426)', () => {
    it('given a config > then exposes tiers with keys and WITHOUT untranslatable prose', async () => {
      const validId = new Types.ObjectId().toHexString();
      creditScoreConfigModel.exec.mockResolvedValue({
        _id: new Types.ObjectId(),
        tiers: [
          {
            name: 'Bronze',
            min_score: 0,
            max_score: 200,
            color: '#CD7F32',
            benefits: ['Basic cashback'],
            benefit_keys: ['cashback_every_purchase', 'standard_payout'],
          },
          {
            name: 'Silver',
            min_score: 201,
            max_score: 500,
            color: '#C0C0C0',
            benefits: ['Basic cashback', 'Priority support'],
            benefit_keys: ['cashback_every_purchase', 'priority_support'],
          },
        ],
        weights: {
          conversion_count: 0.25,
          total_spend: 0.25,
          referral_count: 0.25,
          account_age_days: 0.25,
        },
        max_score: 1000,
      });
      userModel.findById.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            _id: new Types.ObjectId(validId),
            email: 'a@b.co',
            email_verified: true,
            mobile: '+66800000000',
            username: 'someone',
            birthdate: '1990-01-01',
            createdAt: new Date(),
          }),
        }),
      });

      const result = await service.getOrRefreshCustomerRating(validId);

      expect(result.tiers).toHaveLength(2);
      expect(result.tiers[0]).toEqual({
        name: 'Bronze',
        min_score: 0,
        max_score: 200,
        color: '#CD7F32',
        benefit_keys: ['cashback_every_purchase', 'standard_payout'],
      });
      // THE POINT OF THE KEYS. `benefits` is admin-authored prose living in
      // Mongo, so it is outside the app's build-time translation catalog — 5 of
      // the 7 seeded values have no catalog entry and would render English to a
      // Thai member. It must never cross this boundary.
      for (const tier of result.tiers) {
        expect(tier).not.toHaveProperty('benefits');
      }
    });
  });

  describe('getOrRefreshCustomerRating > a manual override stands (#4070 slice 2)', () => {
    const TIERS = [
      { name: 'Bronze', min_score: 0, max_score: 200 },
      { name: 'Silver', min_score: 201, max_score: 500 },
      { name: 'Gold', min_score: 501, max_score: 800 },
      { name: 'Platinum', min_score: 801, max_score: 1000 },
    ];

    function memberWithStoredScore(
      validId: string,
      creditScore: number,
      creditTier: string,
    ) {
      creditScoreConfigModel.exec.mockResolvedValue({
        tiers: TIERS,
        weights: {
          conversion_count: 0.25,
          total_spend: 0.25,
          referral_count: 0.25,
          account_age_days: 0.25,
        },
        max_score: 1000,
      });
      userModel.findById.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            _id: validId,
            credit_score: creditScore,
            credit_tier: creditTier,
            email_verified: true,
            mobile: '+66810000000',
            username: 'demo',
            birthdate: '1990-01-01',
            createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
          }),
        }),
      });
      userModel.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(2),
      });
      conversionModel.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(4),
      });
      conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([{ total: 5000 }]),
      });
    }

    it('given the newest audit row is a manual override of the stored score > then the read keeps that score and tier and writes nothing', async () => {
      const validId = new Types.ObjectId().toHexString();
      memberWithStoredScore(validId, 700, 'Gold');
      latestAuditExec.mockResolvedValue({
        change_type: 'manual_override',
        new_score: 700,
        new_tier: 'Gold',
      });

      const result = await service.getOrRefreshCustomerRating(validId);

      expect(result.score).toBe(700);
      expect(result.tier).toBe('Gold');
      expect(result.next_tier).toBe('Platinum');
      expect(result.points_to_next).toBe(101);
      expect(userModel.updateOne).not.toHaveBeenCalled();
      expect(creditScoreAuditModel.create).not.toHaveBeenCalled();
      expect(
        String(creditScoreAuditModel.findOne.mock.calls[0][0].user_id),
      ).toBe(validId);
    });

    /**
     * #4070 OD1 (founder, 31 Oct 2026): while an override holds and the tier
     * bands change so the stored score would map to a different name, keep
     * the stored tier name. Do not recompute from the new bands.
     */
    it('OD1 > given an override holds and the bands now map the score to another name > then the read keeps the stored tier name and writes nothing', async () => {
      const validId = new Types.ObjectId().toHexString();
      // Old bands had Gold at 501–800 (override stored Gold for 700). New
      // bands move Gold to 850+, so a recompute would rename 700 to Silver.
      creditScoreConfigModel.exec.mockResolvedValue({
        tiers: [
          { name: 'Bronze', min_score: 0, max_score: 200 },
          { name: 'Silver', min_score: 201, max_score: 849 },
          { name: 'Gold', min_score: 850, max_score: 1000 },
        ],
        weights: {
          conversion_count: 0.25,
          total_spend: 0.25,
          referral_count: 0.25,
          account_age_days: 0.25,
        },
        max_score: 1000,
      });
      userModel.findById.mockReturnValue({
        lean: () => ({
          exec: jest.fn().mockResolvedValue({
            _id: validId,
            credit_score: 700,
            credit_tier: 'Gold',
            email_verified: true,
            mobile: '+66810000000',
            username: 'demo',
            birthdate: '1990-01-01',
            createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
          }),
        }),
      });
      userModel.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(2),
      });
      conversionModel.countDocuments.mockReturnValue({
        exec: jest.fn().mockResolvedValue(4),
      });
      conversionModel.aggregate.mockReturnValue({
        exec: jest.fn().mockResolvedValue([{ total: 5000 }]),
      });
      latestAuditExec.mockResolvedValue({
        change_type: 'manual_override',
        new_score: 700,
        new_tier: 'Gold',
      });

      const result = await service.getOrRefreshCustomerRating(validId);

      // Mutant that recomputes from the new bands returns Silver for 700.
      expect(
        service.determineTier(700, [
          { name: 'Bronze', min_score: 0, max_score: 200 },
          { name: 'Silver', min_score: 201, max_score: 849 },
          { name: 'Gold', min_score: 850, max_score: 1000 },
        ]),
      ).toBe('Silver');
      expect(result.score).toBe(700);
      expect(result.tier).toBe('Gold');
      expect(result.tier).not.toBe('Silver');
      expect(userModel.updateOne).not.toHaveBeenCalled();
      expect(creditScoreAuditModel.create).not.toHaveBeenCalled();
    });

    it('given the newest override no longer matches the stored score > then the read recomputes as before', async () => {
      const validId = new Types.ObjectId().toHexString();
      memberWithStoredScore(validId, 0, 'none');
      latestAuditExec.mockResolvedValue({
        change_type: 'manual_override',
        new_score: 700,
        new_tier: 'Gold',
      });

      const result = await service.getOrRefreshCustomerRating(validId);

      expect(result.score).not.toBe(700);
      expect(userModel.updateOne).toHaveBeenCalledTimes(1);
      expect(creditScoreAuditModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          change_type: 'calculated',
          reason: 'auto_recompute_on_read',
        }),
      );
    });

    it('reads the newest audit row first, with the row id as the tie-break', async () => {
      const validId = new Types.ObjectId().toHexString();
      memberWithStoredScore(validId, 700, 'Gold');

      await service.getOrRefreshCustomerRating(validId);

      expect(latestAuditSort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
    });

    /** One stored account that every read and write in the test shares. */
    function sharedAccount(validId: string, fields: Record<string, unknown>) {
      const stored: Record<string, unknown> = {
        _id: validId,
        email_verified: true,
        mobile: '+66810000000',
        username: 'demo',
        birthdate: '1990-01-01',
        createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
        ...fields,
      };
      userModel.findById.mockImplementation(() => ({
        lean: () => ({ exec: async () => ({ ...stored }) }),
      }));
      // Mongo's updateOne: every filter field must equal the stored value, and
      // a null filter value also matches a missing field. Both writes use it:
      // this read's compare-and-set, and override()'s write on a member that
      // is not erased (#4786).
      userModel.updateOne.mockImplementation(
        (
          filter: Record<string, unknown>,
          update: { $set: Record<string, unknown> },
        ) => ({
          exec: async () => {
            const matches = Object.entries(filter).every(([key, value]) =>
              key === '_id'
                ? String(value) === String(stored._id)
                : (stored[key] ?? null) === value,
            );
            if (matches) Object.assign(stored, update.$set);
            return {
              acknowledged: true,
              matchedCount: matches ? 1 : 0,
              modifiedCount: matches ? 1 : 0,
            };
          },
        }),
      );
      return stored;
    }

    it('given an admin override lands between the read and its write > then the write misses, the override stands and the member sees it', async () => {
      const validId = new Types.ObjectId().toHexString();
      memberWithStoredScore(validId, 300, 'Silver');
      const stored = sharedAccount(validId, {
        credit_score: 300,
        credit_tier: 'Silver',
      });
      // The read checks the audit before the override's row exists, and the
      // override's write lands before the read's write.
      latestAuditExec.mockImplementation(async () => {
        await service.override(validId, 700, 'goodwill', {
          id: 'admin-7',
          label: 'nok.s',
          role: 'approver',
        });
        return null;
      });

      const result = await service.getOrRefreshCustomerRating(validId);

      expect(stored.credit_score).toBe(700);
      expect(stored.credit_tier).toBe('Gold');
      expect(result.score).toBe(700);
      expect(result.tier).toBe('Gold');
      expect(userModel.updateOne).toHaveBeenCalledWith(
        { _id: expect.anything(), credit_score: 300, credit_tier: 'Silver' },
        { $set: { credit_score: 39, credit_tier: 'Bronze' } },
      );
      expect(creditScoreAuditModel.create).toHaveBeenCalledTimes(1);
      expect(creditScoreAuditModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          change_type: 'manual_override',
          new_score: 700,
        }),
      );
    });

    it('given an account that never stored a score > then the guarded write still lands', async () => {
      const validId = new Types.ObjectId().toHexString();
      memberWithStoredScore(validId, 0, 'none');
      const stored = sharedAccount(validId, {});

      const result = await service.getOrRefreshCustomerRating(validId);

      expect(String(userModel.updateOne.mock.calls[0][0]._id)).toBe(validId);
      expect(userModel.updateOne).toHaveBeenCalledWith(
        { _id: expect.anything(), credit_score: null, credit_tier: null },
        { $set: { credit_score: 39, credit_tier: 'Bronze' } },
      );
      expect(stored.credit_score).toBe(39);
      expect(stored.credit_tier).toBe('Bronze');
      expect(result.score).toBe(39);
      expect(creditScoreAuditModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ change_type: 'calculated', new_score: 39 }),
      );
    });

    it('given the newest audit row is an automatic recompute > then the read recomputes as before', async () => {
      const validId = new Types.ObjectId().toHexString();
      memberWithStoredScore(validId, 700, 'Gold');
      latestAuditExec.mockResolvedValue({
        change_type: 'calculated',
        new_score: 700,
        new_tier: 'Gold',
      });

      const result = await service.getOrRefreshCustomerRating(validId);

      expect(result.score).not.toBe(700);
      expect(userModel.updateOne).toHaveBeenCalledTimes(1);
    });
  });
});

describe('CreditScoreAudit schema (#4070)', () => {
  const row = {
    user_id: new Types.ObjectId(),
    previous_score: 690,
    new_score: 700,
    previous_tier: 'Silver',
    new_tier: 'Silver',
    change_type: 'manual_override',
    reason: 'goodwill',
    admin_id: 'admin-7',
  };

  it("keeps the acting admin's name and role on a row", () => {
    const AuditModel = model(
      `CreditScoreAudit4070_${Date.now()}_kept`,
      CreditScoreAuditSchema,
    );
    const doc = new AuditModel({
      ...row,
      admin_label: 'nok.s',
      admin_role: 'approver',
    });
    expect(doc.get('admin_label')).toBe('nok.s');
    expect(doc.get('admin_role')).toBe('approver');
  });

  it('defaults both to null and requires neither, so rows written earlier stay valid', async () => {
    const AuditModel = model(
      `CreditScoreAudit4070_${Date.now()}_default`,
      CreditScoreAuditSchema,
    );
    const doc = new AuditModel(row);
    expect(doc.get('admin_label')).toBeNull();
    expect(doc.get('admin_role')).toBeNull();
    await expect(doc.validate()).resolves.toBeUndefined();
  });
});
