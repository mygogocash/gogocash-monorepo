import type { ExecutionContext, INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';

import { FirebaseAuthGuard } from '../src/auth/firebase-auth.guard';
import {
  MongoRateLimitHitStore,
  RATE_LIMIT_HITS_COLLECTION,
} from '../src/auth/mongo-rate-limit.store';
import { setSharedRateLimitStore } from '../src/auth/rate-limit.store';
import { CustomerBillingController } from '../src/customer-billing/customer-billing.controller';
import { CustomerBillingService } from '../src/customer-billing/customer-billing.service';
import { CustomerEntitlementService } from '../src/customer-billing/customer-entitlement.service';
import { GoGoPassValuePreviewService } from '../src/customer-billing/gogopass-value-preview.service';
import { REVENUECAT_OPTIONS } from '../src/customer-billing/revenuecat.types';
import { TermsAcceptanceGuard } from '../src/legal-documents/terms-acceptance.guard';
import { Point, PointSchema } from '../src/point/schemas/point.schema';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import {
  Withdraw,
  WithdrawSchema,
} from '../src/withdraw/schemas/withdraw.schema';
import { DAY, stressRevenueCatOptions } from './gogopass-stress.fixtures';

/**
 * `GET /customer-billing/gogopass/value-preview` over HTTP on a REAL replica
 * set: the real controller, the real RateLimitGuard on the production Mongo
 * hit store (the budget API replicas share), and the real preview service
 * over real withdrawal rows. Only Firebase and the terms gate are stubbed:
 * the stub authenticates whoever `x-stress-user` names, exactly as a verified
 * session would populate `req.user.sub`.
 *
 * Runs only when MONGO_URI is set:
 *   MONGO_URI='mongodb://127.0.0.1:27017/gogopass_stress?replicaSet=rs0' \
 *     npm run test:e2e -w gogocash-api -- gogopass-stress-value-preview
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

const RUN = `${Date.now()}_${process.pid}`;
const scoped = (name: string) => `${name}_stress_preview_${RUN}`;
const ROUTE = '/customer-billing/gogopass/value-preview';
/** One fake client address per run, so the per-client ceiling is this run's. */
const CLIENT_IP = `198.51.100.${process.pid % 250}`;

suite('GoGoPass value preview over HTTP — real Mongo', () => {
  let connection: mongoose.Connection;
  let app: INestApplication;
  const users: Record<'history' | 'none' | 'racer' | 'spender', string> = {
    history: '',
    none: '',
    racer: '',
    spender: '',
  };

  function get(userId: string | null, path = ROUTE) {
    const call = request(app.getHttpServer())
      .get(path)
      .set('cf-connecting-ip', CLIENT_IP);
    return userId ? call.set('x-stress-user', userId) : call;
  }

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(MONGO_URI as string, { autoIndex: false })
      .asPromise();
    const userModel = connection.model(User.name, UserSchema, scoped('users'));
    const withdrawModel = connection.model(
      Withdraw.name,
      WithdrawSchema,
      scoped('withdraws'),
    );
    const pointModel = connection.model(
      Point.name,
      PointSchema,
      scoped('points'),
    );
    const createdAt = new Date(Date.now() - 200 * DAY);
    for (const key of Object.keys(users) as Array<keyof typeof users>) {
      const id = new Types.ObjectId();
      users[key] = id.toHexString();
      await userModel.collection.insertOne({
        _id: id,
        createdAt,
        market: 'TH',
        username: `gogopass-preview-${RUN}`,
      });
    }
    // Only `history` has paid withdrawal fees: two settled ฿30 withdrawals.
    await withdrawModel.collection.insertMany(
      [10, 20].map((daysAgo) => ({
        createdAt: new Date(Date.now() - daysAgo * DAY),
        currency: 'THB',
        status: 'paid',
        user_id: new Types.ObjectId(users.history),
        withdraw_fee_base: 30,
        withdraw_fee_discount: 0,
      })),
    );

    // Production shares one Mongo budget across API replicas.
    setSharedRateLimitStore(new MongoRateLimitHitStore(connection));
    const moduleRef = await Test.createTestingModule({
      controllers: [CustomerBillingController],
      providers: [
        GoGoPassValuePreviewService,
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(Withdraw.name), useValue: withdrawModel },
        { provide: getModelToken(Point.name), useValue: pointModel },
        { provide: REVENUECAT_OPTIONS, useValue: stressRevenueCatOptions() },
        { provide: CustomerBillingService, useValue: {} },
        { provide: CustomerEntitlementService, useValue: {} },
      ],
    })
      .overrideGuard(FirebaseAuthGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const req = context.switchToHttp().getRequest();
          const sub = req.headers['x-stress-user'];
          if (typeof sub !== 'string' || !sub) return false;
          req.user = { sub };
          return true;
        },
      })
      .overrideGuard(TermsAcceptanceGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    setSharedRateLimitStore(undefined);
    if (app) await app.close();
    if (connection) {
      const db = connection.db!;
      for (const name of ['users', 'withdraws', 'points']) {
        await db
          .collection(scoped(name))
          .drop()
          .catch(() => undefined);
      }
      await db
        .collection(RATE_LIMIT_HITS_COLLECTION)
        .deleteMany({
          _id: { $regex: `${CLIENT_IP.replace(/\./g, '\\.')}$` },
        } as never)
        .catch(() => undefined);
      await db
        .collection(RATE_LIMIT_HITS_COLLECTION)
        .deleteMany({
          _id: { $regex: '^gogopass-value-preview::principal:' },
        } as never)
        .catch(() => undefined);
      await connection.close();
    }
  });

  it('given two members > then each sees only their own history, whatever user id the request names', async () => {
    const own = await get(users.history).expect(200);
    expect(own.body.preview).toMatchObject({
      currency: 'THB',
      withdrawFeeSavingsSatang: 4_000,
      withdrawFeeWaiverCount: 2,
    });

    // The route takes no identity input: a query naming another member is
    // ignored and the caller gets their own (empty) history.
    const probing = await get(
      users.none,
      `${ROUTE}?userId=${users.history}&user_id=${users.history}`,
    ).expect(200);
    expect(probing.body).toEqual({ preview: null });

    await get(null).expect(403);
  });

  it('given one member past 10 previews a minute > then the 11th is refused with 429 on the shared Mongo budget while another member on the same client is still served', async () => {
    for (let call = 0; call < 10; call += 1) {
      await get(users.spender).expect(200);
    }
    const refused = await get(users.spender).expect(429);
    expect(refused.body).toMatchObject({
      bucket: 'principal',
      code: 'RATE_LIMITED',
    });
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    // The budget lives in Mongo, not in this process.
    await expect(
      connection.db!.collection(RATE_LIMIT_HITS_COLLECTION).countDocuments({
        _id: { $regex: '^gogopass-value-preview::principal:' },
      } as never),
    ).resolves.toBeGreaterThanOrEqual(1);

    await get(users.none).expect(200);
  });

  it('given 14 concurrent previews from one member > then exactly 10 are served and 4 refused', async () => {
    const responses = await Promise.all(
      Array.from({ length: 14 }, () => get(users.racer)),
    );

    expect(
      responses.map((response) => response.status).sort((a, b) => a - b),
    ).toEqual([...Array(10).fill(200), ...Array(4).fill(429)]);
  });
});
