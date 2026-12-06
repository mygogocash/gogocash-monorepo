import { Body, Controller, Module, Post } from '@nestjs/common';
import {
  getConnectionToken,
  getModelToken,
  MongooseModule,
} from '@nestjs/mongoose';
import { Types, type Connection, type Model } from 'mongoose';

import { PartnerCircuitBreakerService } from 'src/partner/partner-circuit-breaker.service';
import { PartnerIdentityReattributionService } from 'src/partner/partner-identity-reattribution.service';
import {
  PartnerIngestService,
  type PartnerIngestBatchResult,
} from 'src/partner/partner-ingest.service';
import { PARTNER_PORT_PROVIDER } from 'src/partner/partner.mongo.adapter';
import { PartnerRegistryService } from 'src/partner/partner-registry.service';
import {
  PartnerApp,
  PartnerAppSchema,
} from 'src/partner/schemas/partner-app.schema';
import {
  PartnerChainClaim,
  PartnerChainClaimSchema,
} from 'src/partner/schemas/partner-chain-claim.schema';
import {
  PartnerCircuitBreakerEvent,
  PartnerCircuitBreakerEventSchema,
} from 'src/partner/schemas/partner-circuit-breaker-event.schema';
import {
  PartnerCredential,
  PartnerCredentialSchema,
} from 'src/partner/schemas/partner-credential.schema';
import {
  PartnerEventReceipt,
  PartnerEventReceiptSchema,
} from 'src/partner/schemas/partner-event-receipt.schema';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  useRecordedApp,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { UserIdentityService } from 'src/user/user-identity.service';
import { UserService } from 'src/user/user.service';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MongoQuestOutboxAdapter } from './quest-outbox.mongo.adapter';
import { MongoQuestReconciliationAdapter } from './quest-reconciliation.mongo.adapter';
import { QuestOutboxPort } from './quest-outbox.port';
import { QuestReconciliationService } from './quest-reconciliation.service';
import {
  QuestAccountTransition,
  QuestAccountTransitionSchema,
} from './schemas/quest-account-transition.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from './schemas/quest-conversion-transition.schema';
import { QuestOutbox, QuestOutboxSchema } from './schemas/quest-outbox.schema';

/**
 * #6403 Part 1. Records what the unlocked QuestOutbox callers return, which
 * rows they change, and which commands they send, on the code before the
 * data-access move. The callers are partner ingest, partner identity
 * reattribution, the phone-verified recovery insert in UserService, and
 * quest reconciliation (the missing-outbox repair and the retryable requeue).
 *
 * Dates are frozen by the recorded-app harness. Generated outbox ids are
 * omitted from row effects and from the recorded commands, so a second
 * recording of the same code is byte-identical.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const PARTNER_USER_ID = new Types.ObjectId('640300000000000000000003');
const MEMBER_ID = new Types.ObjectId('640300000000000000000001');
const REFERRER_ID = new Types.ObjectId('640300000000000000000002');
const RETRY_OLD_ID = new Types.ObjectId('640300000000000000000011');
const RETRY_NEW_ID = new Types.ObjectId('640300000000000000000012');
const PENDING_ID = new Types.ObjectId('640300000000000000000013');
const TRANSITION_MISSING_ID = new Types.ObjectId('640300000000000000000021');
const TRANSITION_PRESENT_ID = new Types.ObjectId('640300000000000000000022');
const LEGACY_OUTBOX_ID = new Types.ObjectId('640300000000000000000031');
const EXACT_OUTBOX_ID = new Types.ObjectId('640300000000000000000032');
const PRESENT_OUTBOX_ID = new Types.ObjectId('640300000000000000000033');
const RECEIPT_NEW_ID = new Types.ObjectId('640300000000000000000041');
const RECEIPT_HELD_ID = new Types.ObjectId('640300000000000000000042');

const OCCURRED_AT = '2026-11-15T05:00:00.000Z';
const EARLY = new Date('2026-11-01T00:00:00.000Z');
const LATER = new Date('2026-11-02T00:00:00.000Z');

type PartnerConfig = NonNullable<
  Awaited<ReturnType<PartnerRegistryService['getByKey']>>
>;

const partnerConfig: PartnerConfig = {
  partner_key: 'minipay',
  display_name: 'MiniPay',
  status: 'live',
  identity: { primary: 'partner_user_id' },
  auth_mode: 'hmac',
  deeplink_key: 'minipay',
  daily_point_cap: null,
  config_revision: 3,
  chain_config: {
    chain_id: 42220,
    confirmations: 1,
    token_allowlist: [],
  },
  ingest_limits: {
    max_batch: 100,
    max_body_bytes: 262144,
    replay_window_hours: 24,
  },
  actions: [
    {
      action_key: 'signup',
      verification_mode: 'first_party',
      rank_bearing: false,
      value_kind: 'count',
      settlement_hold_hours: 0,
      per_user_cap: 1,
      enabled: true,
    },
  ],
} as PartnerConfig;

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

/** Extended JSON. Session fields never reach this function. */
function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (value instanceof Map) {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of value) out[String(key)] = plain(inner);
    return out;
  }
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (
    value &&
    typeof value === 'object' &&
    typeof (value as { toBSON?: unknown }).toBSON === 'function'
  ) {
    const unboxed = (value as { toBSON(): unknown }).toBSON();
    if (unboxed !== value) return plain(unboxed);
  }
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const boxed = value as { _bsontype?: string; toString?: () => string };
    if (boxed._bsontype === 'Long' || boxed._bsontype === 'Int32') {
      return boxed.toString?.();
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = plain(inner);
    }
    return out;
  }
  return value;
}

