import 'reflect-metadata';
import { ExecutionContext, Logger, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import type { Connection } from 'mongoose';
import request from 'supertest';

import {
  ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_PATH,
  ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
  ADMIN_V2_MEMBER_MERGE_PREVIEW_PATH,
} from '@gogocash/contracts';

import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import { Point } from 'src/point/schemas/point.schema';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';
import { WithdrawService } from 'src/withdraw/withdraw.service';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { Membership } from '../membership/schemas/membership.schema';
import { MembershipTier } from '../membership/schemas/membership-tier.schema';
import { RolesGuard } from '../roles.guard';
import { AdminRegion } from '../scope/admin-region.schema';
import { AdminScopeService } from '../scope/admin-scope.service';
import { ADMIN_SCOPE_PORT_PROVIDER } from '../scope/admin-scope.mongo.adapter';
import { MongoAdminGuardAccountsAdapter } from '../user-admin/admin-guard-accounts.mongo.adapter';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { MemberMergeController } from './member-merge.controller';
import { MemberMergePreviewService } from './member-merge-preview.service';
import { MEMBER_MERGE_PORT_PROVIDER } from './member-merge.mongo.adapter';
import {
  FIXTURE_NOW,
  IDS,
  memberMergeStore,
  userRow,
  type MemberMergeStore,
} from './testing/fake-member-merge-store';

/**
 * #4336 slice A on the wire: the REAL controller, preview service,
 * AdminScopeService, RolesGuard and switch guard, behind the REAL global
 * ValidationPipe and SanitisedExceptionFilter. The collections are in memory
 * (filters evaluated, no write methods) and only the sign-in is stood in; a
 * request with no bearer reaches the REAL AuthAdminGuard.
 */
const ALICE = IDS.alice.toHexString();
const BEN = IDS.ben.toHexString();
const KEPT = IDS.kept.toHexString();
const ENVELOPE = ['message', 'path', 'statusCode', 'timestamp'];
const ROLES_BELOW_SUPER_ADMIN = ['viewer', 'support', 'approver', 'accountant'];
const SWITCH = 'MEMBER_MERGE_ENABLED';

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return typeof value === 'string' && value ? value : undefined;
}

function signedIn(real: AuthAdminGuard) {
  return {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest<Request>();
      if (!req.headers.authorization) return real.canActivate(context);
      const country = header(req, 'x-test-country');
      req.user = {
        sub: 'admin-1',
        email: 'owner@gogocash.co',
        username: 'Owner One',
        role: header(req, 'x-test-role') ?? 'superadmin',
        scope:
          country === undefined
            ? { kind: 'hq' }
            : { kind: 'country', countryCodes: [country] },
      };
      return true;
    },
  };
}

async function makeApp(store: MemberMergeStore, appendRead: jest.Mock) {
  const adminRegionModel = {
    updateOne: jest.fn(() => ({
      exec: jest.fn().mockResolvedValue(undefined),
    })),
    find: jest.fn(() => ({
      sort: () => ({ lean: () => ({ exec: () => Promise.resolve([]) }) }),
    })),
  };
  const realGuard = new AuthAdminGuard(
    {} as JwtService,
    new Reflector(),
    new MongoAdminGuardAccountsAdapter({} as Connection),
  );
  const moduleRef = await Test.createTestingModule({
    controllers: [MemberMergeController],
    providers: [
      Reflector,
      RolesGuard,
      MemberMergePreviewService,
      MEMBER_MERGE_PORT_PROVIDER,
      AdminScopeService,
      ADMIN_SCOPE_PORT_PROVIDER,
      { provide: getModelToken(User.name), useValue: store.users },
      { provide: getModelToken(Withdraw.name), useValue: store.withdraws },
      {
        provide: getModelToken(WithdrawMethod.name),
        useValue: store.withdrawMethods,
      },
      { provide: getModelToken(Conversion.name), useValue: store.conversions },
      { provide: getModelToken(Point.name), useValue: store.points },
      { provide: getModelToken(Membership.name), useValue: store.memberships },
      { provide: getModelToken(MembershipTier.name), useValue: store.tiers },
      { provide: getModelToken(UserAdmin.name), useValue: store.admins },
      { provide: getModelToken(AdminRegion.name), useValue: adminRegionModel },
      { provide: WithdrawService, useValue: store.withdrawService },
      { provide: AdminActivityService, useValue: { appendRead } },
    ],
  })
    .overrideGuard(AuthAdminGuard)
    .useValue(signedIn(realGuard))
    .compile();
  const app = moduleRef.createNestApplication();
  app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
  app.useGlobalFilters(new SanitisedExceptionFilter());
  await app.init();
  return app;
}

const savedSwitch = process.env[SWITCH];
let logSpies: jest.SpyInstance[] = [];

