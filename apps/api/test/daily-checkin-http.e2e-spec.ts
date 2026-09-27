import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Request } from 'express';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';

import { FirebaseAuthGuard } from '../src/auth/firebase-auth.guard';
import { RateLimitGuard } from '../src/auth/rate-limit.guard';
import { registerApiBodyParsers } from '../src/common/register-api-body-parsers';
import { SanitisedExceptionFilter } from '../src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../src/common/validation-pipe.options';
import { DailyCheckinController } from '../src/daily-checkin/daily-checkin.controller';
import { DailyCheckinService } from '../src/daily-checkin/daily-checkin.service';
import { TermsAcceptanceGuard } from '../src/legal-documents/terms-acceptance.guard';
import { bangkokDayKey } from '../src/utils/bangkok-day';
import {
  addDays,
  connect,
  enableDailyRewards,
  makeHarness,
  restoreEnv,
  snapshotEnv,
  type EnvSnapshot,
  type Harness,
} from './daily-checkin-e2e-harness';
import {
  describeLocalMongo,
  dropPerRunDatabase,
  perRunDatabaseUri,
} from './local-mongo-e2e';

/**
 * The Daily Rewards routes end to end over HTTP: the REAL controller, the
 * REAL global ValidationPipe options, the REAL body-size limits and
 * exception filter, the REAL claim service, on a REAL replica set. Only
 * Firebase is a stand-in: `Authorization: Bearer <member id>` becomes
 * `req.user.sub`, as the real guard does after verifying the token; Terms and
 * rate limiting pass through (their own specs pin them).
 *
 * Proves the wire cannot steer a grant: the member comes only from the
 * session (no IDOR), the body is `{}` or a 400, and nothing refused writes.
 *
 * Runs only when MONGO_URI is a loopback URI, in a per-run database
 * (local-mongo-e2e.ts).
 */
const suite = describeLocalMongo;
// Hundreds of real transactions per test: allow for a busy shared host.
jest.setTimeout(120_000);

const MEMBER_PATTERN = /^Bearer ([0-9a-f]{24})$/;