/** Drop generated ids. The unique key and the payload stay. */
function withoutGeneratedId(value: unknown): unknown {
  const plainValue = plain(value);
  if (!plainValue || typeof plainValue !== 'object') return plainValue;
  if (Array.isArray(plainValue)) return plainValue.map(withoutGeneratedId);
  const copy: Record<string, unknown> = {
    ...(plainValue as Record<string, unknown>),
  };
  delete copy._id;
  if (copy.$setOnInsert && typeof copy.$setOnInsert === 'object') {
    const setOnInsert = {
      ...(copy.$setOnInsert as Record<string, unknown>),
    };
    delete setOnInsert._id;
    copy.$setOnInsert = setOnInsert;
  }
  return copy;
}

type CommandEvent = {
  commandName: string;
  command: Record<string, unknown>;
};

/**
 * The quest_outbox commands one step sends: filter, update, documents,
 * projection, sort and limit. `lsid` and the database name stay out, and so
 * does a generated `_id`.
 */
function outboxCommands(connection: () => Connection) {
  const seen: unknown[] = [];
  let listener: ((event: CommandEvent) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        const command = event.command;
        const collection =
          command.insert ?? command.find ?? command.update ?? command.delete;
        if (collection !== 'quest_outbox') return;
        // The row-effect reader scans the collection with an empty filter
        // while this listener is still attached. That scan is not a caller.
        if (
          event.commandName === 'find' &&
          command.filter &&
          typeof command.filter === 'object' &&
          !Array.isArray(command.filter) &&
          Object.keys(command.filter as object).length === 0
        ) {
          return;
        }
        if (event.commandName === 'insert') {
          seen.push({
            insert: 'quest_outbox',
            documents: withoutGeneratedId(command.documents),
            ordered: command.ordered === true,
          });
          return;
        }
        if (event.commandName === 'find') {
          seen.push({
            find: 'quest_outbox',
            filter: plain(command.filter),
            projection: plain(command.projection ?? null),
            sort: plain(command.sort ?? null),
            limit: command.limit ?? null,
          });
          return;
        }
        if (event.commandName === 'update') {
          const updates = Array.isArray(command.updates) ? command.updates : [];
          seen.push({
            update: 'quest_outbox',
            updates: updates.map((entry) => {
              const row = entry as {
                q?: unknown;
                u?: unknown;
                upsert?: unknown;
                multi?: unknown;
              };
              return {
                q: plain(row.q),
                u: withoutGeneratedId(row.u),
                upsert: row.upsert === true,
                multi: row.multi === true,
              };
            }),
            ordered: command.ordered === true,
          });
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
    },
  };
}

@Controller('recorded/quest-outbox')
class QuestOutboxRecordedController {
  constructor(
    private readonly ingest: PartnerIngestService,
    private readonly reattribute: PartnerIdentityReattributionService,
    private readonly users: UserService,
    private readonly reconciliation: QuestReconciliationService,
  ) {}

  @Post('ingest')
  ingestEvents(
    @Body()
    body: {
      env?: 'live' | 'sandbox';
      events: Array<Record<string, unknown>>;
    },
  ): Promise<PartnerIngestBatchResult> {
    return this.ingest.ingestBatch({
      partner: {
        partner_key: 'minipay',
        credential_id: 'pk_recorded',
        env: body.env === 'sandbox' ? 'sandbox' : 'live',
      },
      events: body.events as never,
    });
  }

  @Post('reattribute')
  async reattributeOne(
    @Body() body: { externalUserId: string },
  ): Promise<{ promoted: number }> {
    const promoted = await this.reattribute.reattributeQuarantined({
      userId: PARTNER_USER_ID,
      provider: 'minipay',
      externalUserId: body.externalUserId,
    });
    return { promoted };
  }

