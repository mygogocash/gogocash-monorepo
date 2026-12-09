import { HttpException } from '@nestjs/common';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import { MongoAdminActivityAdapter } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { EXTRA_CASHBACK_OFFER_NAME } from './cashback-request-scope';
import { WalletsService } from './wallets.service';

/**
 * #5559 on a REAL replica set: real transactions and the real member lock. A
 * disable that races approving a pending "Extra cashback" request (POST
 * /admin/wallets/cashback-request/:conversionId) has exactly one outcome: the
 * approve commits before the disable, or it is refused with 403
 * MEMBER_ACCOUNT_DISABLED and writes nothing (the row stays pending, no
 * activity entry). Never an approve after the disable, never both. The same
 * proof for "Add extra cashback" is wallets-disable-race.mongo.spec.ts
 * (#5376), and for a freeze racing Create Reward
 * src/withdraw/withdraw-reward-frozen-wallet.mongo.spec.ts.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI, for example
 * mongodb://127.0.0.1:27027/?replicaSet=rs0&directConnection=true. Runs in its
 * own database, dropped in afterAll.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const ACTOR = { id: 'admin-7', label: 'Admin A', role: 'superadmin' };

/** Untyped on purpose: tsc stays fast and the cases assert plain values. */
type AnyModel = Model<any>;
type HookedQuery = {
  exec: (...args: unknown[]) => Promise<unknown>;
  getOptions: () => { session?: unknown };
};

