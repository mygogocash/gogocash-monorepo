import 'reflect-metadata';
import {
  Body,
  Controller,
  INestApplication,
  Post,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request, { type Response } from 'supertest';
import { TelegramAuthDto, FirebaseIdTokenDto } from '../auth/dto/auth.dto';
import { DiscoverReorderDto } from '../admin/discover/discover.dto';
import { CreateWithdrawDto } from '../withdraw/dto/create-withdraw.dto';
import {
  ResolveCashbackRequestDto,
  WalletAdjustDto,
} from '../admin/wallets/dto/wallet.dto';
import { AdminCreatePointDto } from '../point/dto/create-point.dto';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from './validation-pipe.options';

/**
 * Integration test for the GLOBAL ValidationPipe wired in main.ts (#46 / V-1).
 *
 * Unit tests call controllers directly and bypass the pipe, so they cannot
 * prove a real request is validated/accepted. This boots a real Nest app with
 * the EXACT pipe config from main.ts and exercises it over HTTP.
 */

@Controller('pipe-test')
class PipeTestController {
  @Post('withdraw')
  withdraw(@Body() dto: CreateWithdrawDto) {
    return { ok: true, dto };
  }

  @Post('telegram')
  telegram(@Body() dto: TelegramAuthDto) {
    return { ok: true, dto };
  }

  @Post('firebase-token')
  firebaseToken(@Body() dto: FirebaseIdTokenDto) {
    return { ok: true, dto };
  }

  @Post('discover-reorder')
  discoverReorder(@Body() dto: DiscoverReorderDto) {
    return { ok: true, dto };
  }

  @Post('wallet-adjust')
  walletAdjust(@Body() dto: WalletAdjustDto) {
    return { ok: true, dto };
  }

  @Post('cashback-request')
  cashbackRequest(@Body() dto: ResolveCashbackRequestDto) {
    return { ok: true, dto };
  }

  @Post('admin-create-point')
  adminCreatePoint(@Body() dto: AdminCreatePointDto) {
    return { ok: true, dto };
  }
}

describe('global ValidationPipe wiring (#46 whitelist)', () => {
  let app: INestApplication;
  const originalNodeEnv = process.env.NODE_ENV;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [PipeTestController],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    if (app) await app.close();
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    jest.restoreAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  const expectStatus = async (
    pending: PromiseLike<Response>,
    status: number,
  ) => {
    const response = await pending;
    if (response.status !== status) {
      throw new Error(
        `expected HTTP ${status}, received ${response.status}: ${JSON.stringify(response.body)}`,
      );
    }
  };

  it('accepts a valid withdraw body', () =>
    request(app.getHttpServer())
      .post('/pipe-test/withdraw')
      .send({ amount_net: 10, currency: 'USD' })
      .expect(201));

  it('rejects a negative amount_net with 400 (decorators enforced)', () =>
    expectStatus(
      request(app.getHttpServer())
        .post('/pipe-test/withdraw')
        .send({ amount_net: -5, currency: 'USD' }),
      400,
    ));

  it('rejects an unsupported currency with 400', async () => {
    const response = await request(app.getHttpServer())
      .post('/pipe-test/withdraw')
      .send({ amount_net: 10, currency: 'EUR' });
    expect({ status: response.status, body: response.body }).toMatchObject({
      status: 400,
    });
  });

  it('rejects unknown withdraw fields with 400 (whitelist + forbidNonWhitelisted)', () =>
    expectStatus(
      request(app.getHttpServer())
        .post('/pipe-test/withdraw')
        .send({ amount_net: 10, currency: 'USD', evil: true }),
      400,
    ));

  /**
   * #810 follow-up. `mycashback_id` was a dead field on CreateWithdrawDto whose
   * only consumer had been commented out, and it shared its exact name with
   * `withdraws.mycashback_id` — the column that authorises a MyCashback
   * deduction and is written server-side from the user's persisted link. Now
   * that the DTO no longer declares it, the pipe rejects it like any other
   * unknown field. This test is the guard: re-adding the field would flip this
   * back to 201 and hand a client a name-collision foothold on money.
   */
  it('rejects a withdraw body carrying mycashback_id with 400 (the field is gone from the DTO)', () =>
    expectStatus(
      request(app.getHttpServer())
        .post('/pipe-test/withdraw')
        .send({
          amount_net: 10,
          currency: 'USD',
          mycashback_id: ['68a1f0c2b3d4e5f6a7b8c9d0'],
        }),
      400,
    ));

  it('accepts a canonical wallet adjustment and trims its reason', () =>
    request(app.getHttpServer())
      .post('/pipe-test/wallet-adjust')
      .send({ type: 'credit', amount: 25, currency: 'thb', reason: ' Reward ' })
      .expect(201)
      .expect(({ body }) => {
        expect(body.dto).toEqual({
          type: 'credit',
          amount: 25,
          currency: 'THB',
          reason: 'Reward',
        });
      }));

  it('accepts a compensation body that names its order (#3114)', () =>
    request(app.getHttpServer())
      .post('/pipe-test/wallet-adjust')
      .send({
        type: 'credit',
        amount: 50,
        currency: 'THB',
        reason: 'Order not tracked',
        reward_kind: 'compensation',
        order_partner: 'involve',
        order_shop_offer_id: 4648,
        order_number: 'LZ2410ABC123',
      })
      .expect(201));

  it('accepts a compensation body marked not for an order, with its ticket (#4179)', () =>
    request(app.getHttpServer())
      .post('/pipe-test/wallet-adjust')
      .send({
        type: 'credit',
        amount: 50,
        currency: 'THB',
        reason: 'Payout was three days late',
        reward_kind: 'compensation',
        reference: 'CS-2041',
        not_for_order: true,
      })
      .expect(201)
      .expect(({ body }) => {
        expect(body.dto).toMatchObject({ not_for_order: true });
      }));

  it.each(['true', 'false', 1])(
    'rejects the not-for-an-order mark sent as %j: only a boolean (#4179)',
    (mark) =>
      expectStatus(
        request(app.getHttpServer()).post('/pipe-test/wallet-adjust').send({
          type: 'credit',
          amount: 50,
          currency: 'THB',
          reason: 'Payout was three days late',
          reward_kind: 'compensation',
          reference: 'CS-2041',
          not_for_order: mark,
        }),
        400,
      ),
  );

  it.each([
    {
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reason: 'Order not tracked',
      reward_kind: 'compensation',
      order_partner: 'shopee',
      order_shop_offer_id: 4648,
      order_number: 'LZ2410ABC123',
    },
    {
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reason: 'Order not tracked',
      reward_kind: 'compensation',
      order_partner: 'accesstrade',
      order_shop_offer_id: 4648,
      order_number: 'LZ2410ABC123',
    },
    {
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reason: 'Order not tracked',
      reward_kind: 'compensation',
      order_partner: 'optimise',
      order_shop_offer_id: 4648,
      order_number: 'LZ2410ABC123',
    },
    {
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reason: 'Order not tracked',
      reward_kind: 'compensation',
      order_partner: 'involve',
      order_shop_offer_id: '4648x',
      order_number: 'LZ2410ABC123',
    },
    {
      type: 'credit',
      amount: 50,
      currency: 'THB',
      reason: 'Order not tracked',
      reward_kind: 'compensation',
      order_partner: 'involve',
      order_shop_offer_id: 4648,
      order_number: 'X'.repeat(65),
    },
  ])('rejects a compensation body with a bad order field %j', (body) =>
    expectStatus(
      request(app.getHttpServer()).post('/pipe-test/wallet-adjust').send(body),
      400,
    ),
  );

  it.each([
    { type: 'credit', amount: 0, currency: 'THB', reason: 'Reward' },
    { type: 'credit', amount: -1, currency: 'THB', reason: 'Reward' },
    { type: 'credit', amount: 25, currency: 'BTC', reason: 'Reward' },
    { type: 'credit', amount: 25, currency: 'THB', reason: '   ' },
    {
      type: 'credit',
      amount: 25,
      currency: 'THB',
      reason: 'Reward',
      adminId: 'spoofed-admin',
    },
  ])('rejects unsafe wallet adjustment body %j', (body) =>
    expectStatus(
      request(app.getHttpServer()).post('/pipe-test/wallet-adjust').send(body),
      400,
    ),
  );

  it('accepts the exact cashback decision bodies both clients send', async () => {
    await request(app.getHttpServer())
      .post('/pipe-test/cashback-request')
      .send({ action: 'approve' })
      .expect(201);
    await request(app.getHttpServer())
      .post('/pipe-test/cashback-request')
      .send({ action: 'reject', reason: 'duplicate of ticket 88' })
      .expect(201);
  });

  it.each([
    {},
    { action: 'paid' },
    // No case/whitespace tolerance: both clients send a typed literal.
    { action: 'APPROVE' },
    { action: 'approve ' },
    // A target status must not be nameable — approve means exactly
    // pending -> approved on an Extra cashback row and nothing else.
    { action: 'approve', conversion_status: 'approved' },
    { action: 'approve', offer_name: 'Starbucks TH' },
    { action: 'approve', payout: 999_999 },
    { action: 'reject', reason: 'x'.repeat(501) },
  ])('rejects unsafe cashback decision body %j', (body) =>
    expectStatus(
      request(app.getHttpServer())
        .post('/pipe-test/cashback-request')
        .send(body),
      400,
    ),
  );

  it('accepts the exact points grant body both clients send', () =>
    request(app.getHttpServer())
      .post('/pipe-test/admin-create-point')
      .send({ point_name: 'Loyalty top-up', point_amount: 500, user: 'a@b.co' })
      .expect(201));

  it.each([
    {},
    { point_name: 'Loyalty top-up', point_amount: 500 },
    { point_name: '', point_amount: 500, user: 'a@b.co' },
    // Points are whole units; the balance aggregation has no rounding stage.
    { point_name: 'Loyalty top-up', point_amount: 12.5, user: 'a@b.co' },
    { point_name: 'Loyalty top-up', point_amount: 0, user: 'a@b.co' },
    { point_name: 'Loyalty top-up', point_amount: -500, user: 'a@b.co' },
    { point_name: 'Loyalty top-up', point_amount: 10_000_001, user: 'a@b.co' },
    // Neither the ledger type nor the action is client-selectable: 'remove'
    // would be a clawback, and a chosen action could forge a referral payout.
    {
      point_name: 'Loyalty top-up',
      point_amount: 500,
      user: 'a@b.co',
      type: 'remove',
    },
    {
      point_name: 'Loyalty top-up',
      point_amount: 500,
      user: 'a@b.co',
      action: 'referral',
    },
  ])('rejects unsafe points grant body %j', (body) =>
    expectStatus(
      request(app.getHttpServer())
        .post('/pipe-test/admin-create-point')
        .send(body),
      400,
    ),
  );

  it('accepts a valid TelegramAuthDto body', () =>
    request(app.getHttpServer())
      .post('/pipe-test/telegram')
      .send({
        id: 12345,
        first_name: 'Ada',
        auth_date: 1_700_000_000,
        hash: 'abc123',
      })
      .expect(201));

  it('rejects TelegramAuthDto bodies with unknown fields', () =>
    expectStatus(
      request(app.getHttpServer()).post('/pipe-test/telegram').send({
        id: 12345,
        first_name: 'Ada',
        auth_date: 1_700_000_000,
        hash: 'abc123',
        injected: 'nope',
      }),
      400,
    ));

  it.each(['email', 'country'])(
    'rejects unsigned TelegramAuthDto metadata field %s',
    (field) =>
      expectStatus(
        request(app.getHttpServer())
          .post('/pipe-test/telegram')
          .send({
            id: 12345,
            first_name: 'Ada',
            auth_date: 1_700_000_000,
            hash: 'abc123',
            [field]: 'untrusted-app-metadata',
          }),
        400,
      ),
  );

  it('accepts TelegramAuthDto sibling referral_id without putting it in the HMAC', () =>
    request(app.getHttpServer())
      .post('/pipe-test/telegram')
      .send({
        id: 12345,
        first_name: 'Ada',
        auth_date: 1_700_000_000,
        hash: 'abc123',
        referral_id: 'K7M2QX',
      })
      .expect(201));

  it('rejects TelegramAuthDto bodies missing required fields', () =>
    expectStatus(
      request(app.getHttpServer())
        .post('/pipe-test/telegram')
        .send({ first_name: 'Ada' }),
      400,
    ));

  it('accepts FirebaseIdTokenDto and rejects unknown fields', async () => {
    const accepted = await request(app.getHttpServer())
      .post('/pipe-test/firebase-token')
      .send({ idToken: 'tok' });
    if (accepted.status !== 201) {
      throw new Error(
        `expected Firebase HTTP 201, received ${accepted.status}: ${JSON.stringify(accepted.body)}`,
      );
    }
    await request(app.getHttpServer())
      .post('/pipe-test/firebase-token')
      .send({ idToken: 'tok', evil: true })
      .expect(400);
  });

  it('accepts DiscoverReorderDto and rejects empty order', async () => {
    await request(app.getHttpServer())
      .post('/pipe-test/discover-reorder')
      .send({ order: ['a', 'b'] })
      .expect(201);
    await request(app.getHttpServer())
      .post('/pipe-test/discover-reorder')
      .send({ order: [] })
      .expect(400);
  });
});
