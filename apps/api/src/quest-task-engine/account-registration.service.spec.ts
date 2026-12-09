import { Logger, ServiceUnavailableException } from '@nestjs/common';
import mongoose, { Types } from 'mongoose';
import { MIXED_OBJECT_ID_PATHS } from 'src/audit/mixed-object-id-paths';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { UserSchema } from 'src/user/schemas/user.schema';

import { resolveMarketAvailability } from '@gogocash/contracts';

import { AccountRegistrationService } from './account-registration.service';
import type {
  AccountRegistrationPort,
  RegistrationUserRow,
} from './account-registration.port';

/**
 * #4336 review round 1 money L4: a read WITHOUT `lean` returns a full
 * Mongoose document, as production does; it drops a merge pointer it cannot
 * cast. Reads by id answer through it unless they ask for `lean`.
 */
const HydratingUserModel = mongoose.model(
  'AccountRegistrationSpecUser',
  UserSchema,
);

/**
 * The User paths that hold ids, read from the schema: its ObjectId paths
 * and ObjectId lists, and the Mixed id paths that
 * audit/mixed-object-id-paths.ts lists for it (`mycashback_linked_ids`). The
 * caller-id tests answer each one as hex, so a path added to either source
 * must be restored by the service too.
 */
function userIdPaths(): { ids: string[]; lists: string[] } {
  const ids: string[] = [];
  const lists: string[] = [];
  UserSchema.eachPath((path, type) => {
    if (path === '_id') return;
    const item = (type as { embeddedSchemaType?: { instance?: string } })
      .embeddedSchemaType;
    if (type.instance === 'ObjectId') ids.push(path);
    else if (type.instance === 'Array' && item?.instance === 'ObjectId') {
      lists.push(path);
    }
  });
  for (const row of MIXED_OBJECT_ID_PATHS) {
    if (row.schema !== 'UserSchema') continue;
    if (row.array) lists.push(row.path);
    else ids.push(row.path);
  }
  return { ids: ids.sort(), lists: lists.sort() };
}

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
      /** Owner of a looked-up short referral code; default none. */
      codeOwner?: Record<string, unknown> | null;
      /**
       * #4336 slice C: accounts an `_id` lookup finds by id (a merge chain).
       * When set, an `_id` lookup answers from this list, and an id not in it
       * is no account.
       */
      accounts?: Record<string, unknown>[];
      topologyError?: Error;
      pointWriteError?: Error;
      acceptanceWriteError?: Error;
      decisionWriteError?: Error;
      transactionError?: Error & { code?: number; codeName?: string };
      /**
       * Markets recorded as open, beyond the home market (#1953). Launch state
       * moved out of `LAUNCHED_MARKETS` into `market_availability`, so it is a
       * service double now rather than an environment variable. Default: only
       * the home market, matching an unseeded collection.
       */
      launchedMarkets?: readonly string[];
      /** Make the availability read fail, to prove placement is not guessed. */
      availabilityError?: Error;
      /**
       * The admin Referral bonus switch as the provider reports it (#3101).
       * Absent: no provider is wired at all. An Error: the read fails.
       */
      bonusSwitch?: boolean | Error;
      /** The friend-joined notify hook; absent means none is wired. */
      joinNotify?: jest.Mock;
    } = {},
  ) {
    const session = {
      withTransaction: options.transactionError
        ? jest.fn().mockRejectedValue(options.transactionError)
        : jest.fn(async (operation: () => Promise<void>) => operation()),
      endSession: jest.fn().mockResolvedValue(undefined),
      transaction: { isActive: true },
    };
    const connection = { startSession: jest.fn().mockResolvedValue(session) };
    const accountById = (id: unknown) => {
      if (options.accounts) {
        return (
          options.accounts.find(
            (account) => String(account._id) === String(id),
          ) ?? null
        );
      }
      return options.referrer === undefined
        ? { _id: referrerId, disabled: false }
        : options.referrer;
    };
    const asRead = (
      row: Record<string, unknown> | null,
      queryOptions: unknown,
    ) =>
      row &&
      options.accounts &&
      (queryOptions as { lean?: unknown } | undefined)?.lean !== true
        ? HydratingUserModel.hydrate(row)
        : row;
    const userModel = {
      findOne: jest
        .fn()
        .mockImplementation(async (filter, _projection, queryOptions) => {
          if (filter.id_firebase) return options.existing ?? null;
          if (filter.referral_code) return options.codeOwner ?? null;
          return asRead(accountById(filter._id), queryOptions);
        }),
      // #4336 review round 1: the raw merge-link reads.
      findById: jest
        .fn()
        .mockImplementation(async (id, _projection, queryOptions) =>
          asRead(accountById(id), queryOptions),
        ),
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
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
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
    const marketAvailability = {
      getAvailability: options.availabilityError
        ? jest.fn().mockRejectedValue(options.availabilityError)
        : jest.fn().mockResolvedValue(
            resolveMarketAvailability(
              (options.launchedMarkets ?? []).map((market) => ({
                market,
                launched: true,
              })),
            ),
          ),
    };
    const bonusSwitch = options.bonusSwitch;
    const bonusSwitchProvider =
      bonusSwitch === undefined
        ? undefined
        : jest.fn(async () => {
            if (bonusSwitch instanceof Error) throw bonusSwitch;
            return bonusSwitch;
          });
    const sessionOf = (tx: TransactionToken | null) =>
      tx ? mongoSessionOf(tx) : undefined;
    const objectId = (id: string) => new Types.ObjectId(id);
    const port = {
      findUserByFirebase: (id: string, tx: TransactionToken | null) => {
        const open = sessionOf(tx);
        return open
          ? userModel.findOne({ id_firebase: id }, null, { session: open })
          : userModel.findOne({ id_firebase: id });
      },
      findUserById: (id: string, tx: TransactionToken | null) => {
        const open = sessionOf(tx);
        const filter = { _id: objectId(id) };
        return open
          ? userModel.findOne(filter, null, { session: open })
          : userModel.findOne(filter);
      },
      createUser: async (
        document: { _id: string },
        tx: TransactionToken | null,
      ) => {
        const open = sessionOf(tx);
        const doc = { ...document, _id: objectId(document._id) };
        const created = open
          ? await userModel.create([doc], { session: open })
          : await userModel.create([doc]);
        return created[0] ?? null;
      },
      upsertUserByFirebase: (
        idFirebase: string,
        document: { _id: string },
        tx: TransactionToken,
      ) =>
        userModel.findOneAndUpdate(
          { id_firebase: idFirebase },
          { ...document, _id: objectId(document._id) },
          {
            upsert: true,
            returnDocument: 'after',
            session: mongoSessionOf(tx),
          },
        ),
      upsertTermsAcceptance: async (
        row: {
          userId: string;
          version: string;
          contentSha256: string;
          acceptedAt: Date;
        },
        tx: TransactionToken | null,
      ) => {
        const open = sessionOf(tx);
        await termsAcceptanceModel.updateOne(
          {
            user_id: objectId(row.userId),
            version: row.version,
            content_sha256: row.contentSha256,
          },
          {
            $setOnInsert: {
              accepted_at: row.acceptedAt,
              source: 'registration',
            },
          },
          open ? { upsert: true, session: open } : { upsert: true },
        );
      },
      deleteRegistrationTerms: async (
        key: { userId: string; version: string; contentSha256: string },
        tx: TransactionToken | null,
      ) => {
        const open = sessionOf(tx);
        const filter = {
          user_id: objectId(key.userId),
          version: key.version,
          content_sha256: key.contentSha256,
          source: 'registration',
        };
        if (open)
          await termsAcceptanceModel.deleteOne(filter, { session: open });
        else await termsAcceptanceModel.deleteOne(filter);
      },
      insertTermsDecision: async (
        row: {
          userId: string;
          version: string;
          contentSha256: string;
          acceptedAt: Date;
        },
        tx: TransactionToken | null,
      ) => {
        const open = sessionOf(tx);
        await termsDecisionModel.create(
          [
            {
              user_id: objectId(row.userId),
              version: row.version,
              content_sha256: row.contentSha256,
              decision: 'accepted',
              decided_at: row.acceptedAt,
              source: 'registration',
            },
          ],
          open ? { session: open } : undefined,
        );
      },
      insertAccountTransition: async (
        row: {
          user_id: string;
          referrer_id?: string;
        },
        tx: TransactionToken,
      ) => {
        await accountTransitionModel.create(
          [
            {
              ...row,
              user_id: objectId(row.user_id),
              ...(row.referrer_id
                ? { referrer_id: objectId(row.referrer_id) }
                : {}),
            },
          ],
          { session: mongoSessionOf(tx) },
        );
      },
      insertAccountOutbox: async (
        row: Record<string, unknown>,
        tx: TransactionToken,
      ) => {
        await outboxModel.create([row], { session: mongoSessionOf(tx) });
      },
    } as AccountRegistrationPort;
    const service = new AccountRegistrationService(
      connection as never,
      userModel as never,
      port,
      topology as never,
      revisionFence as never,
      marketAvailability as never,
      options.joinNotify,
      undefined,
      undefined,
      bonusSwitchProvider,
    );
    return {
      service,
      port,
      bonusSwitchProvider,
      marketAvailability,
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

  it('reads a registration through the port', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const mocks = makeService();
    const find = jest.spyOn(mocks.port, 'findUserByFirebase');

    await mocks.service.registerVerified(input());

    expect(find).toHaveBeenCalledWith('firebase-new', expect.anything());
  });

  // The port answers plain rows whose ids are hex strings (its contract pins
  // that). Callers still get the account as before the move: `_id` an
  // ObjectId. A hex string matches nothing on a Mixed path such as
  // Point.referral_id or UserIdentity.user_id, and is stored as a string there.
  // Every other path comes back as the port answered it.
  it.each([
    [
      'a new account (task v2)',
      'true',
      undefined,
      (port: AccountRegistrationPort, row: RegistrationUserRow) => {
        port.createUser = jest.fn().mockResolvedValue(row);
        return row;
      },
    ],
    [
      'an existing account (task v2)',
      'true',
      undefined,
      (port: AccountRegistrationPort, row: RegistrationUserRow) => {
        const existing = {
          ...row,
          terms_version_accepted: '2.2',
          terms_content_sha256_accepted: 'a'.repeat(64),
          terms_accepted_at: new Date('2026-08-02T00:00:00.000Z'),
        };
        port.findUserByFirebase = jest.fn().mockResolvedValue(existing);
        return existing;
      },
    ],
    [
      'the legacy upsert',
      'false',
      undefined,
      (port: AccountRegistrationPort, row: RegistrationUserRow) => {
        port.upsertUserByFirebase = jest.fn().mockResolvedValue(row);
        return row;
      },
    ],
    [
      'the compensating create',
      'false',
      Object.assign(
        new Error(
          'Transaction numbers are only allowed on a replica set member or mongos',
        ),
        { code: 20, codeName: 'IllegalOperation' },
      ),
      (port: AccountRegistrationPort, row: RegistrationUserRow) => {
        port.createUser = jest.fn().mockResolvedValue(row);
        return row;
      },
    ],
  ])(
    'hands callers the _id and every other User id path of %s as ObjectIds when the port answers hex strings, and every other path as answered',
    async (_label, taskV2, transactionError, answer) => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: taskV2 };
      const mocks = makeService({ transactionError });
      const linked = referrerId.toHexString();
      const { ids, lists } = userIdPaths();
      // The schema's id paths today (user.schema.ts:433-546), so the reading
      // above cannot come back empty.
      expect(ids).toEqual(
        expect.arrayContaining([
          'merged_into_user_id',
          'deletion_follows_user_id',
        ]),
      );
      expect(lists).toEqual(
        expect.arrayContaining(['merged_account_ids', 'mycashback_linked_ids']),
      );
      const answered = answer(mocks.port, {
        _id: refereeId.toHexString(),
        id_firebase: 'firebase-new',
        // A String path that registration fills with the referrer's hex id.
        referred_by: linked,
        ...Object.fromEntries(ids.map((path) => [path, linked])),
        ...Object.fromEntries(lists.map((path) => [path, [linked]])),
      });

      const result = await mocks.service.registerVerified({
        ...input(),
        referral_id: undefined,
      });

      const user = result.user as Record<string, unknown>;
      expect(Object.keys(user).sort()).toEqual(Object.keys(answered).sort());
      const id = user._id;
      expect(id).toBeInstanceOf(Types.ObjectId);
      expect((id as Types.ObjectId).equals(refereeId)).toBe(true);
      for (const path of ids) {
        expect(user[path]).toBeInstanceOf(Types.ObjectId);
        expect((user[path] as Types.ObjectId).equals(referrerId)).toBe(true);
      }
      for (const path of lists) {
        const list = user[path] as unknown[];
        expect(list).toHaveLength(1);
        expect(list[0]).toBeInstanceOf(Types.ObjectId);
        expect((list[0] as Types.ObjectId).equals(referrerId)).toBe(true);
      }
      // A hex id on a String path stays the string the port answered.
      expect(user.referred_by).toBe(linked);
      const idPaths = new Set(['_id', ...ids, ...lists]);
      const others = Object.entries(answered).filter(
        ([path]) => !idPaths.has(path),
      );
      expect(others.map(([path]) => path)).toEqual(
        expect.arrayContaining(['id_firebase', 'referred_by']),
      );
      for (const [path, value] of others) {
        expect(user[path]).toStrictEqual(value);
      }
    },
  );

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

  it('atomically creates user, immutable attribution, transition, and outbox — and pays nothing', async () => {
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
    // Signing up pays nothing now. Referral points come from a live quest's
    // friend_referral task; `referred_by` above is the whole record.
    expect(mocks.pointModel.updateOne).not.toHaveBeenCalled();
    expect(mocks.accountTransitionModel.create).toHaveBeenCalledTimes(1);
    expect(mocks.revisionFence.freezeMatchingInSession).toHaveBeenCalledWith(
      input().occurred_at,
      expect.objectContaining({ kind: 'transaction-token' }),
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
      // VN is launched here so this stays a test of canonicalisation; the
      // launch gate itself is exercised separately below.
      process.env = {
        ...originalEnv,
        QUEST_TASK_V2_ENABLED: enabled,
      };
      const mocks = makeService({ launchedMarkets: ['VN'] });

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
      // VN launched: this asserts WHICH signal wins, not whether VN is open.
      // #1908: `market` arrives from the customer app's display-region picker —
      // a browse filter the member flips freely and that geo-detection also
      // sets. A Vietnamese member browsing the Thai catalog at signup used to
      // be minted into TH and settle in THB forever. `country` is the phone
      // dial-code country captured on the same screen, so it wins — but only
      // when a phone actually came with it (the picker defaults to Thailand,
      // and the email/social paths post that untouched default).
      process.env = {
        ...originalEnv,
        QUEST_TASK_V2_ENABLED: enabled,
      };
      const mocks = makeService({ launchedMarkets: ['VN'] });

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
    process.env = {
      ...originalEnv,
      QUEST_TASK_V2_ENABLED: 'true',
    };
    const mocks = makeService({ launchedMarkets: ['VN'] });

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

  it.each([
    ['a dial-code signal', { country: 'VN', mobile: '+84901234567' }],
    ['the browsed region on a no-phone provider', { market: 'VN' }],
  ])(
    'places an account on the default market when VN is not launched, given %s',
    async (_label, claim) => {
      // #1922: both inputs the derivation can read are client-supplied —
      // `country` is a plain field on the payload, and with no dial code the
      // browsed region decides outright. Whichever wins, the market selects
      // the withdraw fee-region rule and the USD ledger lane, so a caller must
      // not be able to place itself in a market operators have not opened.
      // Nothing recorded as launched here: only the home market is open.
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
      const mocks = makeService();

      await expect(
        mocks.service.registerVerified({
          ...input(),
          user: { ...input().user, ...claim },
        }),
      ).resolves.toMatchObject({ created: true });

      expect(mocks.userModel.create).toHaveBeenCalledWith(
        [expect.objectContaining({ market: 'TH' })],
        expect.anything(),
      );
    },
  );

  it('places the account on VN once VN is launched, via the dial code', async () => {
    // The other half of the gate: launching a market is what makes the same
    // registration land there, so the clamp above is a gate and not a ceiling.
    process.env = {
      ...originalEnv,
      QUEST_TASK_V2_ENABLED: 'true',
    };
    const mocks = makeService({ launchedMarkets: ['VN'] });

    await expect(
      mocks.service.registerVerified({
        ...input(),
        user: {
          ...input().user,
          country: 'VN',
          mobile: '+84901234567',
        },
      }),
    ).resolves.toMatchObject({ created: true });

    expect(mocks.userModel.create).toHaveBeenCalledWith(
      [expect.objectContaining({ country: 'VN', market: 'VN' })],
      expect.anything(),
    );
  });

  it('refuses the signup outright when the recorded launch state cannot be read', async () => {
    // #1953. The market decides the ledger currency, fee region and payout
    // rails for the LIFE of the account, and closing a market never moves the
    // accounts already in it — so a placement guessed during a database blip is
    // permanent and needs a support action to undo. Refusing costs the member
    // one retry. This is deliberately NOT the "registration never fails on the
    // market field" rule, which is about malformed client input, not about the
    // server being unable to read its own configuration.
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const unreadable = new Error('market_availability read failed');
    const mocks = makeService({ availabilityError: unreadable });

    await expect(
      mocks.service.registerVerified({
        ...input(),
        user: { ...input().user, country: 'VN', mobile: '+84901234567' },
      }),
    ).rejects.toBe(unreadable);

    // Read before any write, so a refusal leaves nothing half-created.
    expect(mocks.connection.startSession).not.toHaveBeenCalled();
    expect(mocks.userModel.create).not.toHaveBeenCalled();
    expect(mocks.userModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(mocks.outboxModel.create).not.toHaveBeenCalled();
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
      process.env = {
        ...originalEnv,
        QUEST_TASK_V2_ENABLED: 'true',
      };
      const mocks = makeService({ launchedMarkets: ['VN'] });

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

  // #2801: production `users` carries UNIQUE sparse `email_1` and `mobile_1`
  // (docs/mongo-index-baseline.md). Sparse skips only a MISSING field — '' and
  // null are real indexed values, so the first account written with one claims
  // it and every later signup dies with E11000. Asserting the key is ABSENT
  // (not merely falsy) is the whole point.
  it.each([
    ['an empty string', ''],
    ['whitespace', '   '],
    ['null', null],
    ['a non-string', 42],
  ])(
    'omits %s email so it never claims a slot in the unique email index',
    async (_label, email) => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
      const mocks = makeService();

      await expect(
        mocks.service.registerVerified({
          ...input(),
          user: { ...input().user, email },
        }),
      ).resolves.toMatchObject({ created: true });

      // Guard against a vacuous pass: an absent key proves nothing unless the
      // account write was actually reached.
      expect(mocks.userModel.create).toHaveBeenCalledTimes(1);
      expect(mocks.userModel.create.mock.calls[0][0][0]).not.toHaveProperty(
        'email',
      );
    },
  );

  it.each([
    ['an empty string', ''],
    ['whitespace', '   '],
    ['null', null],
  ])(
    'omits %s mobile so it never claims a slot in the unique mobile index',
    async (_label, mobile) => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
      const mocks = makeService();

      await expect(
        mocks.service.registerVerified({
          ...input(),
          user: { ...input().user, mobile },
        }),
      ).resolves.toMatchObject({ created: true });

      expect(mocks.userModel.create).toHaveBeenCalledTimes(1);
      expect(mocks.userModel.create.mock.calls[0][0][0]).not.toHaveProperty(
        'mobile',
      );
    },
  );

  it('omits a blank email on the legacy-compatible upsert path too', async () => {
    // The legacy path writes through findOneAndUpdate rather than create, so
    // the omission must hold there as well.
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
    const mocks = makeService();

    await expect(
      mocks.service.registerVerified({
        ...input(),
        user: { ...input().user, email: '' },
      }),
    ).resolves.toMatchObject({ created: true });

    expect(mocks.userModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(
      mocks.userModel.findOneAndUpdate.mock.calls[0][1],
    ).not.toHaveProperty('email');
  });

  it('persists a real email and mobile exactly as supplied', async () => {
    // Positive control: only blanks are dropped. A real value is neither
    // trimmed nor lower-cased here — changing its case could newly collide
    // with a stored row in the same unique index.
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const mocks = makeService();

    await expect(
      mocks.service.registerVerified({
        ...input(),
        user: {
          ...input().user,
          email: 'New.Member@Example.com',
          mobile: '+66811111111',
        },
      }),
    ).resolves.toMatchObject({ created: true });

    expect(mocks.userModel.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          email: 'New.Member@Example.com',
          mobile: '+66811111111',
        }),
      ],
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

  it('resolves a short referral code to the referrer and attributes normally', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const mocks = makeService({ codeOwner: { _id: referrerId } });

    await expect(
      mocks.service.registerVerified({ ...input(), referral_id: 'K7M2QX' }),
    ).resolves.toMatchObject({ created: true });

    // The code lookup uses the canonical stored form, and reads the owner raw
    // (lean, #4336 review round 1 money L4).
    expect(mocks.userModel.findOne).toHaveBeenCalledWith(
      { referral_code: 'K7M2QX' },
      { _id: 1, merged_into_user_id: 1 },
      expect.objectContaining({ lean: true }),
    );
    expect(mocks.userModel.create).toHaveBeenCalledWith(
      [expect.objectContaining({ referred_by: referrerId.toHexString() })],
      expect.anything(),
    );
    // Attribution is the whole effect — no signup bonus rides along with it.
    expect(mocks.pointModel.updateOne).not.toHaveBeenCalled();
  });

  describe('an invite from a closed (merged) account (#4336 slice C)', () => {
    const keptId = new Types.ObjectId();
    const closedId = new Types.ObjectId();
    const middleId = new Types.ObjectId();

    it('given the short code of a closed account > then the friend is attributed to the kept account', async () => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
      delete process.env.MEMBER_MERGE_ENABLED;
      const mocks = makeService({
        codeOwner: { _id: closedId, merged_into_user_id: keptId },
        accounts: [{ _id: keptId }],
      });

      await mocks.service.registerVerified({
        ...input(),
        referral_id: 'K7M2QX',
      });

      expect(mocks.userModel.create).toHaveBeenCalledWith(
        [expect.objectContaining({ referred_by: keptId.toHexString() })],
        expect.anything(),
      );
    });

    it('given an invite link naming a closed account in a chain (A into B, B into C) > then the friend is attributed to C', async () => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
      const mocks = makeService({
        accounts: [
          { _id: closedId, merged_into_user_id: middleId.toHexString() },
          { _id: middleId, merged_into_user_id: keptId },
          { _id: keptId },
        ],
      });

      await mocks.service.registerVerified({
        ...input(),
        referral_id: closedId.toHexString(),
      });

      expect(mocks.userModel.create).toHaveBeenCalledWith(
        [expect.objectContaining({ referred_by: keptId.toHexString() })],
        expect.anything(),
      );
    });

    it('given an invite link naming a closed account whose pointer is malformed > then no referral, never the closed account (review round 1 money L4)', async () => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
      const mocks = makeService({
        accounts: [{ _id: closedId, merged_into_user_id: 'Somchai' }],
      });

      await expect(
        mocks.service.registerVerified({
          ...input(),
          referral_id: closedId.toHexString(),
        }),
      ).resolves.toMatchObject({ created: true });

      expect(mocks.userModel.create).toHaveBeenCalledWith(
        [expect.not.objectContaining({ referred_by: expect.anything() })],
        expect.anything(),
      );
    });

    it.each([
      ['a malformed pointer', 'Somchai'],
      ['a pointer to no account', new Types.ObjectId()],
    ])(
      'given the inviter holds %s > then no referral, and the sign-up still succeeds',
      async (_label, pointer) => {
        process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
        const viaCode = makeService({
          codeOwner: { _id: closedId, merged_into_user_id: pointer },
          accounts: [],
        });
        await expect(
          viaCode.service.registerVerified({
            ...input(),
            referral_id: 'K7M2QX',
          }),
        ).resolves.toMatchObject({ created: true });
        expect(viaCode.userModel.create).toHaveBeenCalledWith(
          [expect.not.objectContaining({ referred_by: expect.anything() })],
          expect.anything(),
        );

        const viaLink = makeService({
          accounts: [{ _id: closedId, merged_into_user_id: pointer }],
        });
        await expect(
          viaLink.service.registerVerified({
            ...input(),
            referral_id: closedId.toHexString(),
          }),
        ).resolves.toMatchObject({ created: true });
        expect(viaLink.userModel.create).toHaveBeenCalledWith(
          [expect.not.objectContaining({ referred_by: expect.anything() })],
          expect.anything(),
        );
      },
    );
  });

  it('ignores an unknown short code without blocking account creation', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const mocks = makeService();

    await expect(
      mocks.service.registerVerified({ ...input(), referral_id: 'ZZZZZZ' }),
    ).resolves.toMatchObject({ created: true });

    expect(mocks.userModel.create).toHaveBeenCalledWith(
      [expect.not.objectContaining({ referred_by: expect.anything() })],
      expect.anything(),
    );
    expect(mocks.pointModel.updateOne).not.toHaveBeenCalled();
  });

  it('allocates a referral code for the new account after the transaction commits', async () => {
    process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
    const mocks = makeService();

    await expect(
      mocks.service.registerVerified(input()),
    ).resolves.toMatchObject({ created: true });

    const call = mocks.userModel.updateOne.mock.calls.find(([, update]) =>
      Boolean(
        (update as { $set?: { referral_code?: string } })?.$set?.referral_code,
      ),
    );
    expect(call).toBeDefined();
    const [filter, update, updateOptions] = call as [
      Record<string, unknown>,
      { $set: { referral_code: string } },
      { session?: unknown },
    ];
    expect(filter._id).toEqual(refereeId);
    // Guarded: only a user with no code yet may receive one.
    expect(JSON.stringify(filter)).toContain('referral_code');
    expect(update.$set.referral_code).toHaveLength(6);
    // Post-commit on purpose: a freak duplicate-key inside the registration
    // transaction would abort the whole sign-up. Outside it, a collision is
    // just a retry and a missing code is backfillable.
    expect(updateOptions?.session).toBeUndefined();
  });

  it('allocates a referral code on the legacy-compatible path too', async () => {
    // No QUEST_TASK_V2_ENABLED → durable journal off → legacy path.
    process.env = { ...originalEnv };
    delete process.env.QUEST_TASK_V2_ENABLED;
    const mocks = makeService();

    await expect(
      mocks.service.registerVerified(input()),
    ).resolves.toMatchObject({ created: true });

    const call = mocks.userModel.updateOne.mock.calls.find(([, update]) =>
      Boolean(
        (update as { $set?: { referral_code?: string } })?.$set?.referral_code,
      ),
    );
    expect(call).toBeDefined();
  });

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

  /*
   * #3101 — the Referral bonus switch as it stands at sign-up is saved on the
   * new account, in the same write that creates it. Every later payout for
   * this friend is decided from that saved value, never from the live switch.
   */
  describe('saving the Referral bonus switch on the new account (#3101)', () => {
    const createdDoc = (mocks: ReturnType<typeof makeService>) =>
      mocks.userModel.create.mock.calls[0][0][0] as Record<string, unknown>;

    it.each([true, false])(
      'given the switch is %p > stamps that value on an invited friend, inside the transaction',
      async (on) => {
        process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
        const mocks = makeService({ bonusSwitch: on });

        await mocks.service.registerVerified(input());

        expect(mocks.userModel.create).toHaveBeenCalledWith(
          [
            expect.objectContaining({
              referred_by: referrerId.toHexString(),
              referral_bonus_eligible: on,
            }),
          ],
          expect.objectContaining({ session: mocks.session }),
        );
      },
    );

    it('stamps an account nobody invited too, so a friend linked later keeps the sign-up day value', async () => {
      // The nightly repair and an inviter's claim attach an inviter AFTER
      // sign-up; the stamp they are judged by has to exist already.
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
      const mocks = makeService({ bonusSwitch: true });

      await mocks.service.registerVerified({
        ...input(),
        referral_id: undefined,
      });

      expect(createdDoc(mocks).referral_bonus_eligible).toBe(true);
      expect(createdDoc(mocks).referred_by).toBeUndefined();
    });

    /*
     * Only a switch value actually read is saved. Without one the account is
     * left UNKNOWN — its purchases wait for the backfill rather than being
     * written off — because a stamped `false` settles them for good.
     */
    it('given no switch provider is wired > saves no stamp, leaving the account unknown', async () => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
      const mocks = makeService();

      await mocks.service.registerVerified(input());

      expect(createdDoc(mocks)).not.toHaveProperty('referral_bonus_eligible');
      expect(createdDoc(mocks).referred_by).toBe(referrerId.toHexString());
    });

    it('given the switch cannot be read > saves no stamp, still creates the account, and logs the account id for repair', async () => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        const mocks = makeService({ bonusSwitch: new Error('mongo down') });

        await expect(
          mocks.service.registerVerified(input()),
        ).resolves.toMatchObject({ created: true });

        expect(createdDoc(mocks)).not.toHaveProperty('referral_bonus_eligible');
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining(refereeId.toHexString()),
        );
      } finally {
        warn.mockRestore();
      }
    });

    it('stamps on the legacy-compatible upsert path too', async () => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'false' };
      const mocks = makeService({ bonusSwitch: true });

      await mocks.service.registerVerified(input());

      expect(mocks.userModel.findOneAndUpdate.mock.calls[0][1]).toMatchObject({
        referral_bonus_eligible: true,
      });
    });

    it('never reads or rewrites the stamp of an existing account signing in', async () => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
      const mocks = makeService({
        bonusSwitch: true,
        existing: {
          _id: refereeId,
          id_firebase: 'firebase-new',
          referral_bonus_eligible: false,
          terms_version_accepted: '2.2',
          terms_content_sha256_accepted: 'a'.repeat(64),
          terms_accepted_at: new Date('2026-08-02T00:00:00.000Z'),
          toObject() {
            return this;
          },
        },
      });

      await expect(
        mocks.service.registerVerified(input()),
      ).resolves.toMatchObject({ created: false });

      expect(mocks.bonusSwitchProvider).not.toHaveBeenCalled();
      expect(mocks.userModel.create).not.toHaveBeenCalled();
      expect(mocks.userModel.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  /*
   * #3101 — the inviter's "your friend joined" message may only promise a
   * cash share for a friend who earns one, and that is decided by the stamp
   * saved above. The hook is handed exactly the value written on the new
   * account, so the message and every later payout read the same answer.
   */
  describe('telling the inviter which stamp their friend got (#3101)', () => {
    const joinKey = `referral:base:v1:referrer:${referrerId.toHexString()}:referee:${refereeId.toHexString()}`;

    it.each([
      ['on', true, true],
      ['off', false, false],
      ['unreadable', new Error('mongo down'), null],
    ] as const)(
      'given the switch is %s at sign-up > then the hook gets the stamp saved on the friend',
      async (_label, bonusSwitch, stamp) => {
        process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        try {
          const joinNotify = jest.fn().mockResolvedValue(undefined);
          const mocks = makeService({ bonusSwitch, joinNotify });

          await mocks.service.registerVerified(input());

          const saved = mocks.userModel.create.mock.calls[0][0][0] as Record<
            string,
            unknown
          >;
          expect(saved.referral_bonus_eligible ?? null).toBe(stamp);
          expect(joinNotify).toHaveBeenCalledTimes(1);
          expect(joinNotify).toHaveBeenCalledWith({
            userId: referrerId.toHexString(),
            idempotencyKey: joinKey,
            friendBonusEligible: stamp,
          });
        } finally {
          warn.mockRestore();
        }
      },
    );

    it('given no switch provider is wired > then the hook is told the friend is unstamped', async () => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
      const joinNotify = jest.fn().mockResolvedValue(undefined);
      const mocks = makeService({ joinNotify });

      await mocks.service.registerVerified(input());

      expect(joinNotify).toHaveBeenCalledWith(
        expect.objectContaining({ friendBonusEligible: null }),
      );
    });

    it('given nobody invited the new account > then nobody is told', async () => {
      process.env = { ...originalEnv, QUEST_TASK_V2_ENABLED: 'true' };
      const joinNotify = jest.fn().mockResolvedValue(undefined);
      const mocks = makeService({ bonusSwitch: true, joinNotify });

      await mocks.service.registerVerified({
        ...input(),
        referral_id: undefined,
      });

      expect(joinNotify).not.toHaveBeenCalled();
    });
  });
});
