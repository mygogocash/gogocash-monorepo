import { ServiceUnavailableException } from '@nestjs/common';
import { Types } from 'mongoose';

import { AccountRegistrationService } from './account-registration.service';

describe('AccountRegistrationService', () => {
  const originalEnv = process.env;
  const refereeId = new Types.ObjectId();
  const referrerId = new Types.ObjectId();

  afterEach(() => {
    process.env = originalEnv;
  });

  function makeService(
    options: {
      existing?: Record<string, unknown> | null;
      referrer?: Record<string, unknown> | null;
      topologyError?: Error;
      pointWriteError?: Error;
      acceptanceWriteError?: Error;
      decisionWriteError?: Error;
      transactionError?: Error & { code?: number; codeName?: string };
    } = {},
  ) {
    const session = {
      withTransaction: options.transactionError
        ? jest.fn().mockRejectedValue(options.transactionError)
        : jest.fn(async (operation: () => Promise<void>) => operation()),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    const connection = { startSession: jest.fn().mockResolvedValue(session) };
    const userModel = {
      findOne: jest.fn().mockImplementation(async (filter) => {
        if (filter.id_firebase) return options.existing ?? null;
        return options.referrer === undefined
          ? { _id: referrerId, disabled: false }
          : options.referrer;
      }),
      create: jest.fn().mockResolvedValue([
        {
          _id: refereeId,
          id_firebase: 'firebase-new',
          referred_by: referrerId.toHexString(),
        },
      ]),
      findOneAndUpdate: jest.fn().mockResolvedValue({
        _id: refereeId,
        id_firebase: 'firebase-new',
      }),
    };
    const pointModel = {
      countDocuments: jest.fn().mockResolvedValue(0),
      updateOne: options.pointWriteError
        ? jest.fn().mockRejectedValue(options.pointWriteError)
        : jest.fn().mockResolvedValue({ upsertedCount: 1 }),
      findOne: jest.fn().mockResolvedValue({
        user_id: referrerId,
        referral_id: refereeId,
        conversion_id: 0,
        point: 50,
        type: 'add',
        action: 'referral',
        idempotency_key: `referral:base:v1:referrer:${referrerId.toHexString()}:referee:${refereeId.toHexString()}`,
      }),
    };
    const accountTransitionModel = {
      create: jest.fn().mockResolvedValue([]),
    };
    const outboxModel = { create: jest.fn().mockResolvedValue([]) };
    const topology = {
      enabled: process.env.QUEST_TASK_V2_ENABLED === 'true',
      durableJournalRequired: jest
        .fn()
        .mockResolvedValue(process.env.QUEST_TASK_V2_ENABLED === 'true'),
      assertReady: options.topologyError
        ? jest.fn().mockRejectedValue(options.topologyError)
        : jest.fn().mockResolvedValue({ supported: true }),
    };
    const revisionFence = {
      freezeMatchingInSession: jest.fn().mockResolvedValue(1),
    };
    const termsAcceptanceModel = {
      updateOne: options.acceptanceWriteError
        ? jest.fn().mockRejectedValue(options.acceptanceWriteError)
        : jest.fn().mockResolvedValue({}),
      deleteOne: jest.fn().mockResolvedValue({ deletedCount: 1 }),
    };
    const termsDecisionModel = {
      create: options.decisionWriteError
        ? jest.fn().mockRejectedValue(options.decisionWriteError)
        : jest.fn().mockResolvedValue([]),
    };
    const service = new AccountRegistrationService(
      connection as never,
      userModel as never,
      pointModel as never,
      accountTransitionModel as never,
      outboxModel as never,
      termsAcceptanceModel as never,
      termsDecisionModel as never,
      topology as never,
      revisionFence as never,
    );
    return {
      service,
      session,
      connection,
      userModel,
      pointModel,
      accountTransitionModel,
      outboxModel,
      termsAcceptanceModel,
      termsDecisionModel,
      topology,
      revisionFence,
    };
  }

  // Default input mirrors a Firebase phone-verified signup (the historical
  // referral-eligible profile). Individual tests override `verified_phone_e164`
  // to `undefined` when they need to prove the #1060 Phase 5 sybil gate.
  const input = () => ({
    source: 'firebase:google.com',
    user: {
      _id: refereeId,
      id_firebase: 'firebase-new',
      email: 'new@example.com',
      provider: 'google.com',
      verified_phone_e164: '+66811111111',
      terms_version_accepted: '2.2',
      terms_content_sha256_accepted: 'a'.repeat(64),
      terms_accepted_at: new Date('2026-08-02T00:00:00.000Z'),
    },
    referral_id: referrerId.toHexString(),
    occurred_at: new Date('2026-07-17T08:00:00.000Z'),
  });

  it('fails topology readiness before user/referral mutation when task-v2 is enabled', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const unavailable = new ServiceUnavailableException('standalone');
    const mocks = makeService({ topologyError: unavailable });

    await expect(mocks.service.registerVerified(input())).rejects.toBe(
      unavailable,
    );
    expect(mocks.connection.startSession).not.toHaveBeenCalled();
    expect(mocks.userModel.create).not.toHaveBeenCalled();
    expect(mocks.pointModel.updateOne).not.toHaveBeenCalled();
    expect(mocks.outboxModel.create).not.toHaveBeenCalled();
  });

  it('atomically creates user, immutable attribution, unchanged base referral, transition, and outbox', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const mocks = makeService();

    await expect(
      mocks.service.registerVerified(input()),
    ).resolves.toMatchObject({
      created: true,
      source_event_id: `account:${refereeId.toHexString()}:created:v1`,
    });

    expect(mocks.session.withTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.userModel.create).toHaveBeenCalledWith(
      [expect.objectContaining({ referred_by: referrerId.toHexString() })],
      expect.objectContaining({ session: mocks.session }),
    );
    expect(mocks.pointModel.updateOne).toHaveBeenCalledWith(
      {
        idempotency_key: `referral:base:v1:referrer:${referrerId.toHexString()}:referee:${refereeId.toHexString()}`,
      },
      {
        $setOnInsert: expect.objectContaining({
          point: 50,
          type: 'add',
          action: 'referral',
        }),
      },
      expect.objectContaining({ upsert: true, session: mocks.session }),
    );
    expect(mocks.accountTransitionModel.create).toHaveBeenCalledTimes(1);
    expect(mocks.revisionFence.freezeMatchingInSession).toHaveBeenCalledWith(
      input().occurred_at,
      mocks.session,
    );
    expect(mocks.outboxModel.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          source_type: 'account_registration',
          source_event_id: `account:${refereeId.toHexString()}:created:v1`,
          status: 'pending',
        }),
      ],
      { session: mocks.session },
    );
    expect(mocks.termsDecisionModel.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          user_id: refereeId,
          version: '2.2',
          content_sha256: 'a'.repeat(64),
          decision: 'accepted',
          source: 'registration',
        }),
      ],
      { session: mocks.session },
    );
  });

  it('journals a new account while evaluation is disabled after task-v2 preparation', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const mocks = makeService();
    mocks.topology.enabled = false;
    mocks.topology.durableJournalRequired.mockResolvedValue(true);

    await expect(
      mocks.service.registerVerified(input()),
    ).resolves.toMatchObject({
      created: true,
      source_event_id: `account:${refereeId.toHexString()}:created:v1`,
    });

    expect(mocks.topology.assertReady).toHaveBeenCalledTimes(1);
    expect(mocks.session.withTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.accountTransitionModel.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          transition_id: `account:${refereeId.toHexString()}:created:v1`,
          version: 1,
        }),
      ],
      { session: mocks.session },
    );
    expect(mocks.outboxModel.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          source_event_id: `account:${refereeId.toHexString()}:created:v1`,
          event_type: 'account_created',
          status: 'pending',
          attempts: 0,
        }),
      ],
      { session: mocks.session },
    );
  });

  it.each([
    ['enabled task-v2 registration', 'true', true],
    ['legacy-compatible registration', 'false', false],
  ])(
    'canonicalizes a full-name country for %s',
    async (_label, enabled, expectsTransaction) => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: enabled };
      const mocks = makeService();

      await expect(
        mocks.service.registerVerified({
          ...input(),
          user: { ...input().user, country: 'Thailand' },
        }),
      ).resolves.toMatchObject({ created: true });

      if (expectsTransaction) {
        expect(mocks.userModel.create).toHaveBeenCalledWith(
          [expect.objectContaining({ country: 'TH' })],
          expect.anything(),
        );
      } else {
        expect(mocks.userModel.findOneAndUpdate).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ country: 'TH' }),
          expect.anything(),
        );
      }
    },
  );

  it.each([
    ['enabled task-v2 registration', 'true', true],
    ['legacy-compatible registration', 'false', false],
  ])(
    'canonicalizes the launch market for %s',
    async (_label, enabled, expectsTransaction) => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: enabled };
      const mocks = makeService();

      await expect(
        mocks.service.registerVerified({
          ...input(),
          user: { ...input().user, market: ' vietnam ' },
        }),
      ).resolves.toMatchObject({ created: true });

      if (expectsTransaction) {
        expect(mocks.userModel.create).toHaveBeenCalledWith(
          [expect.objectContaining({ market: 'VN' })],
          expect.anything(),
        );
      } else {
        expect(mocks.userModel.findOneAndUpdate).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ market: 'VN' }),
          expect.anything(),
        );
      }
    },
  );

  it.each([
    ['enabled task-v2 registration', 'true', true],
    ['legacy-compatible registration', 'false', false],
  ])(
    'derives the market from the dial-code country, not the browsed region, for %s',
    async (_label, enabled, expectsTransaction) => {
      // #1908: `market` arrives from the customer app's display-region picker —
      // a browse filter the member flips freely and that geo-detection also
      // sets. A Vietnamese member browsing the Thai catalog at signup used to
      // be minted into TH and settle in THB forever. `country` is the phone
      // dial-code country captured on the same screen, so it wins — but only
      // when a phone actually came with it (the picker defaults to Thailand,
      // and the email/social paths post that untouched default).
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: enabled };
      const mocks = makeService();

      await expect(
        mocks.service.registerVerified({
          ...input(),
          user: {
            ...input().user,
            country: 'VN',
            market: 'TH',
            mobile: '+84901234567',
          },
        }),
      ).resolves.toMatchObject({ created: true });

      if (expectsTransaction) {
        expect(mocks.userModel.create).toHaveBeenCalledWith(
          [expect.objectContaining({ country: 'VN', market: 'VN' })],
          expect.anything(),
        );
      } else {
        expect(mocks.userModel.findOneAndUpdate).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ country: 'VN', market: 'VN' }),
          expect.anything(),
        );
      }
    },
  );

  it('keeps a Thai signup on TH even while browsing another market', async () => {
    // The inverse of the case above, and the one that must not regress: a Thai
    // phone browsing the VN catalog stays a THB account.
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const mocks = makeService();

    await expect(
      mocks.service.registerVerified({
        ...input(),
        user: {
          ...input().user,
          country: 'TH',
          market: 'VN',
          mobile: '+66811111111',
        },
      }),
    ).resolves.toMatchObject({ created: true });

    expect(mocks.userModel.create).toHaveBeenCalledWith(
      [expect.objectContaining({ country: 'TH', market: 'TH' })],
      expect.anything(),
    );
  });

  it('ignores a country with no phone attached, because the picker defaults to Thailand', async () => {
    // The email/social register paths post the country picker's UNTOUCHED
    // first entry (TH) with no phone. Treating that as a dial-code signal would
    // mint every such member into TH regardless of who they are — the same
    // class of defect as #1908, just with a different wrong source. With no
    // phone the browsed region is the only signal available, so it is used.
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const mocks = makeService();

    await expect(
      mocks.service.registerVerified({
        ...input(),
        user: { ...input().user, country: 'TH', market: 'VN' },
      }),
    ).resolves.toMatchObject({ created: true });

    expect(mocks.userModel.create).toHaveBeenCalledWith(
      [expect.objectContaining({ country: 'TH', market: 'VN' })],
      expect.anything(),
    );
  });

  it('ignores the browsed region when the dial code is an unlaunched country', async () => {
    // A Singapore dial code is a real phone signal, so it decides the market
    // even though SG has not launched — `toMarket` lands it on TH. Falling back
    // to the browsed region here would reopen #1908 for every unlaunched dial
    // code.
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const mocks = makeService();

    await expect(
      mocks.service.registerVerified({
        ...input(),
        user: {
          ...input().user,
          country: 'SG',
          market: 'VN',
          mobile: '+6591234567',
        },
      }),
    ).resolves.toMatchObject({ created: true });

    expect(mocks.userModel.create).toHaveBeenCalledWith(
      [expect.objectContaining({ country: 'SG', market: 'TH' })],
      expect.anything(),
    );
  });

  it.each([
    ['no country field at all', undefined],
    ['an empty country', ''],
  ])(
    'falls back to the client region when the provider supplies %s',
    async (_label, country) => {
      // Telegram/MiniPay/email-OTP carry no dial code. The region picker is the
      // only signal left, so it is the documented fallback — never the primary.
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
      const mocks = makeService();

      await expect(
        mocks.service.registerVerified({
          ...input(),
          user: {
            ...input().user,
            ...(country === undefined ? {} : { country }),
            market: 'VN',
          },
        }),
      ).resolves.toMatchObject({ created: true });

      expect(mocks.userModel.create).toHaveBeenCalledWith(
        [expect.objectContaining({ market: 'VN' })],
        expect.anything(),
      );
    },
  );

  it.each([
    ['absent market', undefined],
    ['unlaunched region', 'SG'],
    ['pseudo-region', 'SEA'],
  ])(
    'defaults %s to the TH market so registration never fails on region',
    async (_label, market) => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
      const mocks = makeService();

      await expect(
        mocks.service.registerVerified({
          ...input(),
          user: { ...input().user, ...(market ? { market } : {}) },
        }),
      ).resolves.toMatchObject({ created: true });

      expect(mocks.userModel.create).toHaveBeenCalledWith(
        [expect.objectContaining({ market: 'TH' })],
        expect.anything(),
      );
    },
  );

  it('omits an empty country so the schema default applies uniformly', async () => {
    // MiniPay/email providers send country: '' — before markets, that empty
    // string was persisted verbatim while LINE hardcoded 'TH'. The funnel now
    // strips it so every provider path lands on the schema default.
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const mocks = makeService();

    await expect(
      mocks.service.registerVerified({
        ...input(),
        user: { ...input().user, country: '' },
      }),
    ).resolves.toMatchObject({ created: true });

    expect(mocks.userModel.create).toHaveBeenCalledWith(
      [expect.not.objectContaining({ country: expect.anything() })],
      expect.anything(),
    );
  });

  it('returns an existing account as login and emits nothing', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const existing = {
      _id: refereeId,
      id_firebase: 'firebase-new',
      terms_version_accepted: '2.2',
      terms_content_sha256_accepted: 'a'.repeat(64),
      terms_accepted_at: new Date('2026-08-02T00:00:00.000Z'),
      toObject() {
        return this;
      },
    };
    const mocks = makeService({ existing });

    await expect(mocks.service.registerVerified(input())).resolves.toEqual({
      user: existing,
      created: false,
    });
    expect(mocks.userModel.create).not.toHaveBeenCalled();
    expect(mocks.pointModel.updateOne).not.toHaveBeenCalled();
    expect(mocks.accountTransitionModel.create).not.toHaveBeenCalled();
    expect(mocks.outboxModel.create).not.toHaveBeenCalled();
    expect(mocks.termsAcceptanceModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: refereeId }),
      expect.anything(),
      expect.objectContaining({ upsert: true, session: mocks.session }),
    );
    expect(mocks.termsDecisionModel.create).not.toHaveBeenCalled();
  });

  it('rejects missing Terms evidence before any user mutation', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const mocks = makeService();
    const invalid = input();
    delete (invalid.user as any).terms_content_sha256_accepted;

    await expect(mocks.service.registerVerified(invalid)).rejects.toThrow(
      /Terms acceptance evidence/i,
    );
    expect(mocks.connection.startSession).not.toHaveBeenCalled();
    expect(mocks.userModel.create).not.toHaveBeenCalled();
    expect(mocks.termsAcceptanceModel.updateOne).not.toHaveBeenCalled();
  });

  it('keeps legacy-compatible user and acceptance writes in one rollback boundary', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const mocks = makeService({
      acceptanceWriteError: new Error('acceptance unavailable'),
    });
    mocks.userModel.findOneAndUpdate = jest.fn().mockResolvedValue({
      _id: refereeId,
      ...input().user,
    });

    await expect(mocks.service.registerVerified(input())).rejects.toThrow(
      'acceptance unavailable',
    );
    expect(mocks.session.withTransaction).toHaveBeenCalledTimes(1);
    expect(mocks.userModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ session: mocks.session }),
    );
    expect(mocks.termsAcceptanceModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ session: mocks.session }),
    );
    expect(mocks.session.endSession).toHaveBeenCalledTimes(1);
  });

  it('keeps registration and both Terms audit writes in one rollback boundary', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const mocks = makeService({
      decisionWriteError: new Error('decision ledger unavailable'),
    });

    await expect(mocks.service.registerVerified(input())).rejects.toThrow(
      'decision ledger unavailable',
    );
    expect(mocks.userModel.findOneAndUpdate).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ session: mocks.session }),
    );
    expect(mocks.termsAcceptanceModel.updateOne).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ session: mocks.session }),
    );
    expect(mocks.termsDecisionModel.create).toHaveBeenCalledWith(
      expect.anything(),
      { session: mocks.session },
    );
    expect(mocks.session.withTransaction).toHaveBeenCalledTimes(1);
  });

  it('preserves standalone-compatible registration outside production', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const unsupported = Object.assign(
      new Error(
        'Transaction numbers are only allowed on a replica set member or mongos',
      ),
      { code: 20, codeName: 'IllegalOperation' },
    );
    const mocks = makeService({ transactionError: unsupported });

    await expect(
      mocks.service.registerVerified({ ...input(), referral_id: undefined }),
    ).resolves.toMatchObject({ created: true });
    expect(mocks.userModel.create).toHaveBeenCalledTimes(1);
    expect(mocks.termsAcceptanceModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ version: '2.2' }),
      expect.anything(),
      { upsert: true },
    );
    expect(mocks.termsDecisionModel.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          user_id: refereeId,
          decision: 'accepted',
          source: 'registration',
        }),
      ],
      undefined,
    );
  });

  it('fails closed on unsupported production topology instead of creating an unaudited user', async () => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'production',
      QUEST_TASK_V2_ENABLED: 'false',
    };
    const unsupported = Object.assign(
      new Error(
        'Transaction numbers are only allowed on a replica set member or mongos',
      ),
      { code: 20, codeName: 'IllegalOperation' },
    );
    const mocks = makeService({ transactionError: unsupported });

    await expect(
      mocks.service.registerVerified({ ...input(), referral_id: undefined }),
    ).rejects.toMatchObject({ status: 503 });
    expect(mocks.userModel.create).not.toHaveBeenCalled();
    expect(mocks.termsAcceptanceModel.updateOne).not.toHaveBeenCalled();
    expect(mocks.termsDecisionModel.create).not.toHaveBeenCalled();
  });

  it('does not enter compensating fallback for arbitrary transaction errors', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const mocks = makeService({
      transactionError: new Error('write conflict'),
    });

    await expect(
      mocks.service.registerVerified({ ...input(), referral_id: undefined }),
    ).rejects.toThrow('write conflict');
    expect(mocks.termsAcceptanceModel.updateOne).not.toHaveBeenCalled();
    expect(mocks.userModel.create).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid', 'not-an-object-id'],
    ['self', refereeId.toHexString()],
  ])(
    'ignores %s referral without blocking account creation',
    async (_label, referralId) => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
      const mocks = makeService();

      await expect(
        mocks.service.registerVerified({ ...input(), referral_id: referralId }),
      ).resolves.toMatchObject({ created: true });
      expect(mocks.userModel.create).toHaveBeenCalledWith(
        [expect.not.objectContaining({ referred_by: expect.anything() })],
        expect.anything(),
      );
      expect(mocks.pointModel.updateOne).not.toHaveBeenCalled();
      expect(mocks.outboxModel.create).toHaveBeenCalledTimes(1);
    },
  );

  it('ignores a missing referrer and still emits canonical account-created', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const mocks = makeService({ referrer: null });

    await expect(
      mocks.service.registerVerified(input()),
    ).resolves.toMatchObject({
      created: true,
      source_event_id: `account:${refereeId.toHexString()}:created:v1`,
    });
    expect(mocks.pointModel.updateOne).not.toHaveBeenCalled();
  });

  it('retries atomically without the base row when its write fails, preserving signup for reconciliation', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const mocks = makeService({
      pointWriteError: new Error('point unavailable'),
    });

    await expect(
      mocks.service.registerVerified(input()),
    ).resolves.toMatchObject({
      created: true,
      referral_reconciliation_required: true,
    });
    expect(mocks.connection.startSession).toHaveBeenCalledTimes(2);
    expect(mocks.outboxModel.create).toHaveBeenLastCalledWith(
      [
        expect.objectContaining({
          payload: expect.objectContaining({
            base_referral_reconciliation_required: true,
          }),
        }),
      ],
      expect.anything(),
    );
  });

  // #1060 Phase 5 sybil gate. Registration is where the 50-point base referral
  // row is minted. The gate: a referee without a Firebase-verified phone must
  // NOT trigger the bonus, or a MiniPay wallet farm can drain the referral
  // budget once minipay_siwe is enabled (it is, on main). The write is deferred
  // — the reconciliation outbox marker stays live so the row can still land the
  // moment the referee later verifies their phone.
  it('defers the base referral row when the referee has no verified_phone_e164 (task-v2 path)', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const mocks = makeService();

    await expect(
      mocks.service.registerVerified({
        ...input(),
        user: { ...input().user, verified_phone_e164: undefined },
      }),
    ).resolves.toMatchObject({
      created: true,
      referral_reconciliation_required: true,
    });

    expect(mocks.pointModel.updateOne).not.toHaveBeenCalled();
    expect(mocks.outboxModel.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          payload: expect.objectContaining({
            base_referral_reconciliation_required: true,
          }),
        }),
      ],
      expect.anything(),
    );
  });

  it('still writes the base referral row when the referee HAS verified_phone_e164 (task-v2 path)', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const mocks = makeService();

    await expect(
      mocks.service.registerVerified({
        ...input(),
        user: { ...input().user, verified_phone_e164: '+66811111111' },
      }),
    ).resolves.toMatchObject({ created: true });

    expect(mocks.pointModel.updateOne).toHaveBeenCalledWith(
      {
        idempotency_key: `referral:base:v1:referrer:${referrerId.toHexString()}:referee:${refereeId.toHexString()}`,
      },
      {
        $setOnInsert: expect.objectContaining({
          point: 50,
          action: 'referral',
        }),
      },
      expect.anything(),
    );
  });

  it('skips the base referral row when the referee has no verified_phone_e164 (legacy path)', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const mocks = makeService();
    mocks.userModel.findOneAndUpdate = jest.fn().mockResolvedValue({
      _id: refereeId,
      id_firebase: 'firebase-new',
      // No verified phone — MiniPay-only signup profile.
    });

    await expect(
      mocks.service.registerVerified({
        ...input(),
        user: { ...input().user, verified_phone_e164: undefined },
      }),
    ).resolves.toMatchObject({ created: true });

    expect(mocks.pointModel.updateOne).not.toHaveBeenCalled();
  });

  it('writes the base referral row when the referee HAS verified_phone_e164 (legacy path)', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const mocks = makeService();
    mocks.userModel.findOneAndUpdate = jest.fn().mockResolvedValue({
      _id: refereeId,
      id_firebase: 'firebase-new',
      verified_phone_e164: '+66811111111',
    });

    await expect(
      mocks.service.registerVerified({
        ...input(),
        user: { ...input().user, verified_phone_e164: '+66811111111' },
      }),
    ).resolves.toMatchObject({ created: true });

    expect(mocks.pointModel.updateOne).toHaveBeenCalledWith(
      {
        idempotency_key: `referral:base:v1:referrer:${referrerId.toHexString()}:referee:${refereeId.toHexString()}`,
      },
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          point: 50,
          action: 'referral',
        }),
      }),
      expect.anything(),
    );
  });
});