  @Post('claim-phone')
  async claimPhone(@Body() body: { userId: string; phone: string }): Promise<{
    id: string | null;
    mobile: string | null;
    referred_by: string | null;
  }> {
    const updated = await this.users.claimVerifiedPhone(
      body.userId,
      body.phone,
    );
    if (!updated) {
      return { id: null, mobile: null, referred_by: null };
    }
    const row = updated as {
      _id?: Types.ObjectId;
      mobile?: string;
      referred_by?: string;
    };
    return {
      id: row._id ? String(row._id) : null,
      mobile: row.mobile ?? null,
      referred_by: row.referred_by ?? null,
    };
  }

  @Post('reconcile-missing')
  async reconcileMissing(
    @Body() body: { limit?: number },
  ): Promise<{ repaired: number }> {
    const repaired = await this.reconciliation.reconcileMissingOutbox(
      body.limit ?? 10,
    );
    return { repaired };
  }

  @Post('requeue')
  async requeue(
    @Body() body: { limit?: number },
  ): Promise<{ requeued: number }> {
    const requeued = await this.reconciliation.requeueRetryable(
      body.limit ?? 10,
    );
    return { requeued };
  }
}

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: QuestOutbox.name, schema: QuestOutboxSchema },
      { name: PartnerApp.name, schema: PartnerAppSchema },
      { name: PartnerCredential.name, schema: PartnerCredentialSchema },
      { name: PartnerEventReceipt.name, schema: PartnerEventReceiptSchema },
      {
        name: PartnerCircuitBreakerEvent.name,
        schema: PartnerCircuitBreakerEventSchema,
      },
      // #7669 gave MongoPartnerAdapter this model; without it the module
      // does not boot and every step fails before it replays.
      { name: PartnerChainClaim.name, schema: PartnerChainClaimSchema },
      { name: User.name, schema: UserSchema },
      {
        name: QuestAccountTransition.name,
        schema: QuestAccountTransitionSchema,
      },
      {
        name: QuestConversionTransition.name,
        schema: QuestConversionTransitionSchema,
      },
    ]),
  ],
  controllers: [QuestOutboxRecordedController],
  providers: [
    PartnerIngestService,
    PartnerIdentityReattributionService,
    PARTNER_PORT_PROVIDER,
    {
      provide: QuestOutboxPort,
      useFactory: (outbox: Model<QuestOutbox>) =>
        new MongoQuestOutboxAdapter(outbox as never),
      inject: [getModelToken(QuestOutbox.name)],
    },
    {
      provide: PartnerRegistryService,
      useValue: {
        getByKey: () => Promise.resolve(partnerConfig),
      },
    },
    {
      provide: UserIdentityService,
      useValue: {
        findByProviderExternal: (_provider: string, external: string) =>
          Promise.resolve(
            external === 'known-user' ? { user_id: PARTNER_USER_ID } : null,
          ),
      },
    },
    {
      provide: PartnerCircuitBreakerService,
      useValue: {
        evaluate: () => Promise.resolve({ outcome: 'accept' as const }),
      },
    },
    {
      provide: UserService,
      useFactory: (
        users: Model<User>,
        outbox: Model<QuestOutbox>,
        port: QuestOutboxPort,
      ) =>
        new UserService(
          users,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          {} as never,
          outbox as never,
          port,
        ),
      inject: [
        getModelToken(User.name),
        getModelToken(QuestOutbox.name),
        QuestOutboxPort,
      ],
    },
    {
      provide: QuestReconciliationService,
      useFactory: (
        connection: Connection,
        accounts: Model<QuestAccountTransition>,
        conversions: Model<QuestConversionTransition>,
        port: QuestOutboxPort,
      ) =>
        new QuestReconciliationService(
          new MongoQuestReconciliationAdapter(
            connection,
            accounts as never,
            conversions as never,
            {} as never,
            {} as never,
            {} as never,
          ),
          port,
          {} as never,
          {
            enabled: true,
            assertReady: () => Promise.resolve({ supported: true }),
          } as never,
        ),
      inject: [
        getConnectionToken(),
        getModelToken(QuestAccountTransition.name),
        getModelToken(QuestConversionTransition.name),
        QuestOutboxPort,
      ],
    },
  ],
})
class QuestOutboxRecordedModule {}

const post = (path: string, body: unknown): RecordedRequest => ({
  method: 'POST',
  path,
  headers: { 'content-type': 'application/json' },
  body,
});