describeLocalMongo(
  'Approving an Extra cashback request against a racing disable (real replica set, #5559)',
  () => {
    jest.setTimeout(60_000);
    const database = `cashback_approve_race_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let userModel: AnyModel;
    let conversionModel: AnyModel;
    let service: WalletsService;
    let nextConversionId = 5_559_000;

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const hello = await connection.db.admin().command({ hello: 1 });
      if (connection.db.databaseName !== database || !hello.setName) {
        throw new Error(
          'This suite needs a loopback replica set and its own database; set QA_LOCAL_MONGO_URI to e.g. mongodb://127.0.0.1:27027/?replicaSet=rs0&directConnection=true',
        );
      }
      userModel = connection.model(User.name, UserSchema) as AnyModel;
      conversionModel = connection.model(
        Conversion.name,
        ConversionSchema,
      ) as AnyModel;
      const activityModel = connection.model(
        AdminActivityEvent.name,
        AdminActivityEventSchema,
      ) as AnyModel;
      // #4805: let every model's init settle first, so no index build
      // outlives dropDatabase.
      await Promise.allSettled(
        Object.values(connection.models).map((model) => model.init()),
      );
      for (const name of ['users', 'conversions', 'admin_activity_events']) {
        await connection.createCollection(name);
      }
      const unused = {};
      service = new WalletsService(
        userModel as never,
        conversionModel as never,
        unused as never, // withdraw
        unused as never, // walletAdjustment: resolving writes none
        new AdminActivityService(
          new MongoAdminActivityAdapter(activityModel as never),
        ),
        unused as never, // withdrawService
        connection as never,
      );
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    afterAll(async () => {
      if (connection) {
        await Promise.allSettled(
          Object.values(connection.models).map((model) => model.init()),
        );
        await connection.dropDatabase();
        await connection.close();
      }
    });

    async function member(): Promise<Types.ObjectId> {
      const _id = new Types.ObjectId();
      await connection
        .collection('users')
        .insertOne({ _id, market: 'TH', withdraw_lock_seq: 0 });
      return _id;
    }

    /** A legacy pending "Extra cashback" row for the member. */
    async function pendingRequest(
      userId: Types.ObjectId,
    ): Promise<{ id: number; _id: Types.ObjectId }> {
      const _id = new Types.ObjectId();
      const id = nextConversionId++;
      await connection.collection('conversions').insertOne({
        _id,
        conversion_id: id,
        offer_name: EXTRA_CASHBACK_OFFER_NAME,
        conversion_status: 'pending',
        payout: 25,
        currency: 'THB',
        user_id: userId,
        aff_sub1: `user_id:${userId.toHexString()}`,
        market: 'TH',
      });
      return { id, _id };
    }

    const resolve = (id: number, action: 'approve' | 'reject') =>
      service.resolveCashbackRequest(String(id), { action }, ACTOR);

    /** A disable written outside the approve, as an operator's change is. */
    const disable = (userId: Types.ObjectId) =>
      connection
        .collection('users')
        .updateOne({ _id: userId }, { $set: { disabled: true } });

    async function written(request: { _id: Types.ObjectId }) {
      const row = await connection
        .collection('conversions')
        .findOne({ _id: request._id });
      return {
        status: row?.conversion_status,
        approvals: await connection
          .collection('admin_activity_events')
          .countDocuments({
            action: 'wallet.cashback_request_approved',
            entity_id: request._id.toHexString(),
          }),
      };
    }

    async function refusalOf(run: Promise<unknown>): Promise<HttpException> {
      const outcome = await run.then(
        () => null,
        (error: unknown) => error,
      );
      if (!(outcome instanceof HttpException)) {
        throw new Error(
          outcome === null
            ? 'expected the approve to be refused, but it was written'
            : `expected an HTTP refusal, got ${String(outcome)}`,
        );
      }
      return outcome;
    }

    /**
     * Runs `hook` once, at the first in-transaction call of `method` on
     * `model`, before that call reaches the server.
     */
    function beforeFirstSessionCall(
      model: AnyModel,
      method: 'findById' | 'findOneAndUpdate',
      hook: () => Promise<void>,
    ) {
      const original = (
        model[method] as unknown as (...args: unknown[]) => HookedQuery
      ).bind(model);
      let fired = false;
      jest
        .spyOn(
          model as unknown as Record<string, (...args: unknown[]) => unknown>,
          method,
        )
        .mockImplementation((...args: unknown[]) => {
          const query = original(...args);
          const exec = query.exec.bind(query);
          query.exec = async (...execArgs: unknown[]) => {
            if (!fired && query.getOptions().session) {
              fired = true;
              await hook();
            }
            return exec(...execArgs);
          };
          return query;
        });
    }

    it('a disable sent while the approve holds the member lock > waits for the approve, so the approve commits before the disable, never after', async () => {
      const userId = await member();
      const request = await pendingRequest(userId);
      let disabling: Promise<unknown> | undefined;
      let disabledWhileLocked = true;
      // The status change runs after the member lock, so the lock is held.
      beforeFirstSessionCall(conversionModel, 'findOneAndUpdate', async () => {
        const started = disable(userId);
        disabling = started;
        disabledWhileLocked = await Promise.race([
          started.then(() => true),
          new Promise<boolean>((resolve) =>
            setTimeout(() => resolve(false), 500),
          ),
        ]);
      });

      const approved = await resolve(request.id, 'approve');
      await disabling;

      // One outcome: the approve landed first, and the disable waited for it.
      expect(disabledWhileLocked).toBe(false);
      expect(approved.conversion_status).toBe('approved');
      expect(await written(request)).toEqual({
        status: 'approved',
        approvals: 1,
      });
      expect(
        await connection.collection('users').findOne({ _id: userId }),
      ).toMatchObject({ disabled: true });

      // Never an approve after it: the member's next request is refused and
      // writes nothing.
      jest.restoreAllMocks();
      const next = await pendingRequest(userId);
      const refusal = await refusalOf(resolve(next.id, 'approve'));
      expect(refusal.getResponse()).toMatchObject({
        code: 'MEMBER_ACCOUNT_DISABLED',
      });
      expect(await written(next)).toEqual({ status: 'pending', approvals: 0 });
    });

    it('a disable committed after the scope read, before the member lock > 403 MEMBER_ACCOUNT_DISABLED, nothing written', async () => {
      const userId = await member();
      const request = await pendingRequest(userId);
      // The scope read is the approve's first read of the member row.
      beforeFirstSessionCall(userModel, 'findById', async () => {
        await disable(userId);
      });

      const refusal = await refusalOf(resolve(request.id, 'approve'));

      // The other outcome: refused from the locked row, and nothing written.
      expect(refusal.getStatus()).toBe(403);
      expect(refusal.getResponse()).toEqual({
        code: 'MEMBER_ACCOUNT_DISABLED',
        message:
          "This member's account is disabled, so they cannot sign in. Nothing was credited.",
      });
      expect(await written(request)).toEqual({
        status: 'pending',
        approvals: 0,
      });
    });

    it('control: an open member > the approve commits with one activity entry', async () => {
      const userId = await member();
      const request = await pendingRequest(userId);

      await resolve(request.id, 'approve');

      expect(await written(request)).toEqual({
        status: 'approved',
        approvals: 1,
      });
    });

    it('control: a disabled member > reject still works', async () => {
      const userId = await member();
      const request = await pendingRequest(userId);
      await disable(userId);

      const rejected = await resolve(request.id, 'reject');

      expect(rejected.conversion_status).toBe('rejected');
      expect(await written(request)).toEqual({
        status: 'rejected',
        approvals: 0,
      });
    });
  },
);
