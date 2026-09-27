import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Agent } from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  INestApplication,
  Logger,
  UnauthorizedException,
  ValidationPipe,
  type ExecutionContext,
} from '@nestjs/common';
import { JwtModule, JwtService } from '@nestjs/jwt';
import {
  MongooseModule,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Connection, Model } from 'mongoose';
import { Types } from 'mongoose';
import request from 'supertest';

import { AdminActivityService } from '../src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from '../src/admin/jwt-auth-admin.guard';
import { RolesGuard } from '../src/admin/roles.guard';
import { AdminScopeModule } from '../src/admin/scope/admin-scope.module';
import { AdminScopeService } from '../src/admin/scope/admin-scope.service';
import { FirebaseAuthGuard } from '../src/auth/firebase-auth.guard';
import { MongoRateLimitHitStore } from '../src/auth/mongo-rate-limit.store';
import { RateLimitGuard } from '../src/auth/rate-limit.guard';
import { setSharedRateLimitStore } from '../src/auth/rate-limit.store';
import { registerApiBodyParsers } from '../src/common/register-api-body-parsers';
import { SanitisedExceptionFilter } from '../src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../src/common/validation-pipe.options';
import { TermsAcceptanceGuard } from '../src/legal-documents/terms-acceptance.guard';
import { CampaignUpdatesController } from '../src/notification-campaign/campaign-updates.controller';
import { CampaignUpdatesService } from '../src/notification-campaign/campaign-updates.service';
import {
  CampaignInboxCursor,
  CampaignInboxCursorSchema,
} from '../src/notification-campaign/schemas/campaign-inbox-cursor.schema';
import {
  CampaignInboxItem,
  CampaignInboxItemSchema,
} from '../src/notification-campaign/schemas/campaign-inbox-item.schema';
import {
  NotificationCampaignDoc,
  NotificationCampaignSchema,
} from '../src/notification-campaign/schemas/notification-campaign.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from '../src/offer/schemas/missing-order.schema';
import { AdminSupportInboxController } from '../src/support-inbox/admin-support-inbox.controller';
import type { SendMemberSupportMessageDto } from '../src/support-inbox/dto/support-chat-send.dto';
import {
  SupportMessage,
  SupportMessageSchema,
  type SupportMessageDocument,
} from '../src/support-inbox/schemas/support-message.schema';
import {
  SupportThread,
  SupportThreadSchema,
  type SupportThreadDocument,
} from '../src/support-inbox/schemas/support-thread.schema';
import { SupportChatContextService } from '../src/support-inbox/support-chat-context.service';
import { SupportChatController } from '../src/support-inbox/support-chat.controller';
import { SupportChatService } from '../src/support-inbox/support-chat.service';
import { readSupportHours } from '../src/support-inbox/support-hours';
import { SupportInboxService } from '../src/support-inbox/support-inbox.service';
import type { SupportHttpPost } from '../src/support-inbox/support-provider-client';
import { SupportRetentionCron } from '../src/support-inbox/support-retention.cron';
import {
  SupportRetentionDisabledError,
  SupportRetentionService,
} from '../src/support-inbox/support-retention.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../src/test-support/local-mongo-uri';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from '../src/withdraw/schemas/conversion.schema';
import {
  Withdraw,
  WithdrawSchema,
} from '../src/withdraw/schemas/withdraw.schema';

/**
 * Deep stress of the in-app support chat, the admin Customer Inbox, the LINE
 * reply-ack, the "GoGoCash updates" feed and the support retention sweep
 * against a REAL replica set — through the real controllers, guards, global
 * validation pipe, exception filter and Mongo-backed rate limiter.
 *
 * Only identity is stubbed: the Firebase guard reads the verified subject
 * from an `x-test-sub` header (the admin side uses real signed admin JWTs
 * and the real AuthAdminGuard + RolesGuard). Nothing here calls LINE:
 * the reply-ack is driven through the service with a recording `post`.
 *
 * Runs only when MONGO_URI is a loopback mongodb:// URI, e.g.
 *   MONGO_URI='mongodb://127.0.0.1:27017/stress_c1?replicaSet=rs0' \
 *     npm run test:e2e -w gogocash-api -- support-chat-stress
 * Any other host (a hosted or shared database) skips the suite. The database
 * named in the URI is never touched: each run writes to its own fresh
 * database and drops only that database when it finishes.
 */
const LOCAL_MONGO_URI = optionalLocalMongoUri(process.env.MONGO_URI);
const suite = LOCAL_MONGO_URI ? describe : describe.skip;
const MONGO_URI = LOCAL_MONGO_URI
  ? localMongoDatabaseUri(
      LOCAL_MONGO_URI,
      `support_chat_stress_${process.pid}_${Date.now()}`,
    )
  : '';

const ENV_KEYS = [
  'SUPPORT_CHAT_ENABLED',
  'CAMPAIGN_INBOX_ENABLED',
  'JWT_ADMIN_SECRET',
  'LINE_MESSAGING_CHANNEL_SECRET',
  'LINE_MESSAGING_CHANNEL_TOKEN',
  'LINE_REPLY_ACK_ENABLED',
  'SUPPORT_HOURS_JSON',
  'SUPPORT_RETENTION_SWEEP_ENABLED',
  'E2E_DISABLE_RATE_LIMIT',
  'CF_EDGE_SECRET',
  'CRON_ENABLED',
] as const;

const DAY_MS = 24 * 60 * 60 * 1000;
const VISIBLE: { delivery_state: { $nin: Array<'pending' | 'failed'> } } = {
  delivery_state: { $nin: ['pending', 'failed'] },
};

type Stage = { stage?: string; [key: string]: unknown };

/** Every `stage` name anywhere in an explain tree (classic or SBE layout). */
function planStages(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const child of node) planStages(child, out);
    return out;
  }
  if (node && typeof node === 'object') {
    const rec = node as Stage;
    if (typeof rec.stage === 'string') out.push(rec.stage);
    for (const [key, value] of Object.entries(rec)) {
      // Rejected plans are candidates the planner did NOT pick.
      if (key === 'rejectedPlans') continue;
      planStages(value, out);
    }
  }
  return out;
}

/**
 * Stages of every winning plan in an explain — a find, or each query-layer
 * plan of an aggregate (including a `$unionWith` sub-pipeline).
 */
function winningStages(explain: unknown): string[] {
  const plans: unknown[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (!node || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(
      node as Record<string, unknown>,
    )) {
      if (key === 'rejectedPlans') continue;
      if (key === 'winningPlan') plans.push(value);
      else visit(value);
    }
  };
  visit(explain);
  return plans.length > 0
    ? plans.flatMap((plan) => planStages(plan))
    : planStages(explain);
}

function text(body: string, id: string = randomUUID()) {
  return {
    client_message_id: id,
    kind: 'text',
    body,
  } as unknown as SendMemberSupportMessageDto;
}

function lineSignature(secret: string, rawBody: Buffer): string {
  return createHmac('sha256', secret).update(rawBody).digest('base64');
}