function signupEvent(eventId: string) {
  return {
    event_id: eventId,
    action_key: 'signup',
    occurred_at: OCCURRED_AT,
    external_user_id: 'known-user',
  };
}

describeLocalMongo(
  'QuestOutbox caller outputs and row effects, recorded (#6403 Part 1)',
  () => {
    const connRef = (): Connection => connection();
    const { replay, connection } = useRecordedApp(
      'quest-outbox',
      baseMongoUri!,
      {
        modules: [QuestOutboxRecordedModule],
        guards: [],
        user: { sub: 'recorder' },
        mongo: { monitorCommands: true },
        effects: {
          outbox: changedRowsIn(connRef, 'quest_outbox', {
            omitInsertedId: true,
          }),
          receipts: changedRowsIn(connRef, 'partner_event_receipts', {
            omitInsertedId: true,
          }),
          users: changedRowsIn(connRef, 'users'),
          outboxCommands: outboxCommands(connRef),
        },
      },
    );

    const outbox = () => connection().model(QuestOutbox.name);
    const receipts = () => connection().model(PartnerEventReceipt.name);
    const users = () => connection().model(User.name);
    const accounts = () => connection().model(QuestAccountTransition.name);

    beforeAll(async () => {
      await Promise.all(
        [outbox(), receipts(), users(), accounts()].map((model) =>
          model.createIndexes(),
        ),
      );
    });

    beforeEach(async () => {
      await Promise.all(
        [outbox(), receipts(), users(), accounts()].map((model) =>
          model.deleteMany({}),
        ),
      );
    });

    const outboxRow = (
      id: Types.ObjectId,
      sourceEventId: string,
      extras: Record<string, unknown> = {},
    ) =>
      outbox().create({
        _id: id,
        source_type: extras.source_type ?? 'partner_action',
        source_event_id: sourceEventId,
        aggregate_id: 'recorded-aggregate',
        event_type: 'partner_action_recorded',
        transition_version: 1,
        occurred_at: EARLY,
        payload: { user_id: 'recorded' },
        status: extras.status ?? 'pending',
        attempts: 0,
        available_at: extras.available_at ?? EARLY,
      });

    it('01-partner-live-accept', () =>
      replay(
        '01-partner-live-accept',
        post('/recorded/quest-outbox/ingest', {
          events: [signupEvent('evt-accept')],
        }),
      ));

    it('02-partner-same-batch-duplicate', () =>
      replay(
        '02-partner-same-batch-duplicate',
        post('/recorded/quest-outbox/ingest', {
          events: [signupEvent('evt-dup'), signupEvent('evt-dup')],
        }),
      ));

    it('03-partner-exact-outbox-exists', async () => {
      await outboxRow(EXACT_OUTBOX_ID, 'partner:minipay:evt-exact');
      await replay(
        '03-partner-exact-outbox-exists',
        post('/recorded/quest-outbox/ingest', {
          events: [signupEvent('evt-exact')],
        }),
      );
    });

    it('04-partner-legacy-prefix-exists', async () => {
      await outboxRow(LEGACY_OUTBOX_ID, 'partner:minipay:evt-legacy:v3');
      await replay(
        '04-partner-legacy-prefix-exists',
        post('/recorded/quest-outbox/ingest', {
          events: [signupEvent('evt-legacy')],
        }),
      );
    });

    it('05-partner-sandbox-no-outbox', () =>
      replay(
        '05-partner-sandbox-no-outbox',
        post('/recorded/quest-outbox/ingest', {
          env: 'sandbox',
          events: [signupEvent('evt-sandbox')],
        }),
      ));

    it('06-reattribute-mints-outbox', async () => {
      await receipts().create({
        _id: RECEIPT_NEW_ID,
        partner_key: 'minipay',
        credential_env: 'live',
        event_id: 'evt-pre-link',
        action_key: 'signup',
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: null,
        identity_provider: 'minipay',
        external_user_id: 'known-user',
        occurred_at: EARLY,
        config_revision: 3,
      });
      await replay(
        '06-reattribute-mints-outbox',
        post('/recorded/quest-outbox/reattribute', {
          externalUserId: 'known-user',
        }),
      );
    });

    it('07-reattribute-outbox-already-there', async () => {
      await outboxRow(EXACT_OUTBOX_ID, 'partner:minipay:evt-pre-link');
      await receipts().create({
        _id: RECEIPT_HELD_ID,
        partner_key: 'minipay',
        credential_env: 'live',
        event_id: 'evt-pre-link',
        action_key: 'signup',
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: null,
        identity_provider: 'minipay',
        external_user_id: 'known-user',
        occurred_at: EARLY,
        config_revision: 3,
      });
      await replay(
        '07-reattribute-outbox-already-there',
        post('/recorded/quest-outbox/reattribute', {
          externalUserId: 'known-user',
        }),
      );
    });

    it('08-phone-recovery-inserts', async () => {
      await users().create({
        _id: MEMBER_ID,
        id_firebase: 'recorded-member',
        referred_by: REFERRER_ID.toHexString(),
      });
      await replay(
        '08-phone-recovery-inserts',
        post('/recorded/quest-outbox/claim-phone', {
          userId: MEMBER_ID.toHexString(),
          phone: '+66812345678',
        }),
      );
    });

    it('09-phone-recovery-second-time', async () => {
      await users().create({
        _id: MEMBER_ID,
        id_firebase: 'recorded-member',
        referred_by: REFERRER_ID.toHexString(),
        mobile: '+66812345678',
        verified_phone_e164: '+66812345678',
      });
      await outbox().create({
        _id: PRESENT_OUTBOX_ID,
        source_type: 'account_registration',
        source_event_id: `account:${MEMBER_ID.toHexString()}:phone_verified:v1`,
        aggregate_id: MEMBER_ID.toHexString(),
        event_type: 'phone_verified',
        transition_version: 2,
        occurred_at: EARLY,
        payload: {
          user_id: MEMBER_ID.toHexString(),
          referrer_id: REFERRER_ID.toHexString(),
          base_referral_reconciliation_required: true,
        },
        status: 'pending',
        attempts: 0,
        available_at: EARLY,
      });
      await replay(
        '09-phone-recovery-second-time',
        post('/recorded/quest-outbox/claim-phone', {
          userId: MEMBER_ID.toHexString(),
          phone: '+66812345678',
        }),
      );
    });

    it('10-phone-without-referrer', async () => {
      await users().create({
        _id: MEMBER_ID,
        id_firebase: 'recorded-member',
      });
      await replay(
        '10-phone-without-referrer',
        post('/recorded/quest-outbox/claim-phone', {
          userId: MEMBER_ID.toHexString(),
          phone: '+66812345678',
        }),
      );
    });

    it('11-reconcile-missing-outbox', async () => {
      await accounts().create({
        _id: TRANSITION_MISSING_ID,
        transition_id: 'account:recorded-user:created:v1',
        user_id: MEMBER_ID,
        version: 1,
        registration_source: 'firebase_google',
        occurred_at: EARLY,
        payload_hash: 'recorded-hash',
      });
      await replay(
        '11-reconcile-missing-outbox',
        post('/recorded/quest-outbox/reconcile-missing', { limit: 10 }),
      );
    });

    it('12-reconcile-outbox-present', async () => {
      await accounts().create({
        _id: TRANSITION_PRESENT_ID,
        transition_id: 'account:recorded-present:created:v1',
        user_id: MEMBER_ID,
        version: 1,
        registration_source: 'line',
        occurred_at: EARLY,
        payload_hash: 'recorded-hash-present',
      });
      await outbox().create({
        _id: PRESENT_OUTBOX_ID,
        source_type: 'account_registration',
        source_event_id: 'account:recorded-present:created:v1',
        aggregate_id: MEMBER_ID.toHexString(),
        event_type: 'account_created',
        transition_version: 1,
        occurred_at: EARLY,
        payload: { user_id: MEMBER_ID.toHexString() },
        status: 'pending',
        attempts: 0,
        available_at: EARLY,
      });
      await replay(
        '12-reconcile-outbox-present',
        post('/recorded/quest-outbox/reconcile-missing', { limit: 10 }),
      );
    });

    it('13-requeue-retryable-only', async () => {
      await outboxRow(RETRY_OLD_ID, 'retry-old', {
        source_type: 'account_registration',
        status: 'retryable',
        available_at: EARLY,
      });
      await outboxRow(PENDING_ID, 'pending-row', {
        source_type: 'account_registration',
        status: 'pending',
        available_at: EARLY,
      });
      await replay(
        '13-requeue-retryable-only',
        post('/recorded/quest-outbox/requeue', { limit: 10 }),
      );
    });

    it('14-requeue-limit-one', async () => {
      await outboxRow(RETRY_OLD_ID, 'retry-old', {
        source_type: 'account_registration',
        status: 'retryable',
        available_at: EARLY,
      });
      await outboxRow(RETRY_NEW_ID, 'retry-new', {
        source_type: 'account_registration',
        status: 'retryable',
        available_at: LATER,
      });
      await replay(
        '14-requeue-limit-one',
        post('/recorded/quest-outbox/requeue', { limit: 1 }),
      );
    });
  },
);