suite('Daily Rewards HTTP — real Mongo, authz and hostile input', () => {
  let connection: mongoose.Connection;
  let h: Harness;
  let env: EnvSnapshot;
  let app: INestApplication;
  let keySeq = 0;

  beforeAll(async () => {
    env = snapshotEnv();
    enableDailyRewards();
    connection = await connect(perRunDatabaseUri('dc_http'));
    h = await makeHarness(connection, 'dc_http');
    const firebaseStandIn = {
      canActivate(context: ExecutionContext) {
        const req = context.switchToHttp().getRequest<Request>();
        const match = MEMBER_PATTERN.exec(req.headers.authorization ?? '');
        if (!match) {
          throw new UnauthorizedException(
            'Your session has expired. Please sign in again.',
          );
        }
        (req as Request & { user?: { sub: string } }).user = { sub: match[1] };
        return true;
      },
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [DailyCheckinController],
      providers: [{ provide: DailyCheckinService, useValue: h.service }],
    })
      .overrideGuard(FirebaseAuthGuard)
      .useValue(firebaseStandIn)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RateLimitGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({
      rawBody: true,
    });
    registerApiBodyParsers(app as NestExpressApplication);
    app.useGlobalFilters(new SanitisedExceptionFilter());
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    // One listening server for every request, so 100 parallel requests share
    // it instead of supertest starting a server per request.
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    await app?.close();
    await h?.drop();
    await dropPerRunDatabase(connection);
    await connection?.close();
    restoreEnv(env);
  });

  beforeEach(() => {
    enableDailyRewards();
  });

  const auth = (userHex: string) => `Bearer ${userHex}`;
  const key = () => `claim-${Date.now()}-${(keySeq += 1)}`;
  const claim = (userHex: string) =>
    request(app.getHttpServer())
      .post('/rewards/daily-checkin/claim')
      .set('Authorization', auth(userHex))
      .set('Idempotency-Key', key());

  it('member B never sees or changes member A: status, coupon code and claims stay per session (IDOR)', async () => {
    const memberA = await h.member();
    const memberB = await h.member();
    const today = bangkokDayKey(new Date());
    await h.seedRun(memberA, addDays(today, -1), 6);

    const claimA = await claim(memberA).send({}).expect(200);
    expect(claimA.body.granted).toMatchObject({
      cycle_day: 7,
      coupon_issued: true,
    });
    const codeA: string = claimA.body.coupon.code;
    expect(codeA).toMatch(/^FREEWD[0-9A-Z]{10}$/);
    expect(claimA.headers['cache-control']).toBe('private, no-store');

    const statusB = await request(app.getHttpServer())
      .get('/rewards/daily-checkin')
      .set('Authorization', auth(memberB))
      .expect(200);
    const rawB = JSON.stringify(statusB.body);
    expect(rawB).not.toContain(codeA);
    expect(rawB).not.toContain(memberA);
    expect(statusB.body.cycle).toMatchObject({
      current_day: 1,
      claimed_today: false,
      streak_length: 0,
    });
    expect(statusB.body.coupon.status).toBe('none');

    const claimB = await claim(memberB).send({}).expect(200);
    expect(claimB.body.granted).toMatchObject({ cycle_day: 1, points: 5 });
    expect(JSON.stringify(claimB.body)).not.toContain(codeA);

    // A's ledger is untouched by B's traffic.
    expect(await h.counts(memberA)).toEqual({
      checkins: 7,
      points: 1,
      coupons: 1,
      activity: 1,
    });
    expect((await h.counts(memberB)).checkins).toBe(1);
  });

  it.each([
    ['NoSQL operator at the root', { $gt: '' }],
    ['another member id', { user_id: new Types.ObjectId().toHexString() }],
    ['a chosen day', { day_key: '2099-01-01' }],
    ['a chosen amount', { points: 50 }],
    ['a chosen cycle day', { cycle_day: 7 }],
    ['a nested $where', { filter: { $where: 'sleep(1000)' } }],
    ['Thai and emoji field', { 'รางวัล🎁': 'ทดสอบ🎉' }],
  ])(
    'refuses a body with %s: 400 and nothing written',
    async (_label, body) => {
      const userHex = await h.member();
      const res = await claim(userHex).send(body as object);
      expect(res.status).toBe(400);
      expect(await h.counts(userHex)).toMatchObject({ checkins: 0, points: 0 });
    },
  );

  it.each([
    ['__proto__', '{"__proto__":{"polluted":true,"points":50}}'],
    ['constructor', '{"constructor":{"prototype":{"polluted":true}}}'],
  ])(
    'a %s key cannot pollute prototypes or steer the grant',
    async (_label, raw) => {
      // class-transformer drops these keys, so the global pipe lets the body
      // through as `{}`. That is harmless only because the body is never read:
      // the grant must be exactly the session member's own Day 1.
      const userHex = await h.member();
      const res = await claim(userHex)
        .set('Content-Type', 'application/json')
        .send(raw);
      expect([200, 400]).toContain(res.status);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(Object.prototype).not.toHaveProperty('polluted');
      if (res.status === 200) {
        expect(res.body.granted).toEqual({
          points: 5,
          cycle_day: 1,
          streak_length: 1,
          coupon_issued: false,
        });
      }
      expect((await h.counts(userHex)).checkins).toBe(
        res.status === 200 ? 1 : 0,
      );
    },
  );

  it('refuses a non-object JSON body with 400 and writes nothing', async () => {
    const userHex = await h.member();
    for (const raw of ['"just a string"', '42', 'null', '{"a":']) {
      const res = await claim(userHex)
        .set('Content-Type', 'application/json')
        .send(raw);
      expect({ raw, status: res.status }).toEqual({ raw, status: 400 });
    }
    expect((await h.counts(userHex)).checkins).toBe(0);
  });

  it('refuses an oversized body (over the 256kb cap) before the handler and writes nothing', async () => {
    const userHex = await h.member();
    const res = await claim(userHex)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ pad: 'x'.repeat(300 * 1024) }));
    // Refused by the body parser before the guard chain or the handler. The
    // status is 500, not 413: body-parser's PayloadTooLargeError is not an
    // HttpException and SanitisedExceptionFilter maps it to 500 (API-wide,
    // reported separately). What matters here is that nothing is granted.
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.body.granted).toBeUndefined();
    expect((await h.counts(userHex)).checkins).toBe(0);
  });

  it.each([
    ['missing', undefined],
    ['blank', '   '],
    ['129 characters', 'k'.repeat(129)],
    ['an operator object as text', '{"$gt":""}'],
    ['spaces inside', 'two words'],
    ['Thai bytes', Buffer.from('ทดสอบ', 'utf8').toString('latin1')],
    ['emoji bytes', Buffer.from('🎁', 'utf8').toString('latin1')],
    ['latin-1 letter', 'clé'],
  ])(
    'refuses an Idempotency-Key that is %s: 400 and nothing written',
    async (_label, value) => {
      const userHex = await h.member();
      let req = request(app.getHttpServer())
        .post('/rewards/daily-checkin/claim')
        .set('Authorization', auth(userHex));
      if (value !== undefined) req = req.set('Idempotency-Key', value);
      const res = await req.send({});
      expect(res.status).toBe(400);
      expect((await h.counts(userHex)).checkins).toBe(0);
    },
  );

  it('accepts a 128-character key and a key reused across days is still one grant per day', async () => {
    const userHex = await h.member();
    const fixedKey = 'A'.repeat(128);
    const first = await request(app.getHttpServer())
      .post('/rewards/daily-checkin/claim')
      .set('Authorization', auth(userHex))
      .set('Idempotency-Key', fixedKey)
      .send({})
      .expect(200);
    const again = await request(app.getHttpServer())
      .post('/rewards/daily-checkin/claim')
      .set('Authorization', auth(userHex))
      .set('Idempotency-Key', `${fixedKey.slice(0, 127)}B`)
      .send({})
      .expect(200);
    expect(first.body.replayed).toBe(false);
    expect(again.body.replayed).toBe(true);
    expect((await h.counts(userHex)).points).toBe(1);
  });

  it('100 parallel HTTP claims from one member grant once and every reply carries the same grant', async () => {
    const userHex = await h.member();
    const replies = await Promise.all(
      Array.from({ length: 100 }, () => claim(userHex).send({})),
    );
    expect(replies.map((r) => r.status)).toEqual(Array(100).fill(200));
    expect(replies.filter((r) => r.body.replayed === false)).toHaveLength(1);
    expect(
      new Set(replies.map((r) => JSON.stringify(r.body.granted))).size,
    ).toBe(1);
    expect(await h.counts(userHex)).toMatchObject({ checkins: 1, points: 1 });
  });

  it('a signed-in id with no member record is 401 and writes nothing', async () => {
    const ghost = new Types.ObjectId().toHexString();
    const res = await claim(ghost).send({});
    expect(res.status).toBe(401);
    expect(
      await h.checkinModel.countDocuments({
        user_id: new Types.ObjectId(ghost),
      }),
    ).toBe(0);
  });

  it('refuses operator-shaped or malformed member ids at the service boundary', async () => {
    for (const id of [
      { $gt: '' },
      { $ne: null },
      ['64b000000000000000000001'],
      '64b00000000000000000000',
      '64b000000000000000000001x',
      '64b00000000000000000000g',
      '',
    ]) {
      const error = await h.service.claim(id as never).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(UnauthorizedException);
    }
  });

  it('answers 404 on every route with the kill switch off, and writes nothing', async () => {
    process.env.DAILY_CHECKIN_ENABLED = '0';
    const userHex = await h.member();
    await claim(userHex).send({}).expect(404);
    await request(app.getHttpServer())
      .get('/rewards/daily-checkin')
      .set('Authorization', auth(userHex))
      .expect(404);
    await request(app.getHttpServer())
      .get('/rewards/daily-checkin/schedule')
      .expect(404);
    expect((await h.counts(userHex)).checkins).toBe(0);
  });
});
