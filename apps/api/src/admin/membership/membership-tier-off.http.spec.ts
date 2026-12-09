import 'reflect-metadata';
import {
  INestApplication,
  Logger,
  ValidationPipe,
  type Provider,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import request from 'supertest';

import {
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
} from '@gogocash/contracts';

import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import {
  createRevenueCatOptions,
  GOGOPASS_LAUNCH_PRODUCT_IDS,
} from 'src/customer-billing/revenuecat.options';
import { REVENUECAT_OPTIONS } from 'src/customer-billing/revenuecat.types';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { User } from 'src/user/schemas/user.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RolesGuard } from '../roles.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { MembershipController } from './membership.controller';
import { MEMBERSHIP_PORT_PROVIDER } from './membership.mongo.adapter';
import { MembershipService } from './membership.service';
import { MembershipSummaryService } from './membership-summary.service';
import { MembershipTier } from './schemas/membership-tier.schema';
import { Membership } from './schemas/membership.schema';

/**
 * #5535 on the wire: the REAL MembershipController and MembershipService
 * behind the REAL global ValidationPipe and SanitisedExceptionFilter, with
 * RevenueCat's options built from env by `createRevenueCatOptions`. The tier
 * collection is in memory (`findById` and `findByIdAndUpdate`, as the service
 * calls them), and only the sign-in is stood in.
 *
 * Founder, 4 Nov 2026 (batch 4 item 8, answer A): the tier RevenueCat maps
 * cannot be turned Off, as its delete is refused (#4367 OD1). Every GoGoPass
 * entitlement sync answers 503 while that tier is Off.
 */
// Fixed, with letters, so the letter-case checks below mean something.
const MAPPED = new Types.ObjectId('65f0c0ffee1234567890abcf');
const OTHER = new Types.ObjectId('65f0c0ffee1234567890abcd');
const UNKNOWN = new Types.ObjectId('65f0c0ffee1234567890abc0');
const ADMIN = {
  sub: 'hq-admin',
  username: 'ops',
  role: 'superadmin',
  scope: { kind: 'hq' },
};
const ENVELOPE = ['code', 'message', 'path', 'statusCode', 'timestamp'];

/**
 * The tier collection, in memory, answering as Mongoose's lean queries do,
 * with the one session the save opens (#3960: the save and its event share a
 * transaction).
 */
function tierCollection(rows: Array<Record<string, unknown>>) {
  const docs = new Map(
    rows.map((row) => [(row._id as Types.ObjectId).toHexString(), { ...row }]),
  );
  const session = {
    withTransaction: jest.fn(async (work: () => Promise<unknown>) => work()),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
  const answer = (value: unknown) => {
    const chain = {
      session: jest.fn(() => chain),
      lean: () => chain,
      exec: async () => value,
    };
    return chain;
  };
  const model = {
    db: { startSession: jest.fn().mockResolvedValue(session) },
    findById: jest.fn((id: Types.ObjectId) => {
      const doc = docs.get(id.toHexString());
      return answer(doc ? { ...doc } : null);
    }),
    findByIdAndUpdate: jest.fn(
      (id: Types.ObjectId, update: { $set: Record<string, unknown> }) => {
        const doc = docs.get(id.toHexString());
        if (doc) Object.assign(doc, update.$set);
        return answer(doc ? { ...doc } : null);
      },
    ),
  };
  return { docs, model, session };
}

function tierRow(id: Types.ObjectId, isActive = true) {
  return {
    _id: id,
    name: id.equals(MAPPED) ? 'GoGoPass Plus' : 'Basic',
    price: 199,
    currency: 'THB',
    benefits: ['cashback bonus'],
    cashback_bonus_percent: 5,
    is_active: isActive,
    sort_order: 1,
  };
}

const signedIn = {
  canActivate: (context: {
    switchToHttp(): { getRequest(): Record<string, unknown> };
  }) => {
    context.switchToHttp().getRequest().user = { ...ADMIN };
    return true;
  },
};

describe('PUT /admin/membership/tiers/:id: the tier RevenueCat maps stays On (#5535)', () => {
  let app: INestApplication;
  let tiers: ReturnType<typeof tierCollection>;
  let activity: { append: jest.Mock; appendRequiredInTx: jest.Mock };
  let recordedSessions: unknown[];
  let logSpies: jest.SpyInstance[] = [];

  async function boot(
    rows: Array<Record<string, unknown>>,
    env: Record<string, string | undefined> = {
      REVENUECAT_GOGOPASS_TIER_ID: MAPPED.toHexString(),
    },
  ) {
    tiers = tierCollection(rows);
    recordedSessions = [];
    activity = {
      append: jest.fn().mockResolvedValue(undefined),
      appendRequiredInTx: jest.fn(async (_entry: unknown, tx: unknown) => {
        if (tx && typeof tx === 'object' && 'kind' in tx) {
          recordedSessions.push(mongoSessionOf(tx as never));
        }
      }),
    };
    const providers: Provider[] = [
      Reflector,
      MembershipService,
      // #6402 Part 21: the service reads and writes through its port, over
      // the model stand-ins below, in runs of the tier model's sessions.
      MEMBERSHIP_PORT_PROVIDER,
      {
        provide: TransactionPort,
        useValue: new MongoTransactionAdapter(tiers.model.db as never),
      },
      { provide: MembershipSummaryService, useValue: {} },
      { provide: getModelToken(User.name), useValue: {} },
      { provide: getModelToken(MembershipTier.name), useValue: tiers.model },
      { provide: getModelToken(Membership.name), useValue: {} },
      { provide: AdminActivityService, useValue: activity },
      { provide: REVENUECAT_OPTIONS, useValue: createRevenueCatOptions(env) },
      // #5287: a tier write reads the admin's scope; this admin is head
      // office (who else may write is pinned in thb-list-write.http.spec.ts).
      {
        provide: AdminScopeService,
        useValue: { resolveFromRequest: async () => HQ_ACCESS },
      },
    ];
    const moduleRef = await Test.createTestingModule({
      controllers: [MembershipController],
      providers,
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(signedIn)
      .overrideGuard(RolesGuard)
      .useValue(signedIn)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  }

  const put = (id: string, body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .put(`/admin/membership/tiers/${id}`)
      .send(body);

  /** The stored row, as the next read would see it. */
  const stored = (id: Types.ObjectId) => tiers.docs.get(id.toHexString());

  function expectOffRefusal(res: request.Response) {
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      statusCode: 409,
      code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
      message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
    });
    expect(Object.keys(res.body).sort()).toEqual(ENVELOPE);
  }

  beforeEach(() => {
    logSpies = (['error', 'warn', 'log'] as const).map((level) =>
      jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
    );
  });

  afterEach(async () => {
    await app?.close();
    logSpies.forEach((spy) => spy.mockRestore());
  });

  // The DTO turns any present value but true into false, so each of these
  // asks for Off.
  it.each([[false], ['false'], [null], [0]])(
    'given is_active %p on the tier RevenueCat maps > then 409 with the code and the Off words, and nothing is written or recorded',
    async (isActive) => {
      await boot([tierRow(MAPPED), tierRow(OTHER)]);

      const res = await put(MAPPED.toHexString(), {
        name: 'Renamed',
        is_active: isActive,
      });

      expectOffRefusal(res);
      expect(stored(MAPPED)).toMatchObject({
        name: 'GoGoPass Plus',
        is_active: true,
      });
      expect(tiers.model.findByIdAndUpdate).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
      expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
    },
  );

  /**
   * Every setting the switch-on branch of `createRevenueCatOptions` needs, as
   * production sets them (the OD1 delete tests use the same). That branch
   * reads the tier id on its own, so a boot with the switch off never runs
   * the code production uses.
   */
  const switchOn = {
    REVENUECAT_ENTITLEMENTS_ENABLED: 'true',
    REVENUECAT_SECRET_API_KEY: 'rc-secret-test-only',
    REVENUECAT_WEBHOOK_AUTHORIZATION: `Bearer ${'a'.repeat(64)}`,
    REVENUECAT_WEBHOOK_HMAC_SECRET: 'b'.repeat(64),
    REVENUECAT_GOGOPASS_PILOT_USER_IDS: '65f0c0ffee1234567890abd0',
    REVENUECAT_GOGOPASS_PRODUCT_IDS: GOGOPASS_LAUNCH_PRODUCT_IDS.join(','),
    REVENUECAT_ACCEPTED_ENVIRONMENT: 'production',
    REVENUECAT_RESTORE_BEHAVIOR: 'keep_original',
  };

  describe.each<[string, Record<string, string>, boolean]>([
    ['off', {}, false],
    ['on, as production runs it', switchOn, true],
  ])('with the RevenueCat switch %s', (_switch, switchEnv, enabled) => {
    /** The env with `configured` as the mapped tier, on this branch. */
    function envFor(configured: string) {
      const env = { ...switchEnv, REVENUECAT_GOGOPASS_TIER_ID: configured };
      // The factory took the branch this case names.
      expect(createRevenueCatOptions(env).enabled).toBe(enabled);
      return env;
    }

    it("given the mapped tier's id in upper case > then it is refused the same way", async () => {
      await boot([tierRow(MAPPED)], envFor(MAPPED.toHexString()));

      const res = await put(MAPPED.toHexString().toUpperCase(), {
        is_active: false,
      });

      expectOffRefusal(res);
      expect(stored(MAPPED)?.is_active).toBe(true);
    });

    it("given RevenueCat's tier id set in upper case > then the same tier is refused", async () => {
      await boot([tierRow(MAPPED)], envFor(MAPPED.toHexString().toUpperCase()));

      const res = await put(MAPPED.toHexString(), { is_active: false });

      expectOffRefusal(res);
      expect(stored(MAPPED)?.is_active).toBe(true);
    });
  });

  it('given another tier > then Off saves, and Platform activity records it', async () => {
    await boot([tierRow(MAPPED), tierRow(OTHER)]);

    const res = await put(OTHER.toHexString(), { is_active: false });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ is_active: false });
    expect(stored(OTHER)?.is_active).toBe(false);
    expect(stored(MAPPED)?.is_active).toBe(true);
    expect(tiers.model.findByIdAndUpdate).toHaveBeenCalledTimes(1);
    // #3960: in the save's own transaction.
    expect(activity.appendRequiredInTx).toHaveBeenCalledTimes(1);
    expect(activity.appendRequiredInTx).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'membership_tier.updated',
        entity_id: OTHER.toHexString(),
      }),
      expect.objectContaining({ kind: 'transaction-token' }),
    );
    expect(recordedSessions).toEqual([tiers.session]);
    expect(activity.append).not.toHaveBeenCalled();
  });

  it('given a save that leaves is_active out > then the tier RevenueCat maps saves its other fields and stays On', async () => {
    await boot([tierRow(MAPPED)]);

    const res = await put(MAPPED.toHexString(), { name: 'GoGoPass Max' });

    expect(res.status).toBe(200);
    expect(stored(MAPPED)).toMatchObject({
      name: 'GoGoPass Max',
      is_active: true,
    });
  });

  it('given On on the tier RevenueCat maps > then it saves with the other fields', async () => {
    await boot([tierRow(MAPPED)]);

    const res = await put(MAPPED.toHexString(), {
      is_active: true,
      price: 249,
    });

    expect(res.status).toBe(200);
    expect(stored(MAPPED)).toMatchObject({ price: 249, is_active: true });
  });

  it('given the tier RevenueCat maps is already Off > then a save that keeps it Off is refused, and one that turns it On saves', async () => {
    await boot([tierRow(MAPPED, false)]);

    const kept = await put(MAPPED.toHexString(), {
      name: 'Renamed',
      is_active: false,
    });
    expectOffRefusal(kept);
    expect(stored(MAPPED)).toMatchObject({
      name: 'GoGoPass Plus',
      is_active: false,
    });

    const turnedOn = await put(MAPPED.toHexString(), { is_active: true });
    expect(turnedOn.status).toBe(200);
    expect(stored(MAPPED)?.is_active).toBe(true);
  });

  it('given an id with no tier > then 404 before any write', async () => {
    await boot([tierRow(MAPPED)]);

    const res = await put(UNKNOWN.toHexString(), { is_active: false });

    expect(res.status).toBe(404);
    expect(tiers.model.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(activity.append).not.toHaveBeenCalled();
    expect(activity.appendRequiredInTx).not.toHaveBeenCalled();
  });
});