beforeAll(() => {
  logSpies = (['error', 'warn', 'log'] as const).map((level) =>
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined),
  );
  jest.useFakeTimers({
    now: FIXTURE_NOW,
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
});

afterAll(() => {
  jest.useRealTimers();
  for (const spy of logSpies) spy.mockRestore();
  if (savedSwitch === undefined) delete process.env[SWITCH];
  else process.env[SWITCH] = savedSwitch;
});

function envelope(status: number, message: string) {
  return {
    statusCode: status,
    message,
    timestamp: expect.any(String),
    path: expect.any(String),
  };
}

describe('member merge routes on the wire (#4336 slice A)', () => {
  let store: MemberMergeStore;
  let appendRead: jest.Mock;
  let app: Awaited<ReturnType<typeof makeApp>>;

  beforeEach(async () => {
    delete process.env[SWITCH];
    store = memberMergeStore();
    appendRead = jest.fn().mockResolvedValue(undefined);
    app = await makeApp(store, appendRead);
  });

  afterEach(async () => {
    await app.close();
  });

  const getPreview = (
    query: Record<string, string>,
    headers: Record<string, string> = {},
  ) => {
    let call = request(app.getHttpServer())
      .get(ADMIN_V2_MEMBER_MERGE_PREVIEW_PATH)
      .query(query)
      .set('Authorization', 'Bearer test');
    for (const [name, value] of Object.entries(headers)) {
      call = call.set(name, value);
    }
    return call;
  };

  const postMerge = (body: unknown, headers: Record<string, string> = {}) => {
    let call = request(app.getHttpServer())
      .post(ADMIN_V2_MEMBER_MERGE_PATH)
      .set('Authorization', 'Bearer test');
    for (const [name, value] of Object.entries(headers)) {
      call = call.set(name, value);
    }
    return call.send(body as object);
  };

  const validBody = {
    keptUserId: ALICE,
    closedUserId: BEN,
    reason: 'One person signed up twice.',
    mergeId: 'merge-1',
    confirmed: true,
  };

  describe('GET /admin/member-merges/preview', () => {
    it('answers a Super Admin 200 with the sheet, switched off by default', async () => {
      const res = await getPreview({ userId: ALICE, otherUserId: BEN });
      expect(res.status).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual(
        ['blocked', 'member', 'other', 'readAction', 'same'].sort(),
      );
      expect(res.body.member.userId).toBe(ALICE);
      expect(res.body.other.userId).toBe(BEN);
      expect(res.body.blocked).toEqual({
        code: 'switched_off',
        message: ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
        userId: null,
      });
      expect(res.body.readAction).toBe(ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION);
    });

    it('with the switch on, the same pair has no block', async () => {
      process.env[SWITCH] = '1';
      const res = await getPreview({ userId: ALICE, otherUserId: BEN });
      expect(res.status).toBe(200);
      expect(res.body.blocked).toBeNull();
    });

    it('logs one member.merge_preview_viewed read naming both members, never their data', async () => {
      await getPreview({ userId: ALICE, otherUserId: BEN }).expect(200);
      expect(appendRead).toHaveBeenCalledTimes(1);
      const [entry] = appendRead.mock.calls[0] as [Record<string, unknown>];
      expect(entry).toMatchObject({
        actor_id: 'admin-1',
        action: ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
        entity_type: 'user',
        entity_id: ALICE,
        metadata: { result_count: 2, subject_ids: [ALICE, BEN] },
      });
      const text = JSON.stringify(entry);
      expect(text).not.toContain('alice.merge@example.com');
      expect(text).not.toContain('+66812345001');
    });

    it('L5 (#4336 slice B1): adds the account a member was merged into to the read log', async () => {
      userRow(store, IDS.ben).merged_into_user_id = IDS.kept;
      await getPreview({ userId: ALICE, otherUserId: BEN }).expect(200);
      const [entry] = appendRead.mock.calls[0] as [Record<string, unknown>];
      expect(entry).toMatchObject({
        metadata: { result_count: 3, subject_ids: [ALICE, BEN, KEPT] },
      });
    });

    it('L4 (#4336 slice B1): a pointer that is not an id adds nothing to the read log', async () => {
      userRow(store, IDS.ben).merged_into_user_id = 'garbage';
      await getPreview({ userId: ALICE, otherUserId: BEN }).expect(200);
      const [entry] = appendRead.mock.calls[0] as [Record<string, unknown>];
      expect(entry).toMatchObject({
        metadata: { result_count: 2, subject_ids: [ALICE, BEN] },
      });
    });

    it('fails the read, with no member data, when the read log cannot be written', async () => {
      appendRead.mockRejectedValueOnce(new Error('activity store down'));
      const res = await getPreview({ userId: ALICE, otherUserId: BEN });
      expect(res.status).toBe(500);
      expect(JSON.stringify(res.body)).not.toContain('alice.merge@example.com');
    });

    it.each(ROLES_BELOW_SUPER_ADMIN)(
      'refuses a %s with the contract words and reads nothing',
      async (role) => {
        const res = await getPreview(
          { userId: ALICE, otherUserId: BEN },
          { 'x-test-role': role },
        );
        expect(res.status).toBe(403);
        expect(res.body).toEqual(
          envelope(403, ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE),
        );
        expect(store.calls).toEqual([]);
        expect(appendRead).not.toHaveBeenCalled();
      },
    );

    it('refuses a custom role whatever it holds', async () => {
      const res = await getPreview(
        { userId: ALICE, otherUserId: BEN },
        { 'x-test-role': 'ops_custom' },
      );
      expect(res.status).toBe(403);
      expect(store.calls).toEqual([]);
    });

    it('refuses a request with no admin sign-in at the real AuthAdminGuard', async () => {
      const res = await request(app.getHttpServer())
        .get(ADMIN_V2_MEMBER_MERGE_PREVIEW_PATH)
        .query({ userId: ALICE, otherUserId: BEN });
      expect(res.status).toBe(401);
      expect(store.calls).toEqual([]);
    });

    it('400 in the envelope for a bad id, with each query value redacted from the path', async () => {
      const res = await getPreview({ userId: 'nope', otherUserId: BEN });
      expect(res.status).toBe(400);
      expect(res.body).toEqual(
        envelope(400, ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE),
      );
      expect(Object.keys(res.body).sort()).toEqual(ENVELOPE);
      expect(res.body.path).not.toContain('nope');
      expect(res.body.path).not.toContain(BEN);
      expect(appendRead).not.toHaveBeenCalled();
    });

    it('400 for a query key the contract does not name', async () => {
      const res = await getPreview({
        userId: ALICE,
        otherUserId: BEN,
        email: 'x@example.com',
      });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('property email should not exist');
    });

    it('404 for an unknown member, with no read logged', async () => {
      const res = await getPreview({
        userId: ALICE,
        otherUserId: IDS.missing.toHexString(),
      });
      expect(res.status).toBe(404);
      expect(res.body).toEqual(
        envelope(404, ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE),
      );
      expect(appendRead).not.toHaveBeenCalled();
    });

    it('403 for a member outside the admin markets, with no read logged', async () => {
      const res = await getPreview(
        { userId: ALICE, otherUserId: IDS.linh.toHexString() },
        { 'x-test-country': 'TH' },
      );
      expect(res.status).toBe(403);
      expect(res.body.message).toBe(
        'This record is outside your assigned markets.',
      );
      expect(appendRead).not.toHaveBeenCalled();
    });
  });

  describe('POST /admin/member-merges (a guarded stub until slice B)', () => {
    it.each(ROLES_BELOW_SUPER_ADMIN)(
      'refuses a %s with the role words, even with the switch on',
      async (role) => {
        process.env[SWITCH] = '1';
        const res = await postMerge(validBody, { 'x-test-role': role });
        expect(res.status).toBe(403);
        expect(res.body).toEqual(
          envelope(403, ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE),
        );
      },
    );

    it.each([
      ['unset', undefined],
      ['0', '0'],
      ['true', 'true'],
      ['padded', ' 1'],
    ])(
      'switch %s: 403 "Merging accounts is switched off." before any body check',
      async (_name, value) => {
        if (value !== undefined) process.env[SWITCH] = value;
        for (const body of [validBody, {}, { nonsense: true }, 'not json']) {
          const res = await postMerge(body);
          expect(res.status).toBe(403);
          expect(res.body).toEqual(
            envelope(403, ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE),
          );
        }
      },
    );

    it('switch on: 501 "not available yet", in the envelope with no code, and nothing is read or moved', async () => {
      process.env[SWITCH] = '1';
      for (const body of [validBody, {}, { nonsense: true }]) {
        const res = await postMerge(body);
        expect(res.status).toBe(501);
        expect(res.body).toEqual(
          envelope(501, ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE),
        );
        expect(Object.keys(res.body).sort()).toEqual(ENVELOPE);
      }
      expect(store.calls).toEqual([]);
      expect(store.withdrawService.checkWithdraw).not.toHaveBeenCalled();
      expect(appendRead).not.toHaveBeenCalled();
    });

    it('is mounted at exactly the path the 6 MiB parser keys on', async () => {
      process.env[SWITCH] = '1';
      const trailing = await request(app.getHttpServer())
        .post(`${ADMIN_V2_MEMBER_MERGE_PATH}/`)
        .set('Authorization', 'Bearer test')
        .send(validBody);
      // Express is not strict about one trailing slash; the parser is, so a
      // trailing slash keeps the 256 KB limit and still reaches only the stub.
      expect([404, 501]).toContain(trailing.status);
      const preview = await request(app.getHttpServer())
        .post(ADMIN_V2_MEMBER_MERGE_PREVIEW_PATH)
        .set('Authorization', 'Bearer test')
        .send(validBody);
      expect(preview.status).toBe(404);
    });
  });
});