suite('support chat — real Mongo stress', () => {
  jest.setTimeout(180_000);

  const savedEnv: Record<string, string | undefined> = {};
  let moduleRef: TestingModule;
  let app: INestApplication;
  let connection: Connection;
  let threads: Model<SupportThreadDocument>;
  let messages: Model<SupportMessageDocument>;
  let activity: Model<AdminActivityEvent>;
  let chat: SupportChatService;
  let inbox: SupportInboxService;
  let retention: SupportRetentionService;
  let retentionCron: SupportRetentionCron;
  let updates: CampaignUpdatesService;
  let ipSeq = 0;
  // One listening server and a bounded socket pool: 200 "parallel" requests
  // stay in flight together without overrunning the OS accept backlog
  // (which resets connections past ~128 on macOS).
  let baseUrl: string;
  const agent = new Agent({ keepAlive: false, maxSockets: 64 });
  const http = () => request(baseUrl);

  /** A distinct client IP per caller so the per-client ceiling never couples tests. */
  function nextIp(): string {
    ipSeq += 1;
    return `10.${(ipSeq >> 16) & 255}.${(ipSeq >> 8) & 255}.${ipSeq & 255}`;
  }

  async function newMember(
    fields: Record<string, unknown> = {},
  ): Promise<string> {
    const _id = new Types.ObjectId();
    await connection.collection('users').insertOne({
      _id,
      id_firebase: `e2e-${_id.toHexString()}`,
      market: 'TH',
      locale: 'en',
      ...fields,
    });
    return _id.toHexString();
  }

  function asMember(sub: string, ip: string = nextIp()) {
    return {
      get: (path: string) =>
        http()
          .get(path)
          .agent(agent)
          .set('x-test-sub', sub)
          .set('x-forwarded-for', ip),
      post: (path: string, body?: unknown) =>
        http()
          .post(path)
          .agent(agent)
          .set('x-test-sub', sub)
          .set('x-forwarded-for', ip)
          .send(body as object),
    };
  }

  /** A new member per request: the per-member limiter must not mask a 4xx. */
  async function freshMember() {
    const sub = await newMember();
    return { sub, as: asMember(sub) };
  }

  async function newAdmin(
    role: string,
    scope?: Record<string, unknown>,
  ): Promise<{ id: string; token: string }> {
    const _id = new Types.ObjectId();
    await connection.collection('useradmins').insertOne({
      _id,
      username: `e2e-${role}-${_id.toHexString().slice(-6)}`,
      email: `${_id.toHexString()}@e2e.invalid`,
      role,
      session_version: 0,
      ...(scope ? { scope } : {}),
    });
    const token = new JwtService().sign(
      {
        sub: _id.toHexString(),
        typ: 'admin_access',
        session_channel: 'web',
        session_version: 0,
      },
      { secret: process.env.JWT_ADMIN_SECRET, expiresIn: '15m' },
    );
    return { id: _id.toHexString(), token };
  }

  function asAdmin(token: string | null, ip: string = nextIp()) {
    const auth = (req: request.Test) =>
      token ? req.set('Authorization', `Bearer ${token}`) : req;
    return {
      get: (path: string) =>
        auth(http().get(path).agent(agent)).set('x-forwarded-for', ip),
      post: (path: string, body?: unknown) =>
        auth(http().post(path).agent(agent))
          .set('x-forwarded-for', ip)
          .send((body ?? {}) as object),
    };
  }

  async function memberThread(userId: string) {
    return threads
      .findOne({ channel: 'in_app', channel_user_id: userId })
      .lean();
  }

  beforeAll(async () => {
    // Hundreds of expected 4xx/429 lines would each go through Jest's
    // buffered console with a stack trace; the assertions are the evidence.
    Logger.overrideLogger(false);
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    for (const key of ENV_KEYS) delete process.env[key];
    process.env.SUPPORT_CHAT_ENABLED = '1';
    process.env.CAMPAIGN_INBOX_ENABLED = '1';
    // Throwaway values generated for this run only.
    process.env.JWT_ADMIN_SECRET = randomBytes(32).toString('hex');
    process.env.LINE_MESSAGING_CHANNEL_SECRET = randomBytes(16).toString('hex');
    process.env.LINE_MESSAGING_CHANNEL_TOKEN = 'e2e-line-token';

    const firebaseStub = {
      canActivate: (ctx: ExecutionContext) => {
        const req = ctx.switchToHttp().getRequest();
        const sub = req.headers['x-test-sub'];
        if (typeof sub !== 'string' || !sub) {
          throw new UnauthorizedException('token not found');
        }
        req.user = { sub };
        return true;
      },
    };

    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(MONGO_URI),
        JwtModule.register({}),
        AdminScopeModule,
        MongooseModule.forFeature([
          { name: SupportThread.name, schema: SupportThreadSchema },
          { name: SupportMessage.name, schema: SupportMessageSchema },
          { name: User.name, schema: UserSchema },
          { name: Conversion.name, schema: ConversionSchema },
          { name: MissionOrder.name, schema: MissionOrderSchema },
          { name: Withdraw.name, schema: WithdrawSchema },
          { name: CampaignInboxItem.name, schema: CampaignInboxItemSchema },
          { name: CampaignInboxCursor.name, schema: CampaignInboxCursorSchema },
          {
            name: NotificationCampaignDoc.name,
            schema: NotificationCampaignSchema,
          },
          { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
        ]),
      ],
      controllers: [
        SupportChatController,
        AdminSupportInboxController,
        CampaignUpdatesController,
      ],
      providers: [
        SupportInboxService,
        SupportChatService,
        SupportChatContextService,
        SupportRetentionService,
        SupportRetentionCron,
        CampaignUpdatesService,
        AdminActivityService,
        AuthAdminGuard,
        RolesGuard,
        RateLimitGuard,
      ],
    })
      .overrideGuard(FirebaseAuthGuard)
      .useValue(firebaseStub)
      .overrideGuard(TermsAcceptanceGuard)
      .useValue({ canActivate: () => true })
      .compile();
    // Taken before init/listen, so afterAll drops this run's database even
    // when either of them throws.
    connection = moduleRef.get<Connection>(getConnectionToken());

    app = moduleRef.createNestApplication<NestExpressApplication>({
      rawBody: true,
      logger: false,
    });
    registerApiBodyParsers(app as NestExpressApplication);
    app.useGlobalFilters(new SanitisedExceptionFilter());
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
    await app.listen(0, '127.0.0.1');
    // Init re-registers the app logger; keep the expected 4xx/429 lines quiet.
    Logger.overrideLogger(false);
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;

    // Production shares one budget across replicas through Mongo (#2068).
    setSharedRateLimitStore(new MongoRateLimitHitStore(connection));

    threads = moduleRef.get(getModelToken(SupportThread.name));
    messages = moduleRef.get(getModelToken(SupportMessage.name));
    activity = moduleRef.get(getModelToken(AdminActivityEvent.name));
    chat = moduleRef.get(SupportChatService);
    inbox = moduleRef.get(SupportInboxService);
    retention = moduleRef.get(SupportRetentionService);
    retentionCron = moduleRef.get(SupportRetentionCron);
    updates = moduleRef.get(CampaignUpdatesService);

    await inbox.requireSupportStorageReady();
    await updates.ensureIndexes();
  });

  afterAll(async () => {
    setSharedRateLimitStore(undefined);
    // Only this run's own database (see MONGO_URI above). The connection is
    // taken right after compile, so this also runs when init/listen threw.
    const runDb =
      connection ?? moduleRef?.get<Connection>(getConnectionToken());
    // Each model builds its indexes in the background from compile on; a
    // build still in flight would re-create the database after the drop.
    await Promise.allSettled(
      Object.values(runDb?.models ?? {}).map((model) => model.init()),
    );
    await runDb?.db?.dropDatabase().catch(() => undefined);
    agent.destroy();
    await app?.close();
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  /* ======================================================================== */
  /* Flag + authn                                                             */
  /* ======================================================================== */

  describe('flag off / fail closed', () => {
    it('answers 404 SUPPORT_CHAT_DISABLED on every member route and writes nothing', async () => {
      const userId = await newMember();
      const me = asMember(userId);
      try {
        for (const value of [undefined, '0', 'true', ' 1 ', '1 ']) {
          if (value === undefined) delete process.env.SUPPORT_CHAT_ENABLED;
          else process.env.SUPPORT_CHAT_ENABLED = value;
          const responses = await Promise.all([
            me.get('/support/chat'),
            me.get('/support/chat/messages'),
            me.post('/support/chat/messages', text('hello')),
            me.post('/support/chat/read', { through: 'MTox' }),
          ]);
          for (const res of responses) {
            expect(res.status).toBe(404);
            // The app hides the Support row on this exact code.
            expect(res.body.code).toBe('SUPPORT_CHAT_DISABLED');
          }
        }
      } finally {
        process.env.SUPPORT_CHAT_ENABLED = '1';
      }
      expect(await threads.countDocuments({ channel_user_id: userId })).toBe(0);
    });

    it('refuses a missing or malformed subject with 401, never another identity', async () => {
      const noAuth = await http().get('/support/chat');
      expect(noAuth.status).toBe(401);
      for (const sub of ['not-an-id', `${'a'.repeat(23)}`, '{"$gt":""}', ' ']) {
        const res = await asMember(sub).get('/support/chat');
        expect(res.status).toBe(401);
      }
    });
  });

  /* ======================================================================== */
  /* IDOR                                                                     */
  /* ======================================================================== */

  describe('IDOR: member A and member B', () => {
    it('B can never read, page, mark-read or replay into A’s thread', async () => {
      const a = await newMember();
      const b = await newMember();
      const asA = asMember(a);
      const asB = asMember(b);
      const clientId = randomUUID();

      const sent = await asA.post(
        '/support/chat/messages',
        text('A secret', clientId),
      );
      expect(sent.status).toBe(201);
      const aThread = await memberThread(a);
      const aPage = await asA.get('/support/chat/messages');
      expect(aPage.status).toBe(200);
      const aLatest = aPage.body.latest as string;
      expect(aPage.body.items.map((m: { body?: string }) => m.body)).toContain(
        'A secret',
      );

      // B sees no thread and no messages — not A's.
      const bHome = await asB.get('/support/chat');
      expect(bHome.status).toBe(200);
      expect(bHome.body.thread).toBeNull();
      const bPage = await asB.get(`/support/chat/messages?before=${aLatest}`);
      expect(bPage.status).toBe(200);
      expect(bPage.body.items).toEqual([]);
      const bAfter = await asB.get(
        `/support/chat/messages?after=${encodeUtf8Cursor(0, String(aThread._id))}`,
      );
      expect(bAfter.body.items).toEqual([]);

      // B marking read through A's cursor never touches A's thread.
      const beforeRead = await memberThread(a);
      const read = await asB.post('/support/chat/read', { through: aLatest });
      expect(read.status).toBe(204);
      expect((await memberThread(a)).member_last_read_at).toEqual(
        beforeRead.member_last_read_at,
      );

      // B reusing A's client_message_id is B's own new message, not A's replay.
      const bSend = await asB.post(
        '/support/chat/messages',
        text('B text', clientId),
      );
      expect(bSend.status).toBe(201);
      const bThread = await memberThread(b);
      expect(String(bThread._id)).not.toBe(String(aThread._id));
      expect(
        await messages.countDocuments({
          thread_id: aThread._id,
          direction: 'inbound',
        }),
      ).toBe(1);
      const bOwn = await asB.get('/support/chat/messages');
      expect(
        bOwn.body.items.map((m: { body?: string }) => m.body),
      ).not.toContain('A secret');

      // A thread id or user id in the query or body is refused outright.
      const smuggleQuery = await asB.get(
        `/support/chat/messages?thread_id=${String(aThread._id)}`,
      );
      expect(smuggleQuery.status).toBe(400);
      const smuggleBody = await asB.post('/support/chat/messages', {
        ...text('x'),
        thread_id: String(aThread._id),
        user_id: a,
      });
      expect(smuggleBody.status).toBe(400);
    });

    it('B cannot attach A’s withdrawal as a context card (404, nothing written)', async () => {
      const a = await newMember();
      const b = await newMember();
      const withdrawals = moduleRef.get<Model<Withdraw>>(
        getModelToken(Withdraw.name),
      );
      const wid = new Types.ObjectId();
      await withdrawals.collection.insertOne({
        _id: wid,
        user_id: new Types.ObjectId(a),
        status: 'pending',
        currency: 'THB',
        createdAt: new Date(),
      });
      const res = await asMember(b).post('/support/chat/messages', {
        client_message_id: randomUUID(),
        kind: 'context',
        context: { type: 'withdrawal', ref_id: String(wid) },
      });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('CONTEXT_NOT_FOUND');
      expect(await memberThread(b)).toBeNull();
      // A can.
      const own = await asMember(a).post('/support/chat/messages', {
        client_message_id: randomUUID(),
        kind: 'context',
        context: { type: 'withdrawal', ref_id: String(wid) },
      });
      expect(own.status).toBe(201);
      expect(own.body.message.context.snapshot.source_status).toBe('pending');
    });
  });

  /* ======================================================================== */
  /* Input validation                                                         */
  /* ======================================================================== */

  describe('invalid and malicious input', () => {
    it('refuses NoSQL operators, unknown fields, wrong types and oversized bodies with 4xx, never 500', async () => {
      const userId = await newMember();
      const me = asMember(userId);
      const bad: unknown[] = [
        { client_message_id: randomUUID(), kind: 'text', body: { $gt: '' } },
        { client_message_id: { $ne: null }, kind: 'text', body: 'x' },
        { client_message_id: randomUUID(), kind: { $in: ['text'] }, body: 'x' },
        { client_message_id: randomUUID(), kind: 'text', body: ['a', 'b'] },
        { client_message_id: 'not-a-uuid', kind: 'text', body: 'x' },
        { client_message_id: randomUUID(), kind: 'staff', body: 'x' },
        {
          client_message_id: randomUUID(),
          kind: 'text',
          body: 'x',
          $where: '1',
        },
        {
          client_message_id: randomUUID(),
          kind: 'text',
          body: 'x',
          admin: true,
        },
        {
          client_message_id: randomUUID(),
          kind: 'context',
          context: { type: 'withdrawal', ref_id: { $gt: '' } },
        },
        {
          client_message_id: randomUUID(),
          kind: 'topic',
          topic: 'coupon',
          body: 'kind mismatch',
        },
        {
          client_message_id: randomUUID(),
          kind: 'text',
          body: 'x'.repeat(8001),
        },
      ];
      const probes: string[] = [userId];
      for (const body of bad) {
        const caller = await freshMember();
        probes.push(caller.sub);
        const res = await caller.as.post('/support/chat/messages', body);
        expect(res.status).toBe(400);
      }
      const images = await me.post('/support/chat/messages', {
        ...text('x'),
        attachment_ids: ['abc'],
      });
      expect(images.status).toBe(404);
      expect(images.body.code).toBe('ATTACHMENTS_DISABLED');

      // Over the 256kb JSON parser limit: 413, not a 500.
      const huge = await me.post('/support/chat/messages', {
        ...text('x'),
        pad: 'y'.repeat(300 * 1024),
      });
      expect(huge.status).toBe(413);
      // A malformed JSON body: 400 from the parser, not a 500.
      const broken = await http()
        .post('/support/chat/messages')
        .agent(agent)
        .set('x-test-sub', userId)
        .set('x-forwarded-for', nextIp())
        .set('Content-Type', 'application/json')
        .send('{"client_message_id": "x", "kind": "text", "body": ');
      expect(broken.status).toBe(400);
      expect(JSON.stringify(broken.body)).not.toContain('client_message_id');
      // body-parser's own message would quote the start of the body
      // ("Unexpected token 's', "secret-tok"... is not valid JSON"): the
      // client gets fixed text per status instead.
      const quoted = await http()
        .post('/support/chat/messages')
        .agent(agent)
        .set('x-test-sub', userId)
        .set('x-forwarded-for', nextIp())
        .set('Content-Type', 'application/json')
        .send('secret-token');
      expect(quoted.status).toBe(400);
      expect(quoted.body.message).toBe('Malformed request body.');
      expect(JSON.stringify(quoted.body)).not.toContain('secret');
      expect(huge.body.message).toBe('Request body too large.');
      expect(JSON.stringify(huge.body)).not.toContain('yyyy');

      for (const query of [
        'before[$gt]=',
        'after[$ne]=x',
        'limit=0',
        'limit=51',
        'limit=abc',
        'limit=-1',
        'before=%24%7B',
        `before=${Buffer.from('1:zz').toString('base64url')}`,
        `before=${encodeUtf8Cursor(1, 'a'.repeat(24))}&after=${encodeUtf8Cursor(1, 'a'.repeat(24))}`,
        'locale=xx',
      ]) {
        const res = await me.get(`/support/chat/messages?${query}`);
        expect(res.status).toBe(400);
      }
      for (const through of [{ $gt: '' }, '', 'x'.repeat(300), '!!!']) {
        const res = await me.post('/support/chat/read', { through });
        expect(res.status).toBe(400);
      }
      // Nothing above created a thread.
      expect(
        await threads.countDocuments({
          channel: 'in_app',
          channel_user_id: { $in: probes },
        }),
      ).toBe(0);
    });

    it('enforces 1..2000 characters after normalisation and keeps Thai and emoji exactly', async () => {
      const post = async (body: string) =>
        (await freshMember()).as.post('/support/chat/messages', text(body));

      for (const empty of [
        '',
        '   ',
        '\n\n\t  ',
        '\u202e\u200f\u2066',
        '\u0000\u0007\u009f',
        '\r\n\u2028\u2029',
        // Invisible-only: zero-width space, word joiner, Hangul filler.
        '\u200b\u200b',
        '\u2060 \u200c',
        '\u3164',
      ]) {
        const res = await post(empty);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('MESSAGE_EMPTY');
      }

      const thai = 'สวัสดีครับ ยอดเงินคืนของผมหายไป ช่วยตรวจสอบหน่อยครับ 🙏';
      const okThai = await post(thai);
      expect(okThai.status).toBe(201);
      expect(okThai.body.message.body).toBe(thai.normalize('NFC'));

      // 2000 astral emoji = 2000 code points (4000 UTF-16 units): allowed.
      const emoji2000 = '😀'.repeat(2000);
      const ok = await post(emoji2000);
      expect(ok.status).toBe(201);
      const stored = await messages
        .findOne({ _id: new Types.ObjectId(ok.body.message.id) })
        .lean();
      expect(stored.body).toBe(emoji2000);

      const over = await post('😀'.repeat(2001));
      expect(over.status).toBe(400);
      expect(over.body.code).toBe('MESSAGE_TOO_LONG');

      // Exactly at the cap after stripping: 2000 chars wrapped in bidi marks.
      const wrapped = await post(`\u202e${'ก'.repeat(2000)}\u202c`);
      expect(wrapped.status).toBe(201);
      expect(wrapped.body.message.body).toBe('ก'.repeat(2000));

      // ZWJ sequences survive intact.
      const family = '👨\u200d👩\u200d👧\u200d👦 ขอบคุณ';
      const zwj = await post(family);
      expect(zwj.status).toBe(201);
      expect(zwj.body.message.body).toBe(family);
    });
  });

  /* ======================================================================== */
  /* Flood + idempotency                                                      */
  /* ======================================================================== */

  describe('message flood and duplicate delivery', () => {
    it('200 parallel posts from one member: exactly 10 accepted, the rest 429, zero 5xx', async () => {
      const userId = await newMember();
      const ip = nextIp();
      const responses = await Promise.all(
        Array.from({ length: 200 }, (_, i) =>
          asMember(userId, ip).post(
            '/support/chat/messages',
            text(`flood ${i}`),
          ),
        ),
      );
      const statuses = responses.map((res) => res.status);
      expect(statuses.filter((s) => s >= 500)).toEqual([]);
      expect(statuses.filter((s) => s === 201)).toHaveLength(10);
      expect(statuses.filter((s) => s === 429)).toHaveLength(190);
      for (const res of responses.filter((r) => r.status === 429)) {
        expect(res.body.code).toBe('RATE_LIMITED');
        expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      }
      const thread = await memberThread(userId);
      expect(
        await messages.countDocuments({
          thread_id: thread._id,
          direction: 'inbound',
        }),
      ).toBe(10);
      // One auto-ack for the whole burst.
      expect(
        await messages.countDocuments({
          thread_id: thread._id,
          system_code: 'ack',
        }),
      ).toBe(1);
    });

    it('interleaved: 20 members × 10 posts from one client IP hold the 30/min client ceiling', async () => {
      const ip = nextIp();
      const members = await Promise.all(
        Array.from({ length: 20 }, () => newMember()),
      );
      const responses = await Promise.all(
        members.flatMap((userId) =>
          Array.from({ length: 10 }, (_, i) =>
            asMember(userId, ip).post('/support/chat/messages', text(`m ${i}`)),
          ),
        ),
      );
      const statuses = responses.map((res) => res.status);
      expect(statuses.filter((s) => s >= 500)).toEqual([]);
      expect(statuses.filter((s) => s === 201)).toHaveLength(30);
      expect(statuses.filter((s) => s === 429)).toHaveLength(170);
      const ids = await threads
        .find({ channel: 'in_app', channel_user_id: { $in: members } })
        .select({ _id: 1 })
        .lean();
      expect(
        await messages.countDocuments({
          thread_id: { $in: ids.map((row) => row._id) },
          direction: 'inbound',
        }),
      ).toBe(30);
    });

    it('200 parallel replays of one client_message_id store one message and one ack (service level, no limiter)', async () => {
      const userId = await newMember();
      const dto = text('same message', randomUUID());
      const results = await Promise.allSettled(
        Array.from({ length: 200 }, () => chat.send(userId, dto)),
      );
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(rejected).toEqual([]);
      const fulfilled = results.map(
        (r) =>
          (
            r as PromiseFulfilledResult<{
              created: boolean;
              result: { message: { id: string } };
            }>
          ).value,
      );
      expect(fulfilled.filter((r) => r.created)).toHaveLength(1);
      expect(new Set(fulfilled.map((r) => r.result.message.id)).size).toBe(1);
      const thread = await memberThread(userId);
      expect(
        await messages.countDocuments({
          thread_id: thread._id,
          direction: 'inbound',
        }),
      ).toBe(1);
      expect(
        await messages.countDocuments({
          thread_id: thread._id,
          system_code: 'ack',
        }),
      ).toBe(1);
      expect(
        await threads.countDocuments({
          channel: 'in_app',
          channel_user_id: userId,
        }),
      ).toBe(1);

      // Same key, different payload: 409, never a second row.
      await expect(
        chat.send(userId, text('different', dto.client_message_id)),
      ).rejects.toMatchObject({ response: { code: 'IDEMPOTENCY_KEY_REUSED' } });
      // Upper-cased key is the same key.
      const upper = await chat.send(
        userId,
        text('same message', dto.client_message_id.toUpperCase()),
      );
      expect(upper.created).toBe(false);
    });

    it('200 parallel distinct first messages create one thread and exactly one auto-ack', async () => {
      const userId = await newMember();
      const results = await Promise.allSettled(
        Array.from({ length: 150 }, (_, i) =>
          chat.send(userId, text(`first ${i}`)),
        ),
      );
      expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
      expect(
        await threads.countDocuments({
          channel: 'in_app',
          channel_user_id: userId,
        }),
      ).toBe(1);
      const thread = await memberThread(userId);
      expect(thread.status).toBe('open');
      expect(
        await messages.countDocuments({
          thread_id: thread._id,
          direction: 'inbound',
        }),
      ).toBe(150);
      expect(
        await messages.countDocuments({
          thread_id: thread._id,
          system_code: 'ack',
        }),
      ).toBe(1);
    });

    it('holds the rolling 24h cap of 200 member messages exactly at the boundary', async () => {
      const userId = await newMember();
      await chat.send(userId, text('seed'));
      const thread = await memberThread(userId);
      const base = Date.now() - 60 * 60 * 1000;
      await messages.collection.insertMany(
        Array.from({ length: 194 }, (_, i) => ({
          thread_id: thread._id,
          channel: 'in_app',
          provider_message_id: `in_app:${userId}:${randomUUID()}`,
          direction: 'inbound',
          body: `old ${i}`,
          kind: 'text',
          createdAt: new Date(base + i),
          updatedAt: new Date(base + i),
        })),
      );
      // One just outside the window never counts.
      await messages.collection.insertOne({
        thread_id: thread._id,
        channel: 'in_app',
        provider_message_id: `in_app:${userId}:${randomUUID()}`,
        direction: 'inbound',
        body: 'yesterday',
        kind: 'text',
        createdAt: new Date(Date.now() - DAY_MS - 1_000),
        updatedAt: new Date(),
      });
      // 195 inside the window: exactly 5 more may land, then 429 RATE_LIMITED.
      for (let i = 0; i < 5; i += 1) {
        await expect(chat.send(userId, text(`ok ${i}`))).resolves.toMatchObject(
          {
            created: true,
          },
        );
      }
      await expect(
        chat.send(userId, text('one too many')),
      ).rejects.toMatchObject({
        status: 429,
        response: { code: 'RATE_LIMITED' },
      });
      // Over HTTP the same refusal is a 429 with its code, never a 500.
      const res = await asMember(userId).post(
        '/support/chat/messages',
        text('http'),
      );
      expect(res.status).toBe(429);
      expect(res.body.code).toBe('RATE_LIMITED');
      expect(
        await messages.countDocuments({
          thread_id: thread._id,
          direction: 'inbound',
          createdAt: { $gte: new Date(Date.now() - DAY_MS) },
        }),
      ).toBe(200);
    });
  });

  /* ======================================================================== */
  /* Ordering and cursor pagination                                           */
  /* ======================================================================== */

  describe('ordering and cursor pagination', () => {
    async function seedThreadWith(count: number, sameMsEvery = 3) {
      const userId = await newMember();
      await chat.send(userId, text('seed'));
      const thread = await memberThread(userId);
      const base = Date.now() - 10 * DAY_MS;
      const rows = Array.from({ length: count }, (_, i) => {
        const at = new Date(base + Math.floor(i / sameMsEvery));
        return {
          _id: new Types.ObjectId(),
          thread_id: thread._id,
          channel: 'in_app',
          provider_message_id: `e2e:${userId}:${i}`,
          direction: i % 2 ? 'outbound' : 'inbound',
          body: `row ${i}`,
          kind: 'text',
          createdAt: at,
          updatedAt: at,
        };
      });
      await messages.collection.insertMany(rows);
      return { userId, thread };
    }

    it('walks 1000 messages (with same-millisecond ties) backwards with no dupes or skips, inside a time budget', async () => {
      const { userId, thread } = await seedThreadWith(1000);
      const expected = (
        await messages
          .find({ thread_id: thread._id, ...VISIBLE })
          .sort({ createdAt: 1, _id: 1 })
          .select({ _id: 1 })
          .lean()
      ).map((row) => String(row._id));

      const timings: number[] = [];
      const timed = async <T>(run: () => Promise<T>): Promise<T> => {
        const started = Date.now();
        const out = await run();
        timings.push(Date.now() - started);
        return out;
      };
      const head = await timed(() =>
        chat.listMessages(userId, { limit: '50' }),
      );
      const walked = head.items.map((m) => m.id);
      let before = head.next_before;
      while (before) {
        const cursor = before;
        const page = await timed(() =>
          chat.listMessages(userId, { before: cursor, limit: '50' }),
        );
        walked.unshift(...page.items.map((m) => m.id));
        before = page.next_before;
        expect(timings.length).toBeLessThan(40);
      }

      expect(new Set(walked).size).toBe(walked.length);
      expect(walked).toEqual(expected);
      // 21 index-backed pages; the median is robust to a noisy shared host.
      expect(timings).toHaveLength(21);
      expect(median(timings)).toBeLessThan(250);
      expect(head.latest).not.toBeNull();
    });

    it('a backwards walk is stable while 100 newer messages arrive concurrently', async () => {
      const { userId, thread } = await seedThreadWith(400);
      const original = (
        await messages
          .find({ thread_id: thread._id, ...VISIBLE })
          .sort({ createdAt: 1, _id: 1 })
          .select({ _id: 1 })
          .lean()
      ).map((row) => String(row._id));
      const head = await chat.listMessages(userId, { limit: '25' });
      const walked = head.items.map((m) => m.id);
      const writers = Promise.all(
        Array.from({ length: 100 }, (_, i) =>
          chat.send(userId, text(`late ${i}`)),
        ),
      );
      let before = head.next_before;
      while (before) {
        const page = await chat.listMessages(userId, { before, limit: '25' });
        walked.unshift(...page.items.map((m) => m.id));
        before = page.next_before;
      }
      await writers;
      expect(new Set(walked).size).toBe(walked.length);
      expect(walked).toEqual(original);
    });

    it('an after-poll never skips a staff reply whose claim was still pending when a newer message was read', async () => {
      const userId = await newMember();
      await chat.send(userId, text('hello'));
      const thread = await memberThread(userId);
      const first = await chat.listMessages(userId, { limit: '50' });
      const seen = new Set(first.items.map((m) => m.id));
      let latest = first.latest;

      // Hold the real sendReply between its claim insert (pending, invisible
      // to the member) and markOutbound('sent').
      const svc = inbox as unknown as {
        markOutbound: (
          id: Types.ObjectId,
          state: 'sent' | 'failed',
          options?: { stampVisibleNow?: boolean },
        ) => Promise<void>;
      };
      const original = svc.markOutbound.bind(inbox);
      let claimed: () => void = () => undefined;
      const reached = new Promise<void>((resolve) => {
        claimed = resolve;
      });
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      svc.markOutbound = async (id, state, options) => {
        claimed();
        await gate;
        return original(id, state, options);
      };
      let replyId: string;
      try {
        const replying = inbox.sendReply(
          String(thread._id),
          'staff answer',
          { id: new Types.ObjectId().toHexString() },
          { clientRequestId: randomUUID() },
        );
        await reached;
        const pending = await messages
          .findOne({ thread_id: thread._id, body: 'staff answer' })
          .lean();
        expect(pending.delivery_state).toBe('pending');
        // The member writes again while the claim is in flight, and the app
        // polls that message before the reply is marked sent.
        await new Promise((resolve) => setTimeout(resolve, 5));
        await chat.send(userId, text('are you there?'));
        const mid = await chat.listMessages(userId, {
          after: latest,
          limit: '50',
        });
        mid.items.forEach((m) => seen.add(m.id));
        latest = mid.latest ?? latest;
        expect(seen.has(String(pending._id))).toBe(false);
        release();
        replyId = (await replying).messageId;
      } finally {
        release();
        svc.markOutbound = original;
      }

      for (let i = 0; i < 3; i += 1) {
        const next = await chat.listMessages(userId, {
          after: latest,
          limit: '50',
        });
        next.items.forEach((m) => seen.add(m.id));
        latest = next.latest ?? latest;
      }
      expect(seen.has(replyId)).toBe(true);
      // And it is unread until the member marks read through it.
      const home = await chat.home(userId);
      expect(home.thread.unread_count).toBeGreaterThanOrEqual(1);
    });

    it('an after-poll delivers a row that became visible after a newer one was read (commit order is not createdAt order)', async () => {
      const userId = await newMember();
      await chat.send(userId, text('hello'));
      const thread = await memberThread(userId);
      const head = await chat.listMessages(userId, { limit: '50' });
      const newestAt = Date.parse(head.items[head.items.length - 1].created_at);
      // A staff reply whose createdAt was taken 300ms before the newest row
      // the poll above already read, committing only now.
      const at = new Date(newestAt - 300);
      const late = await messages.collection.insertOne({
        thread_id: thread._id,
        channel: 'in_app',
        provider_message_id: `e2e-late:${userId}`,
        direction: 'outbound',
        body: 'late reply',
        kind: 'text',
        sent_by_admin_id: 'admin',
        delivery_state: 'sent',
        createdAt: at,
        updatedAt: at,
      });

      const next = await chat.listMessages(userId, {
        after: head.latest,
        limit: '50',
      });
      expect(next.items.map((m) => m.id)).toContain(String(late.insertedId));
      // The cursor never steps back to the late row.
      expect(next.latest).toBe(head.latest);
      // Once the thread moves on past the overlap, idle polls are empty.
      const reply = await inbox.sendReply(
        String(thread._id),
        'moving on',
        { id: new Types.ObjectId().toHexString() },
        { clientRequestId: randomUUID() },
      );
      await messages.updateOne(
        { _id: new Types.ObjectId(reply.messageId) },
        { $set: { createdAt: new Date(newestAt + 5_000) } },
        { overwriteImmutable: true },
      );
      const moved = await chat.listMessages(userId, {
        after: next.latest,
        limit: '50',
      });
      // The overlap behind the old cursor (the late row included) is
      // repeated, then the new reply; the cursor moves to the reply.
      const movedIds = moved.items.map((m) => m.id);
      expect(movedIds).toContain(String(late.insertedId));
      expect(movedIds[movedIds.length - 1]).toBe(reply.messageId);
      expect(moved.latest).not.toBe(next.latest);
      const idle = await chat.listMessages(userId, {
        after: moved.latest,
        limit: '50',
      });
      expect(idle.items).toEqual([]);
      expect(idle.latest).toBe(moved.latest);
    });

    it('40 staff replies and 40 member sends in parallel with a live poller: every visible row is delivered exactly once after the merge', async () => {
      const userId = await newMember();
      await chat.send(userId, text('start'));
      const thread = await memberThread(userId);
      const staff = { id: new Types.ObjectId().toHexString() };
      const head = await chat.listMessages(userId, { limit: '50' });
      // The app's timeline: one entry per message id, whatever the wire repeats.
      const timeline = new Map<string, string>();
      head.items.forEach((m) => timeline.set(m.id, m.created_at));
      let latest = head.latest;
      let polls = 0;
      const poll = async () => {
        const page = await chat.listMessages(userId, {
          after: latest,
          limit: '50',
        });
        page.items.forEach((m) => timeline.set(m.id, m.created_at));
        latest = page.latest ?? latest;
        polls += 1;
      };
      let writing = true;
      const poller = (async () => {
        while (writing) await poll();
      })();
      await Promise.all([
        ...Array.from({ length: 40 }, (_, i) =>
          inbox.sendReply(String(thread._id), `staff ${i}`, staff, {
            clientRequestId: randomUUID(),
          }),
        ),
        ...Array.from({ length: 40 }, (_, i) =>
          chat.send(userId, text(`member ${i}`)),
        ),
      ]);
      writing = false;
      await poller;
      // The app keeps polling after the burst settles.
      await poll();

      const visible = (
        await messages
          .find({ thread_id: thread._id, ...VISIBLE })
          .sort({ createdAt: 1, _id: 1 })
          .select({ _id: 1 })
          .lean()
      ).map((row) => String(row._id));
      expect(visible.length).toBeGreaterThanOrEqual(82);
      expect(polls).toBeGreaterThan(1);
      expect([...timeline.keys()].sort()).toEqual([...visible].sort());
    });
  });

  /* ======================================================================== */
  /* Unread counts                                                            */
  /* ======================================================================== */

  describe('unread counts', () => {
    async function threadWithReplies(count: number) {
      const userId = await newMember();
      await chat.send(userId, text('need help'));
      const thread = await memberThread(userId);
      const staff = { id: new Types.ObjectId().toHexString() };
      for (let i = 0; i < count; i += 1) {
        await inbox.sendReply(String(thread._id), `reply ${i}`, staff, {
          clientRequestId: randomUUID(),
        });
      }
      return { userId, thread };
    }

    it('stays correct under 60 concurrent mark-reads with random cursors', async () => {
      const { userId, thread } = await threadWithReplies(30);
      const all: Array<{
        id: string;
        cursor: string;
        at: number;
        author: string;
      }> = [];
      let before: string | null = null;
      do {
        const page = await chat.listMessages(userId, {
          limit: '10',
          ...(before ? { before } : {}),
        });
        for (const item of page.items) {
          all.push({
            id: item.id,
            cursor: Buffer.from(
              `${Date.parse(item.created_at)}:${item.id}`,
              'utf8',
            ).toString('base64url'),
            at: Date.parse(item.created_at),
            author: item.author,
          });
        }
        before = page.next_before;
      } while (before);
      const picks = Array.from(
        { length: 60 },
        () => all[Math.floor(Math.random() * all.length)],
      );
      // The furthest position in page order: (createdAt, _id).
      const newest = picks.reduce((a, b) =>
        a.at > b.at || (a.at === b.at && a.id >= b.id) ? a : b,
      );
      await Promise.all(picks.map((p) => chat.markRead(userId, p.cursor)));

      const after = await memberThread(userId);
      expect(after.member_last_read_at.getTime()).toBe(newest.at);
      expect(String(after.member_last_read_id)).toBe(newest.id);
      const expectedUnread = await messages.countDocuments({
        thread_id: thread._id,
        direction: 'outbound',
        ...VISIBLE,
        $or: [
          { createdAt: { $gt: new Date(newest.at) } },
          {
            createdAt: new Date(newest.at),
            _id: { $gt: new Types.ObjectId(newest.id) },
          },
        ],
      });
      const home = await chat.home(userId);
      expect(home.thread.unread_count).toBe(Math.min(expectedUnread, 99));

      // Replaying an older cursor never moves it back.
      await chat.markRead(userId, all[0].cursor);
      const replayed = await memberThread(userId);
      expect(replayed.member_last_read_at.getTime()).toBe(newest.at);
      expect(String(replayed.member_last_read_id)).toBe(newest.id);
    });

    it('counts same-millisecond replies exactly under concurrent mark-reads (the _id breaks the tie)', async () => {
      const at = new Date(Date.now() - 60_000);
      /** A thread with 8 staff replies all written in one millisecond. */
      async function threadWithTie() {
        const { userId, thread } = await threadWithReplies(1);
        const ids = Array.from({ length: 8 }, () => new Types.ObjectId()).sort(
          (a, b) => (a.toHexString() < b.toHexString() ? -1 : 1),
        );
        await messages.collection.insertMany(
          ids.map((_id, i) => ({
            _id,
            thread_id: thread._id,
            channel: 'in_app',
            provider_message_id: `e2e-tie:${userId}:${i}`,
            direction: 'outbound',
            body: `tie ${i}`,
            kind: 'text',
            delivery_state: 'sent',
            createdAt: at,
            updatedAt: at,
          })),
        );
        // The auto-ack and the reply came later than the tie.
        const later = await messages.countDocuments({
          thread_id: thread._id,
          direction: 'outbound',
          ...VISIBLE,
          createdAt: { $gt: at },
        });
        const through = (index: number) =>
          encodeUtf8Cursor(at.getTime(), ids[index].toHexString());
        const unread = async () =>
          (await chat.home(userId)).thread.unread_count;
        return { userId, ids, later, through, unread };
      }

      // Each position inside the tie leaves exactly the twins after it unread.
      const serial = await threadWithTie();
      for (const index of [0, 3, 6, 7]) {
        await chat.markRead(serial.userId, serial.through(index));
        expect(await serial.unread()).toBe(
          serial.ids.length - 1 - index + serial.later,
        );
      }
      await chat.markRead(serial.userId, serial.through(2));
      expect(await serial.unread()).toBe(serial.later);

      // 40 concurrent marks at random positions inside the tie settle on the
      // furthest one, and the count is exact.
      const racing = await threadWithTie();
      const picks = Array.from({ length: 40 }, () =>
        Math.floor(Math.random() * racing.ids.length),
      );
      await Promise.all(
        picks.map((index) =>
          chat.markRead(racing.userId, racing.through(index)),
        ),
      );
      const furthest = Math.max(...picks);
      const marked = await memberThread(racing.userId);
      expect(marked.member_last_read_at.getTime()).toBe(at.getTime());
      expect(String(marked.member_last_read_id)).toBe(
        racing.ids[furthest].toHexString(),
      );
      expect(await racing.unread()).toBe(
        racing.ids.length - 1 - furthest + racing.later,
      );
    });

    it('caps the badge at 99, hides pending/failed staff claims, and clamps a future cursor to now', async () => {
      const { userId, thread } = await threadWithReplies(3);
      const base = Date.now() - 60_000;
      await messages.collection.insertMany(
        Array.from({ length: 120 }, (_, i) => ({
          thread_id: thread._id,
          channel: 'in_app',
          provider_message_id: `e2e-bulk:${userId}:${i}`,
          direction: 'outbound',
          body: `bulk ${i}`,
          kind: 'text',
          delivery_state:
            i % 10 === 0 ? (i % 20 === 0 ? 'pending' : 'failed') : 'sent',
          createdAt: new Date(base + i),
          updatedAt: new Date(base + i),
        })),
      );
      const home = await chat.home(userId);
      expect(home.thread.unread_count).toBe(99);
      const page = await chat.listMessages(userId, { limit: '50' });
      const bodies = page.items.map((m) => m.body);
      for (let i = 0; i < 120; i += 10)
        expect(bodies).not.toContain(`bulk ${i}`);

      const future = Buffer.from(
        `${Date.now() + 365 * DAY_MS}:${new Types.ObjectId().toHexString()}`,
        'utf8',
      ).toString('base64url');
      await chat.markRead(userId, future);
      const marked = await memberThread(userId);
      expect(marked.member_last_read_at.getTime()).toBeLessThanOrEqual(
        Date.now(),
      );
      await inbox.sendReply(
        String(thread._id),
        'after the future mark',
        {
          id: new Types.ObjectId().toHexString(),
        },
        { clientRequestId: randomUUID() },
      );
      expect((await chat.home(userId)).thread.unread_count).toBe(1);
    });
  });

  /* ======================================================================== */
  /* Admin inbox: authz, scope, audit                                         */
  /* ======================================================================== */

  describe('admin inbox authz and audit', () => {
    async function inAppThreadFor(userId: string) {
      await chat.send(userId, text('I need a human'));
      return memberThread(userId);
    }

    it('refuses anonymous, member and forged callers on every admin route', async () => {
      const userId = await newMember();
      const thread = await inAppThreadFor(userId);
      const id = String(thread._id);
      const forged = new JwtService().sign(
        {
          sub: new Types.ObjectId().toHexString(),
          typ: 'admin_access',
          session_channel: 'web',
        },
        { secret: 'not-the-admin-secret' },
      );
      const admin = await newAdmin('support');
      const noType = new JwtService().sign(
        { sub: admin.id, session_channel: 'web', session_version: 0 },
        { secret: process.env.JWT_ADMIN_SECRET },
      );
      const ghost = new JwtService().sign(
        {
          sub: new Types.ObjectId().toHexString(),
          typ: 'admin_access',
          session_channel: 'web',
          session_version: 0,
        },
        { secret: process.env.JWT_ADMIN_SECRET },
      );
      const routes: Array<[string, string, unknown?]> = [
        ['get', '/admin/customer-inbox?paged=1'],
        ['get', `/admin/customer-inbox/${id}`],
        ['post', `/admin/customer-inbox/${id}/send`, { body: 'hi' }],
        ['post', `/admin/customer-inbox/${id}/close`],
        ['post', `/admin/customer-inbox/${id}/read`],
        ['post', `/admin/customer-inbox/${id}/mute`, { until: null }],
        ['post', `/admin/customer-inbox/${id}/link`, { userId }],
      ];
      for (const token of [null, forged, noType, ghost]) {
        for (const [method, path, body] of routes) {
          const caller = asAdmin(token);
          const res =
            method === 'get'
              ? await caller.get(path)
              : await caller.post(path, body);
          expect(res.status).toBe(401);
        }
      }
      // A member session (the Firebase principal) is not an admin.
      const memberCall = await http()
        .get('/admin/customer-inbox')
        .set('x-test-sub', userId);
      expect(memberCall.status).toBe(401);
      const untouched = await threads.findById(thread._id).lean();
      expect(untouched.status).toBe(thread.status);
      expect(
        await messages.countDocuments({
          thread_id: thread._id,
          direction: 'outbound',
          kind: 'text',
        }),
      ).toBe(0);
    });

    it('a viewer can read but every write is 403 and writes nothing', async () => {
      const userId = await newMember();
      const thread = await inAppThreadFor(userId);
      const id = String(thread._id);
      const viewer = await newAdmin('viewer');
      const as = asAdmin(viewer.token);
      expect((await as.get('/admin/customer-inbox?paged=1')).status).toBe(200);
      expect((await as.get(`/admin/customer-inbox/${id}?paged=1`)).status).toBe(
        200,
      );
      for (const [path, body] of [
        [`/admin/customer-inbox/${id}/send`, { body: 'hi' }],
        [`/admin/customer-inbox/${id}/close`, {}],
        [`/admin/customer-inbox/${id}/read`, {}],
        [`/admin/customer-inbox/${id}/mute`, { until: null }],
      ] as Array<[string, unknown]>) {
        expect((await as.post(path, body)).status).toBe(403);
      }
      const after = await threads.findById(thread._id).lean();
      expect(after.status).toBe('open');
      expect(after.staff_last_read_at).toBeNull();
      expect(
        await activity.countDocuments({
          actor_id: viewer.id,
          access_kind: { $ne: 'read' },
        }),
      ).toBe(0);
    });

    it('a country-scoped admin cannot see or touch another market’s member thread', async () => {
      const th = await newMember({ market: 'TH' });
      const vn = await newMember({ market: 'VN' });
      const thThread = await inAppThreadFor(th);
      const vnThread = await inAppThreadFor(vn);
      const vnAdmin = await newAdmin('support', {
        kind: 'country',
        countryCodes: ['VN'],
      });
      const as = asAdmin(vnAdmin.token);
      const id = String(thThread._id);
      expect((await as.get(`/admin/customer-inbox/${id}`)).status).toBe(404);
      expect((await as.get(`/admin/customer-inbox/${id}?paged=1`)).status).toBe(
        404,
      );
      expect(
        (await as.post(`/admin/customer-inbox/${id}/send`, { body: 'x' }))
          .status,
      ).toBe(404);
      expect((await as.post(`/admin/customer-inbox/${id}/close`)).status).toBe(
        404,
      );
      expect((await as.post(`/admin/customer-inbox/${id}/read`)).status).toBe(
        404,
      );
      expect(
        (
          await as.post(`/admin/customer-inbox/${id}/mute`, {
            until: new Date(Date.now() + DAY_MS).toISOString(),
          })
        ).status,
      ).toBe(404);
      const list = await as.get('/admin/customer-inbox?paged=1&limit=50');
      expect(list.status).toBe(200);
      const ids = list.body.items.map((row: { id: string }) => row.id);
      expect(ids).not.toContain(id);
      expect(ids).toContain(String(vnThread._id));
      const legacy = await as.get('/admin/customer-inbox?limit=100');
      expect(legacy.body.map((row: { id: string }) => row.id)).not.toContain(
        id,
      );
      const untouched = await threads.findById(thThread._id).lean();
      expect(untouched.status).toBe('open');
      expect(untouched.support_blocked_until).toBeNull();
    });

    it('writes one audit row per admin action (ids and lengths only, never text), even under a close storm', async () => {
      const userId = await newMember();
      const thread = await inAppThreadFor(userId);
      const id = String(thread._id);
      const support = await newAdmin('support');
      const as = asAdmin(support.token);

      const reply = await as.post(`/admin/customer-inbox/${id}/send`, {
        body: 'สวัสดีครับ we are checking 🙏',
      });
      expect(reply.status).toBe(201);
      const replyRow = await activity
        .findOne({
          actor_id: support.id,
          action: 'support_inbox.reply_sent',
          entity_id: id,
        })
        .lean();
      expect(replyRow).toBeTruthy();
      expect(JSON.stringify(replyRow)).not.toContain('we are checking');
      expect(replyRow.metadata).toMatchObject({
        body_length: 'สวัสดีครับ we are checking 🙏'.length,
      });

      const viewed = await as.get(`/admin/customer-inbox/${id}?paged=1`);
      expect(viewed.status).toBe(200);
      const readRow = await activity
        .findOne({
          actor_id: support.id,
          action: 'support_inbox.thread_viewed',
          entity_id: id,
        })
        .lean();
      expect(readRow).toBeTruthy();
      expect(JSON.stringify(readRow.metadata)).toContain(userId);
      expect(JSON.stringify(readRow)).not.toContain('I need a human');

      const until = new Date(Date.now() + 2 * DAY_MS).toISOString();
      expect(
        (await as.post(`/admin/customer-inbox/${id}/mute`, { until })).status,
      ).toBe(200);
      // Same mute again: unchanged, no second row.
      expect(
        (await as.post(`/admin/customer-inbox/${id}/mute`, { until })).status,
      ).toBe(200);
      expect(
        await activity.countDocuments({
          entity_id: id,
          action: 'support_inbox.thread_muted',
        }),
      ).toBe(1);
      // The member is paused while it lasts.
      const paused = await asMember(userId).post(
        '/support/chat/messages',
        text('let me in'),
      );
      expect(paused.status).toBe(403);
      expect(paused.body.code).toBe('SUPPORT_CHAT_PAUSED');
      expect(
        (await as.post(`/admin/customer-inbox/${id}/mute`, { until: null }))
          .status,
      ).toBe(200);
      expect(
        await activity.countDocuments({
          entity_id: id,
          action: 'support_inbox.thread_unmuted',
        }),
      ).toBe(1);
      expect(
        (await asMember(userId).post('/support/chat/messages', text('thanks')))
          .status,
      ).toBe(201);

      const closes = await Promise.all(
        Array.from({ length: 30 }, () =>
          asAdmin(support.token).post(`/admin/customer-inbox/${id}/close`),
        ),
      );
      expect(closes.map((r) => r.status).filter((s) => s >= 400)).toEqual([]);
      expect(closes.filter((r) => r.body.alreadyClosed === false)).toHaveLength(
        1,
      );
      expect(
        await activity.countDocuments({
          entity_id: id,
          action: 'support_inbox.thread_closed',
        }),
      ).toBe(1);
      expect(
        await messages.countDocuments({
          thread_id: thread._id,
          system_code: 'closed',
        }),
      ).toBe(1);
    });

    it('50 parallel identical staff replies without a client key send one message', async () => {
      const userId = await newMember();
      const thread = await inAppThreadFor(userId);
      const support = await newAdmin('support');
      const results = await Promise.all(
        Array.from({ length: 50 }, () =>
          asAdmin(support.token).post(
            `/admin/customer-inbox/${String(thread._id)}/send`,
            {
              body: 'one answer',
            },
          ),
        ),
      );
      expect(results.map((r) => r.status).filter((s) => s >= 400)).toEqual([]);
      expect(new Set(results.map((r) => r.body.messageId)).size).toBe(1);
      expect(
        await messages.countDocuments({
          thread_id: thread._id,
          body: 'one answer',
        }),
      ).toBe(1);
    });

    it('a staff reply to an in-app thread with the flag off is 409 IN_APP_DISABLED and writes nothing', async () => {
      const userId = await newMember();
      const thread = await inAppThreadFor(userId);
      const support = await newAdmin('support');
      const before = await messages.countDocuments({ thread_id: thread._id });
      try {
        delete process.env.SUPPORT_CHAT_ENABLED;
        const res = await asAdmin(support.token).post(
          `/admin/customer-inbox/${String(thread._id)}/send`,
          { body: 'should not land' },
        );
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('IN_APP_DISABLED');
        // Still readable in the inbox.
        const view = await asAdmin(support.token).get(
          `/admin/customer-inbox/${String(thread._id)}?paged=1`,
        );
        expect(view.status).toBe(200);
      } finally {
        process.env.SUPPORT_CHAT_ENABLED = '1';
      }
      expect(await messages.countDocuments({ thread_id: thread._id })).toBe(
        before,
      );
    });

    it('a member message that lands while a staff reply is finishing keeps the thread in the queue', async () => {
      const userId = await newMember();
      const thread = await inAppThreadFor(userId);
      const staff = { id: new Types.ObjectId().toHexString() };
      // Hold the reply between the provider call and the thread-state write:
      // wake push is the last await before `thread.save()` for in_app, so a
      // wrapped markOutbound is the closest stand-in for provider latency.
      const svc = inbox as unknown as {
        markOutbound: (
          id: Types.ObjectId,
          state: 'sent' | 'failed',
        ) => Promise<void>;
      };
      const original = svc.markOutbound.bind(inbox);
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      svc.markOutbound = async (id, state) => {
        await original(id, state);
        await gate;
      };
      try {
        const replying = inbox.sendReply(
          String(thread._id),
          'staff answer',
          staff,
          {
            clientRequestId: randomUUID(),
          },
        );
        await new Promise((resolve) => setTimeout(resolve, 50));
        await chat.send(userId, text('one more thing'));
        expect((await threads.findById(thread._id).lean()).status).toBe('open');
        release();
        await replying;
      } finally {
        svc.markOutbound = original;
      }
      const after = await threads.findById(thread._id).lean();
      // The member spoke last: the thread must still be waiting on staff.
      expect(after.status).toBe('open');
    });
  });

  /* ======================================================================== */
  /* LINE reply-ack                                                           */
  /* ======================================================================== */

  describe('LINE webhook and reply-ack', () => {
    const calls: Array<{ url: string; body: string }> = [];
    let replyStatus = 200;
    const post: SupportHttpPost = async (url, init) => {
      calls.push({ url, body: init.body });
      return {
        ok: replyStatus >= 200 && replyStatus < 300,
        status: replyStatus,
      };
    };

    function lineEvent(
      userId: string,
      messageId: string,
      extra: Record<string, unknown> = {},
    ) {
      return {
        type: 'message',
        mode: 'active',
        timestamp: Date.now(),
        source: { type: 'user', userId },
        replyToken: `rt-${messageId}`,
        webhookEventId: `we-${messageId}`,
        deliveryContext: { isRedelivery: false },
        message: {
          id: messageId,
          type: 'text',
          text: 'สวัสดีครับ มีปัญหาเรื่องเงินคืน 😢',
        },
        ...extra,
      };
    }

    function ingest(events: unknown[], signatureOverride?: string) {
      const payload = { destination: 'Ue2e', events };
      const rawBody = Buffer.from(JSON.stringify(payload));
      return inbox.ingestLineWebhook(
        {
          rawBody,
          signature:
            signatureOverride ??
            lineSignature(
              process.env.LINE_MESSAGING_CHANNEL_SECRET as string,
              rawBody,
            ),
          payload,
        },
        { post },
      );
    }

    beforeEach(() => {
      calls.length = 0;
      replyStatus = 200;
      process.env.LINE_REPLY_ACK_ENABLED = '1';
    });

    afterAll(() => {
      delete process.env.LINE_REPLY_ACK_ENABLED;
      delete process.env.SUPPORT_HOURS_JSON;
    });

    it('50 parallel duplicate deliveries store one message and send one ack', async () => {
      const lineUser = `U${randomBytes(16).toString('hex')}`;
      const messageId = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
      const results = await Promise.all(
        Array.from({ length: 50 }, () =>
          ingest([lineEvent(lineUser, messageId)]),
        ),
      );
      expect(results.reduce((sum, r) => sum + r.accepted, 0)).toBe(1);
      expect(
        await messages.countDocuments({
          channel: 'line_oa',
          provider_message_id: messageId,
        }),
      ).toBe(1);
      expect(calls.filter((c) => c.url.includes('/reply'))).toHaveLength(1);
      expect(
        await messages.countDocuments({
          channel: 'line_oa',
          provider_message_id: `ack:${messageId}`,
        }),
      ).toBe(1);
      expect(
        await threads.countDocuments({
          channel: 'line_oa',
          channel_user_id: lineUser,
        }),
      ).toBe(1);
    });

    it('40 distinct messages from one sender at once: all stored, exactly one ack', async () => {
      const lineUser = `U${randomBytes(16).toString('hex')}`;
      const ids = Array.from(
        { length: 40 },
        (_, i) => `${Date.now()}${i}${Math.floor(Math.random() * 1e6)}`,
      );
      const results = await Promise.all(
        ids.map((id) => ingest([lineEvent(lineUser, id)])),
      );
      expect(results.reduce((sum, r) => sum + r.accepted, 0)).toBe(40);
      expect(calls.filter((c) => c.url.includes('/reply'))).toHaveLength(1);
      const thread = await threads
        .findOne({ channel: 'line_oa', channel_user_id: lineUser })
        .lean();
      expect(
        await messages.countDocuments({
          thread_id: thread._id,
          direction: 'inbound',
        }),
      ).toBe(40);
      expect(
        await messages.countDocuments({
          thread_id: thread._id,
          system_code: 'ack',
        }),
      ).toBe(1);
    });

    it('never acks a redelivery, a group message or standby mode', async () => {
      const lineUser = `U${randomBytes(16).toString('hex')}`;
      await ingest([
        lineEvent(lineUser, `${Date.now()}r1`, {
          deliveryContext: { isRedelivery: true },
        }),
        lineEvent(lineUser, `${Date.now()}r2`, { mode: 'standby' }),
        lineEvent(lineUser, `${Date.now()}r3`, {
          source: { type: 'group', userId: lineUser, groupId: 'C1' },
        }),
      ]);
      expect(calls).toHaveLength(0);
      const thread = await threads
        .findOne({ channel: 'line_oa', channel_user_id: lineUser })
        .lean();
      expect(
        await messages.countDocuments({
          thread_id: thread._id,
          direction: 'inbound',
        }),
      ).toBe(3);
    });

    it('a bad signature is 401 and stores nothing', async () => {
      const lineUser = `U${randomBytes(16).toString('hex')}`;
      await expect(
        ingest([lineEvent(lineUser, `${Date.now()}bad`)], 'AAAA'),
      ).rejects.toMatchObject({
        status: 401,
      });
      expect(await threads.countDocuments({ channel_user_id: lineUser })).toBe(
        0,
      );
    });

    it('releases the 12h slot only when LINE definitely refused (4xx), never after a 5xx', async () => {
      const lineUser = `U${randomBytes(16).toString('hex')}`;
      replyStatus = 400;
      await ingest([lineEvent(lineUser, `${Date.now()}a`)]);
      const released = await threads
        .findOne({ channel: 'line_oa', channel_user_id: lineUser })
        .lean();
      expect(released.last_auto_ack_at).toBeNull();
      replyStatus = 503;
      await ingest([lineEvent(lineUser, `${Date.now()}b`)]);
      const kept = await threads
        .findOne({ channel: 'line_oa', channel_user_id: lineUser })
        .lean();
      expect(kept.last_auto_ack_at).toBeInstanceOf(Date);
      replyStatus = 200;
      await ingest([lineEvent(lineUser, `${Date.now()}c`)]);
      // Inside the 12h window after the ambiguous 5xx: no second call.
      expect(calls).toHaveLength(2);
      expect(
        await messages.countDocuments({
          thread_id: kept._id,
          system_code: 'ack',
        }),
      ).toBe(0);
    });

    it('ignores events whose ids are not strings instead of matching another sender’s thread', async () => {
      const victim = `U${randomBytes(16).toString('hex')}`;
      await ingest([lineEvent(victim, `${Date.now()}v`)]);
      const victimThread = await threads
        .findOne({ channel: 'line_oa', channel_user_id: victim })
        .lean();
      const before = await messages.countDocuments({
        thread_id: victimThread._id,
      });
      const goodId = `${Date.now()}good`;
      const result = await ingest([
        lineEvent({ $gt: '' } as unknown as string, `${Date.now()}x`),
        lineEvent(victim, { $gt: '' } as unknown as string),
        lineEvent(`U${randomBytes(16).toString('hex')}`, goodId),
      ]);
      // The bad events are skipped; the good one in the same batch lands.
      expect(result).toEqual({ accepted: 1 });
      expect(
        await messages.countDocuments({ thread_id: victimThread._id }),
      ).toBe(before);
      expect(
        await messages.countDocuments({
          channel: 'line_oa',
          provider_message_id: goodId,
        }),
      ).toBe(1);
    });

    it('a malformed SUPPORT_HOURS_JSON never crashes: the ack goes out with no hours line', async () => {
      for (const raw of [
        '{',
        '[]',
        'null',
        '"09:00"',
        '{"days":[],"open":"09:00","close":"18:00"}',
        '{"days":["mon"],"open":"18:00","close":"09:00"}',
        '{"days":["mon"],"open":"09:00","close":"24:00"}',
        '{"days":["mon","mon"],"open":"09:00","close":"18:00"}',
        '{"days":["mon"],"open":"09:00","close":"18:00","tz":"UTC"}',
        '{"__proto__":{"x":1},"days":["mon"],"open":"09:00","close":"18:00"}',
        `{"days":["mon"],"open":"09:00","close":"18:00","pad":"${'x'.repeat(100_000)}"}`,
      ]) {
        calls.length = 0;
        process.env.SUPPORT_HOURS_JSON = raw;
        expect(readSupportHours()).toEqual({ hours: null, invalid: true });
        const lineUser = `U${randomBytes(16).toString('hex')}`;
        const id = `${Date.now()}${Math.floor(Math.random() * 1e9)}`;
        await ingest([lineEvent(lineUser, id)]);
        expect(calls).toHaveLength(1);
        const sent = JSON.parse(calls[0].body) as {
          messages: Array<{ text: string }>;
        };
        expect(sent.messages[0].text).toBe(
          'ขอบคุณที่ติดต่อเรา ทีมงานได้รับข้อความของคุณแล้ว',
        );
        const ack = await messages
          .findOne({ channel: 'line_oa', provider_message_id: `ack:${id}` })
          .lean();
        expect(ack.system_vars).toMatchObject({ hours: 'unset' });

        // The in-app side reads the same variable: no hours, no crash.
        const member = await newMember();
        const home = await chat.home(member);
        expect(home.support_hours).toBeNull();
        const sentInApp = await chat.send(member, text('hours?'));
        expect(sentInApp.created).toBe(true);
      }
      delete process.env.SUPPORT_HOURS_JSON;
    });
  });

  /* ======================================================================== */
  /* Support hours boundaries (Asia/Bangkok, UTC+7)                           */
  /* ======================================================================== */

  describe('support hours boundaries', () => {
    afterAll(() => {
      delete process.env.SUPPORT_HOURS_JSON;
    });

    it('opens exactly at Bangkok midnight and closes exclusively at the end of the window', async () => {
      const member = await newMember();
      process.env.SUPPORT_HOURS_JSON =
        '{"days":["mon"],"open":"00:00","close":"01:00"}';
      // 2026-09-27 is a Sunday; Monday 00:00 in Bangkok is Sunday 17:00Z.
      const at = (iso: string) => chat.home(member, { now: new Date(iso) });
      const justBefore = await at('2026-09-27T16:59:59.999Z');
      expect(justBefore.support_hours).toMatchObject({
        open_now: false,
        next_open_at: '2026-09-27T17:00:00.000Z',
      });
      expect(
        (await at('2026-09-27T17:00:00.000Z')).support_hours.open_now,
      ).toBe(true);
      expect(
        (await at('2026-09-27T17:59:59.999Z')).support_hours.open_now,
      ).toBe(true);
      const closed = await at('2026-09-27T18:00:00.000Z');
      expect(closed.support_hours).toMatchObject({
        open_now: false,
        next_open_at: '2026-10-04T17:00:00.000Z',
      });
    });

    it('rolls a Friday-evening close over the weekend to Monday morning', async () => {
      const member = await newMember({ locale: 'th' });
      process.env.SUPPORT_HOURS_JSON =
        '{"days":["mon","tue","wed","thu","fri"],"open":"09:00","close":"18:00"}';
      // Friday 2026-10-02 18:00 Bangkok = 11:00Z.
      const home = await chat.home(member, {
        now: new Date('2026-10-02T11:00:00.000Z'),
      });
      expect(home.support_hours).toMatchObject({
        open_now: false,
        next_open_at: '2026-10-05T02:00:00.000Z',
      });
      expect(home.support_hours.label).toContain('วันจันทร์');
      const open = await chat.home(member, {
        now: new Date('2026-10-02T10:59:59.999Z'),
      });
      expect(open.support_hours.open_now).toBe(true);
      expect(open.support_hours.next_open_at).toBeNull();
    });
  });

  /* ======================================================================== */
  /* Retention sweep                                                          */
  /* ======================================================================== */

  describe('retention sweep', () => {
    const past = new Date('2020-01-01T00:00:00.000Z');
    const campaignItemsModel = () =>
      moduleRef.get<Model<CampaignInboxItem>>(
        getModelToken(CampaignInboxItem.name),
      );
    const campaignCursorsModel = () =>
      moduleRef.get<Model<CampaignInboxCursor>>(
        getModelToken(CampaignInboxCursor.name),
      );

    async function fixture() {
      const missing = moduleRef.get<Model<MissionOrder>>(
        getModelToken(MissionOrder.name),
      );
      const disputed = await newMember();
      const settled = await newMember();
      const mk = async (fields: Record<string, unknown>) => {
        const _id = new Types.ObjectId();
        await threads.collection.insertOne({
          _id,
          channel: 'line_oa',
          channel_user_id: `U${randomBytes(12).toString('hex')}`,
          gogocash_user_id: null,
          status: 'closed',
          last_inbound_at: past,
          createdAt: past,
          updatedAt: past,
          ...fields,
        });
        await messages.collection.insertMany(
          Array.from({ length: 3 }, (_, i) => ({
            thread_id: _id,
            channel: 'line_oa',
            provider_message_id: `ret:${String(_id)}:${i}`,
            direction: 'inbound',
            body: `old ${i}`,
            kind: 'text',
            createdAt: past,
            updatedAt: past,
          })),
        );
        return _id;
      };
      const due = await mk({ retain_until: past });
      const dueDisputed = await mk({
        retain_until: past,
        gogocash_user_id: new Types.ObjectId(disputed),
      });
      const dueSettled = await mk({
        retain_until: past,
        gogocash_user_id: new Types.ObjectId(settled),
      });
      const future = await mk({
        retain_until: new Date(Date.now() + 365 * DAY_MS),
      });
      const unscheduled = await mk({ retain_until: null });
      await missing.collection.insertMany([
        {
          user_id: new Types.ObjectId(disputed),
          status: 'pending',
          createdAt: new Date(),
        },
        {
          user_id: new Types.ObjectId(settled),
          status: 'approved',
          createdAt: new Date(),
        },
      ]);

      const oldAt = new Date(Date.now() - 400 * DAY_MS);
      const newAt = new Date(Date.now() - 10 * DAY_MS);
      const oldItem = {
        // Embedded time drives the sweep's `_id` bound; the suffix keeps ids unique.
        _id: new Types.ObjectId(
          Math.floor(oldAt.getTime() / 1000)
            .toString(16)
            .padStart(8, '0') + randomBytes(8).toString('hex'),
        ),
        user_id: new Types.ObjectId(),
        campaign_id: new Types.ObjectId(),
        created_at: oldAt,
      };
      const newItem = {
        _id: new Types.ObjectId(),
        user_id: new Types.ObjectId(),
        campaign_id: new Types.ObjectId(),
        created_at: newAt,
      };
      await campaignItemsModel().collection.insertMany([oldItem, newItem]);
      const staleCursor = new Types.ObjectId();
      const liveCursor = new Types.ObjectId();
      await campaignCursorsModel().collection.insertMany([
        {
          _id: staleCursor,
          user_id: new Types.ObjectId(),
          read_through_at: oldAt,
          updatedAt: oldAt,
        },
        {
          _id: liveCursor,
          user_id: new Types.ObjectId(),
          read_through_at: oldAt,
          updatedAt: newAt,
        },
      ]);
      return {
        due,
        dueDisputed,
        dueSettled,
        future,
        unscheduled,
        oldItem: oldItem._id,
        newItem: newItem._id,
        staleCursor,
        liveCursor,
      };
    }

    async function exists(ids: Types.ObjectId[]) {
      return threads.countDocuments({ _id: { $in: ids } });
    }

    it('is off by default: a deleting run is refused and the cron does nothing', async () => {
      delete process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
      const f = await fixture();
      const all = [f.due, f.dueDisputed, f.dueSettled, f.future, f.unscheduled];
      await expect(retention.sweep({ dryRun: false })).rejects.toBeInstanceOf(
        SupportRetentionDisabledError,
      );
      for (const value of ['0', 'true', ' 1', 'yes']) {
        process.env.SUPPORT_RETENTION_SWEEP_ENABLED = value;
        await expect(retention.sweep({ dryRun: false })).rejects.toBeInstanceOf(
          SupportRetentionDisabledError,
        );
      }
      delete process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
      await retentionCron.run();
      expect(await exists(all)).toBe(5);
      expect(await messages.countDocuments({ thread_id: { $in: all } })).toBe(
        15,
      );

      // A dry run reports only what is eligible and deletes nothing.
      const report = await retention.sweep({ dryRun: true });
      expect(report.mode).toBe('dry_run');
      expect(report.threads_paused_open_dispute).toBeGreaterThanOrEqual(1);
      expect(report.threads_unscheduled).toBeGreaterThanOrEqual(1);
      expect(await exists(all)).toBe(5);
      expect(
        await campaignItemsModel().countDocuments({
          _id: { $in: [f.oldItem, f.newItem] },
        }),
      ).toBe(2);
    });

    it('when a run is allowed (scoped to this test only) it deletes exactly the eligible threads, messages, items and cursors', async () => {
      const f = await fixture();
      // The flag is set for this one call and removed in `finally`; it is
      // never set anywhere else (it ships unset).
      process.env.SUPPORT_RETENTION_SWEEP_ENABLED = '1';
      let report;
      try {
        report = await retention.sweep({ dryRun: false });
      } finally {
        delete process.env.SUPPORT_RETENTION_SWEEP_ENABLED;
      }
      expect(await exists([f.due])).toBe(0);
      expect(await exists([f.dueSettled])).toBe(0);
      expect(
        await messages.countDocuments({
          thread_id: { $in: [f.due, f.dueSettled] },
        }),
      ).toBe(0);
      // Kept: open dispute, not yet due, never scheduled.
      expect(await exists([f.dueDisputed, f.future, f.unscheduled])).toBe(3);
      expect(
        await messages.countDocuments({
          thread_id: { $in: [f.dueDisputed, f.future, f.unscheduled] },
        }),
      ).toBe(9);
      expect(
        await campaignItemsModel().countDocuments({ _id: f.oldItem }),
      ).toBe(0);
      expect(
        await campaignItemsModel().countDocuments({ _id: f.newItem }),
      ).toBe(1);
      expect(
        await campaignCursorsModel().countDocuments({ _id: f.staleCursor }),
      ).toBe(0);
      expect(
        await campaignCursorsModel().countDocuments({ _id: f.liveCursor }),
      ).toBe(1);
      expect(report.mode).toBe('apply');
      // No live in-app thread was touched.
      expect(
        await threads.countDocuments({
          channel: 'in_app',
          retain_until: { $lte: new Date() },
        }),
      ).toBe(0);
    });
  });

  /* ======================================================================== */
  /* "GoGoCash updates" feed + unread badge                                   */
  /* ======================================================================== */

  describe('updates feed and unread badge', () => {
    const campaigns = () =>
      moduleRef.get<Model<NotificationCampaignDoc>>(
        getModelToken(NotificationCampaignDoc.name),
      );

    async function campaign(fields: Record<string, unknown> = {}) {
      const _id = new Types.ObjectId();
      await campaigns().collection.insertOne({
        _id,
        status: 'sent',
        channels: ['inbox'],
        category: 'service',
        copy: {
          en: { title: `Update ${String(_id).slice(-4)}`, body: 'Body' },
          th: { title: 'อัปเดต 🎉', body: 'รายละเอียด' },
        },
        path: '',
        expires_at: null,
        retracted_at: null,
        ...fields,
      });
      return _id;
    }

    it('is 404 UPDATES_DISABLED with the flag off', async () => {
      const member = await newMember();
      try {
        delete process.env.CAMPAIGN_INBOX_ENABLED;
        for (const res of [
          await asMember(member).get('/notifications/updates'),
          await asMember(member).get('/notifications/updates/summary'),
          await asMember(member).post('/notifications/updates/read', {
            through_sent_at: new Date().toISOString(),
          }),
        ]) {
          expect(res.status).toBe(404);
          expect(res.body.code).toBe('UPDATES_DISABLED');
        }
      } finally {
        process.env.CAMPAIGN_INBOX_ENABLED = '1';
      }
    });

    it('member B never reads member A’s update, and ids cannot be probed', async () => {
      const a = await newMember();
      const b = await newMember();
      const id = await campaign();
      await updates.deliver(id, [new Types.ObjectId(a)]);
      expect(
        (await asMember(a).get(`/notifications/updates/${String(id)}`)).status,
      ).toBe(200);
      const probe = await asMember(b).get(
        `/notifications/updates/${String(id)}`,
      );
      expect(probe.status).toBe(404);
      expect(probe.body.code).toBe('UPDATE_NOT_FOUND');
      const missing = await asMember(b).get(
        `/notifications/updates/${new Types.ObjectId().toHexString()}`,
      );
      expect(missing.status).toBe(404);
      expect(missing.body).toMatchObject({
        code: probe.body.code,
        message: probe.body.message,
      });
      for (const bad of [
        '%7B%22%24gt%22%3A%22%22%7D',
        'zzz',
        'a'.repeat(24).replace(/a$/, 'g'),
      ]) {
        expect(
          (await asMember(b).get(`/notifications/updates/${bad}`)).status,
        ).toBe(404);
      }
      const bList = await asMember(b).get('/notifications/updates');
      expect(bList.body.items).toEqual([]);
      const bSummary = await asMember(b).get('/notifications/updates/summary');
      expect(bSummary.body).toMatchObject({ unread_count: 0, latest: null });
    });

    it('racing fan-out drains put exactly one item per member', async () => {
      const id = await campaign();
      const members = Array.from({ length: 50 }, () => new Types.ObjectId());
      const inserted = await Promise.all(
        Array.from({ length: 20 }, () => updates.deliver(id, members)),
      );
      expect(inserted.reduce((a, b) => a + b, 0)).toBe(50);
      expect(
        await moduleRef
          .get<Model<CampaignInboxItem>>(getModelToken(CampaignInboxItem.name))
          .countDocuments({ campaign_id: id }),
      ).toBe(50);
    });

    it('keeps the badge right under 60 concurrent mark-reads and refuses operator or malformed read positions', async () => {
      const member = await newMember();
      const oid = new Types.ObjectId(member);
      const base = Date.now() - 60 * 60 * 1000;
      const sentAts: number[] = [];
      for (let i = 0; i < 30; i += 1) {
        const id = await campaign();
        await updates.deliver(id, [oid], new Date(base + i * 1000));
        sentAts.push(base + i * 1000);
      }
      const picks = Array.from(
        { length: 60 },
        () => sentAts[Math.floor(Math.random() * sentAts.length)],
      );
      const newest = Math.max(...picks);
      await Promise.all(
        picks.map((at) => updates.markRead(member, new Date(at).toISOString())),
      );
      const summary = await updates.summary(member, {});
      expect(summary.unread_count).toBe(
        sentAts.filter((at) => at > newest).length,
      );

      for (const through of [
        { $gt: '' },
        '2026-13-40T00:00:00Z',
        'yesterday',
        '',
        12345,
      ]) {
        const res = await asMember(member).post('/notifications/updates/read', {
          through_sent_at: through,
        });
        expect(res.status).toBe(400);
      }
      // A future position is clamped to now: a later update is still unread.
      await updates.markRead(
        member,
        new Date(Date.now() + 365 * DAY_MS).toISOString(),
      );
      const later = await campaign();
      await updates.deliver(later, [oid], new Date(Date.now() + 5));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect((await updates.summary(member, {})).unread_count).toBe(1);
    });

    it('pages 1000 updates with retracted ones mixed in: no dupes, no skips, inside a time budget', async () => {
      const member = await newMember();
      const oid = new Types.ObjectId(member);
      const itemModel = moduleRef.get<Model<CampaignInboxItem>>(
        getModelToken(CampaignInboxItem.name),
      );
      const base = Date.now() - 100 * DAY_MS;
      const liveIds: Types.ObjectId[] = [];
      const campaignDocs = [];
      const rows = [];
      for (let i = 0; i < 1000; i += 1) {
        const hidden = i % 7 === 3;
        const campaignId = new Types.ObjectId();
        campaignDocs.push({
          _id: campaignId,
          status: 'sent',
          channels: ['inbox'],
          category: 'service',
          copy: { en: { title: `Update ${i}`, body: 'Body' } },
          path: '',
          expires_at: null,
          retracted_at: hidden ? new Date() : null,
        });
        if (!hidden) liveIds.push(campaignId);
        // Pairs share a millisecond so the _id tie-break is exercised.
        rows.push({
          _id: new Types.ObjectId(),
          user_id: oid,
          campaign_id: campaignId,
          created_at: new Date(base + Math.floor(i / 2) * 1000),
        });
      }
      await campaigns().collection.insertMany(campaignDocs);
      await itemModel.collection.insertMany(rows);

      const timings: number[] = [];
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const started = Date.now();
        const page = await updates.list(member, { cursor, limit: 50 });
        timings.push(Date.now() - started);
        seen.push(...page.items.map((item) => item.id));
        cursor = page.next_cursor ?? undefined;
        expect(timings.length).toBeLessThan(60);
      } while (cursor);
      expect(new Set(seen).size).toBe(seen.length);
      expect(new Set(seen)).toEqual(new Set(liveIds.map(String)));
      expect(median(timings)).toBeLessThan(400);
    });
  });

  /* ======================================================================== */
  /* Hot queries use indexes                                                  */
  /* ======================================================================== */

  describe('hot queries use an index (explain on the real collections)', () => {
    let userId: string;
    let threadId: Types.ObjectId;
    const cursor = { at: new Date(), id: new Types.ObjectId() };

    beforeAll(async () => {
      userId = await newMember();
      await chat.send(userId, text('index me'));
      threadId = (await memberThread(userId))._id;
      // Enough unrelated threads that a collection scan is a real choice.
      await threads.collection.insertMany(
        Array.from({ length: 1500 }, (_, i) => ({
          channel: 'line_oa',
          channel_user_id: `Uidx${i}-${randomBytes(4).toString('hex')}`,
          gogocash_user_id: null,
          status: i % 3 === 0 ? 'open' : 'closed',
          last_inbound_at: new Date(Date.now() - i * 60_000),
          last_message_at:
            i % 10 === 0 ? null : new Date(Date.now() - i * 60_000),
          retain_until: new Date(Date.now() + 700 * DAY_MS),
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
      );
    });

    function expectIndexed(
      explain: unknown,
      opts: { noBlockingSort?: boolean } = {},
    ) {
      const stages = winningStages(explain);
      expect(stages).not.toContain('COLLSCAN');
      expect(
        stages.some(
          (s) =>
            s === 'IXSCAN' ||
            s === 'IDHACK' ||
            s === 'EXPRESS_IXSCAN' ||
            s === 'COUNT_SCAN',
        ),
      ).toBe(true);
      if (opts.noBlockingSort) expect(stages).not.toContain('SORT');
    }

    it('member hot paths: thread by key, idempotency lookup, pages, poll, unread, daily cap', async () => {
      expectIndexed(
        await threads
          .find({ channel: 'in_app', channel_user_id: userId })
          .explain('queryPlanner'),
      );
      expectIndexed(
        await messages
          .find({
            channel: 'in_app',
            provider_message_id: `in_app:${userId}:x`,
          })
          .explain('queryPlanner'),
      );
      expectIndexed(
        await messages
          .find({ thread_id: threadId, ...VISIBLE })
          .sort({ createdAt: -1, _id: -1 })
          .limit(31)
          .explain('queryPlanner'),
        { noBlockingSort: true },
      );
      expectIndexed(
        await messages
          .find({
            thread_id: threadId,
            ...VISIBLE,
            $or: [
              { createdAt: { $lt: cursor.at } },
              { createdAt: cursor.at, _id: { $lt: cursor.id } },
            ],
          })
          .sort({ createdAt: -1, _id: -1 })
          .limit(31)
          .explain('queryPlanner'),
      );
      expectIndexed(
        await messages
          .find({
            thread_id: threadId,
            ...VISIBLE,
            $or: [
              { createdAt: { $gt: cursor.at } },
              { createdAt: cursor.at, _id: { $gt: cursor.id } },
            ],
          })
          .sort({ createdAt: 1, _id: 1 })
          .limit(50)
          .explain('queryPlanner'),
      );
      // The poll's overlap read: the 2s just behind the cursor.
      expectIndexed(
        await messages
          .find({
            thread_id: threadId,
            ...VISIBLE,
            createdAt: { $gte: new Date(cursor.at.getTime() - 2_000) },
            $or: [
              { createdAt: { $lt: cursor.at } },
              { createdAt: cursor.at, _id: { $lt: cursor.id } },
            ],
          })
          .sort({ createdAt: -1, _id: -1 })
          .limit(50)
          .explain('queryPlanner'),
      );
      expectIndexed(
        await messages
          .find({
            thread_id: threadId,
            direction: 'outbound',
            ...VISIBLE,
            createdAt: { $gt: cursor.at },
          })
          .limit(99)
          .explain('queryPlanner'),
      );
      // Unread with the `(createdAt, _id)` read position.
      expectIndexed(
        await messages
          .find({
            thread_id: threadId,
            direction: 'outbound',
            ...VISIBLE,
            $or: [
              { createdAt: { $gt: cursor.at } },
              { createdAt: cursor.at, _id: { $gt: cursor.id } },
            ],
          })
          .limit(99)
          .explain('queryPlanner'),
      );
      expectIndexed(
        await messages
          .find({
            thread_id: threadId,
            direction: 'inbound',
            createdAt: { $gte: new Date(Date.now() - DAY_MS) },
          })
          .limit(200)
          .explain('queryPlanner'),
      );
      expectIndexed(
        await messages
          .find({
            channel: 'in_app',
            provider_message_id: { $regex: `^in_app:${userId}:` },
          })
          .explain('queryPlanner'),
      );
    });

    it('admin inbox list (polled every 15s) and thread page are index-backed', async () => {
      const svc = inbox as unknown as { threads: Model<SupportThreadDocument> };
      const original = svc.threads.aggregate.bind(svc.threads);
      const explains: unknown[] = [];
      svc.threads.aggregate = ((pipeline: unknown[]) => {
        explains.push(
          original(pipeline as never).explain('queryPlanner') as unknown,
        );
        return original(pipeline as never);
      }) as never;
      const vnAccess = await moduleRef
        .get(AdminScopeService)
        .resolveFromUser({ scope: { kind: 'country', countryCodes: ['VN'] } });
      try {
        const page = await inbox.listThreadsPaged({ limit: 30 });
        expect(page.items).toHaveLength(30);
        await inbox.listThreadsPaged({ limit: 30, unanswered: true });
        await inbox.listThreadsPaged({
          limit: 30,
          channel: 'line_oa',
          status: 'open',
        });
        await inbox.listThreadsPaged({ limit: 30, cursor: page.next_cursor });
        await inbox.listThreadsPaged({ limit: 30 }, vnAccess);
      } finally {
        svc.threads.aggregate = original as never;
      }
      expect(explains.length).toBe(5);
      for (const explain of await Promise.all(explains)) {
        expectIndexed(explain);
      }
      expectIndexed(
        await messages
          .find({ thread_id: threadId })
          .sort({ createdAt: -1, _id: -1 })
          .limit(31)
          .explain('queryPlanner'),
        { noBlockingSort: true },
      );
    });

    it('retention and updates-feed queries are index-backed', async () => {
      // The daily sweep (off by default) walks due threads in
      // `(retain_until, _id)` keyset order straight off the compound index:
      // no in-memory SORT per page, on the first page or a later one.
      expectIndexed(
        await threads
          .find({ retain_until: { $lte: new Date() } })
          .sort({ retain_until: 1, _id: 1 })
          .limit(200)
          .explain('queryPlanner'),
        { noBlockingSort: true },
      );
      const after = { retain_until: new Date(), _id: new Types.ObjectId() };
      expectIndexed(
        await threads
          .find({
            retain_until: { $lte: new Date() },
            $or: [
              { retain_until: { $gt: after.retain_until } },
              { retain_until: after.retain_until, _id: { $gt: after._id } },
            ],
          })
          .sort({ retain_until: 1, _id: 1 })
          .limit(200)
          .explain('queryPlanner'),
        { noBlockingSort: true },
      );
      const items = moduleRef.get<Model<CampaignInboxItem>>(
        getModelToken(CampaignInboxItem.name),
      );
      const cursors = moduleRef.get<Model<CampaignInboxCursor>>(
        getModelToken(CampaignInboxCursor.name),
      );
      const member = new Types.ObjectId(userId);
      expectIndexed(
        await items
          .find({ user_id: member })
          .sort({ created_at: -1, _id: -1 })
          .limit(60)
          .explain('queryPlanner'),
        { noBlockingSort: true },
      );
      expectIndexed(
        await items
          .find({ user_id: member, created_at: { $gt: new Date(0) } })
          .sort({ created_at: -1, _id: -1 })
          .limit(60)
          .explain('queryPlanner'),
        { noBlockingSort: true },
      );
      expectIndexed(
        await cursors.find({ user_id: member }).explain('queryPlanner'),
      );
    });
  });
});

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** A cursor in the service's own encoding (`base64url(ms:hex)`). */
function encodeUtf8Cursor(ms: number, hex: string): string {
  return Buffer.from(`${ms}:${hex}`, 'utf8').toString('base64url');
}
