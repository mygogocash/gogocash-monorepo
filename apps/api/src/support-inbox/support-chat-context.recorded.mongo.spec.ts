import path from 'node:path';

import { HttpException } from '@nestjs/common';
import mongoose, { Types, type Connection } from 'mongoose';

import {
  MissionOrder,
  MissionOrderSchema,
} from '../offer/schemas/missing-order.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from '../test-support/local-mongo-uri';
import { createFailingView } from '../test-support/mongo-port-contract';
import type { EffectSource } from '../test-support/recorded-response';
import { changedRowsIn } from '../test-support/recorded-rows';
import { recordedServiceCalls } from '../test-support/recorded-service-call';
import { Withdraw, WithdrawSchema } from '../withdraw/schemas/withdraw.schema';

import { SupportChatContextService } from './support-chat-context.service';
import { MongoSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.mongo.adapter';

/**
 * #6468 Part 2. The chat context card's ownership check and snapshot,
 * recorded on the code before the wake push moved. This service does not
 * move: `MissionOrder` stays a named exception for #6403 and `Withdraw` for
 * #6405. The recording pins what it answers, the one query each lookup sends
 * (filter, projection and limit), and the fields it never copies, so a later
 * part cannot change them unseen. It has no route; each step replays one
 * `resolve` call.
 *
 * Commands drop `$db`, `lsid` and `txnNumber`. A store error's message names
 * the database, which changes every run, so that name is rewritten to
 * `recorded_db` before the compare.
 */
const FROZEN = new Date('2026-11-15T05:00:00.000Z');
const MEMBER = '64b0000000000000000000a1';
const OTHER_MEMBER = '64b0000000000000000000a2';
const ORDER_OWN = '64b0000000000000000000d1';
const ORDER_OWN_NO_PURCHASE = '64b0000000000000000000d2';
const ORDER_OWN_PADDED = '64b0000000000000000000d3';
const ORDER_OTHERS = '64b0000000000000000000d4';
const ORDER_ABSENT = '64b0000000000000000000d9';
const WITHDRAW_OWN = '64b0000000000000000000e1';
const WITHDRAW_OTHERS = '64b0000000000000000000e2';
const WITHDRAW_ABSENT = '64b0000000000000000000e9';
const ORDERS = 'missionorders';
const WITHDRAWS = 'withdraws';
const FAILING_ORDERS = 'missionorders_failing';
const FAILING_ORDERS_SOURCE = 'missionorders_failing_source';
const FAILING_WITHDRAWS = 'withdraws_failing';
const FAILING_WITHDRAWS_SOURCE = 'withdraws_failing_source';
const KEPT_COLLECTIONS = [
  ORDERS,
  WITHDRAWS,
  FAILING_ORDERS,
  FAILING_WITHDRAWS,
] as const;
const DROPPED_COMMAND_FIELDS = new Set([
  '$clusterTime',
  '$db',
  '$readPreference',
  'lsid',
  'txnNumber',
]);
const COLLECTION_KEYS = ['find', 'count', 'aggregate', 'update', 'delete'];

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

/** Extended JSON, keys sorted, so a second run records the same bytes. */
function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const boxed = value as { _bsontype?: string; toString?: () => string };
    if (boxed._bsontype && typeof boxed.toString === 'function') {
      return { $bson: boxed._bsontype, value: boxed.toString() };
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = plain((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function commandCollection(
  command: Record<string, unknown>,
): string | undefined {
  for (const key of COLLECTION_KEYS) {
    const value = command[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

/** Driver commands against the kept collections, in order, without session fields. */
function keptCommands(connection: () => Connection): EffectSource {
  const names = new Set<string>(KEPT_COLLECTIONS);
  const seen: unknown[] = [];
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        if (event.commandName === 'getMore') return;
        const collection = commandCollection(event.command);
        if (!collection || !names.has(collection)) return;
        const kept: Record<string, unknown> = {
          commandName: event.commandName,
        };
        for (const key of Object.keys(event.command).sort()) {
          if (DROPPED_COMMAND_FIELDS.has(key)) continue;
          kept[key] = plain(event.command[key]);
        }
        seen.push(kept);
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      return seen.splice(0);
    },
  };
}

describeLocalMongo('support chat context, recorded (#6468 Part 2)', () => {
  jest.setTimeout(120_000);
  let connection: Connection;
  let database = '';
  let service: SupportChatContextService;
  let failing: SupportChatContextService;

  // The step's row changes are read through a second connection that does not
  // monitor commands, so the harness's own reads stay out of the commands.
  let reader: Connection;
  const readerConn = () => reader;
  const conn = () => connection;
  const replay = recordedServiceCalls(
    path.join(__dirname, '../test-support/recorded/support-chat-context'),
    {
      effects: {
        orders: changedRowsIn(readerConn, ORDERS),
        withdraws: changedRowsIn(readerConn, WITHDRAWS),
        commands: keptCommands(conn),
      },
    },
  );

  function scrub(message: string): string {
    return database.length > 0
      ? message.split(database).join('recorded_db')
      : message;
  }

  async function settle(
    run: () => Promise<unknown>,
  ): Promise<Record<string, unknown>> {
    try {
      return { ok: true, value: await run() };
    } catch (error) {
      if (error instanceof HttpException) {
        return {
          ok: false,
          name: error.constructor.name,
          status: error.getStatus(),
          response: error.getResponse(),
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        name: error instanceof Error ? error.name : 'unknown',
        message: scrub(message),
      };
    }
  }

  beforeAll(async () => {
    jest.useFakeTimers({
      now: FROZEN,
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
    database = `recorded_support_chat_context_${process.pid}_${Date.now()}`;
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    reader = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
      })
      .asPromise();
    const orders = connection.model(MissionOrder.name, MissionOrderSchema);
    const withdraws = connection.model(Withdraw.name, WithdrawSchema);
    await orders.createCollection();
    await withdraws.createCollection();
    await connection.db!.createCollection(FAILING_ORDERS_SOURCE);
    await connection.db!.createCollection(FAILING_WITHDRAWS_SOURCE);
    await createFailingView(connection, FAILING_ORDERS_SOURCE, FAILING_ORDERS);
    await createFailingView(
      connection,
      FAILING_WITHDRAWS_SOURCE,
      FAILING_WITHDRAWS,
    );
    const failingOrdersSchema = MissionOrderSchema.clone();
    failingOrdersSchema.set('collection', FAILING_ORDERS);
    const failingOrders = connection.model(
      'MissionOrderFailing',
      failingOrdersSchema,
      FAILING_ORDERS,
    );
    const failingWithdrawsSchema = WithdrawSchema.clone();
    failingWithdrawsSchema.set('collection', FAILING_WITHDRAWS);
    const failingWithdraws = connection.model(
      'WithdrawFailing',
      failingWithdrawsSchema,
      FAILING_WITHDRAWS,
    );
    for (const [model, name] of [
      [orders, ORDERS],
      [withdraws, WITHDRAWS],
      [failingOrders, FAILING_ORDERS],
      [failingWithdraws, FAILING_WITHDRAWS],
    ] as const) {
      if (model.collection.name !== name) {
        throw new Error(`${name} collection is ${model.collection.name}`);
      }
    }
    const created = new Date('2026-11-10T08:30:00.000Z');
    const purchased = new Date('2026-11-09T12:00:00.000Z');
    await orders.collection.insertMany([
      {
        _id: new Types.ObjectId(ORDER_OWN),
        user_id: new Types.ObjectId(MEMBER),
        offer_id: new Types.ObjectId('64b0000000000000000000f1'),
        offer_snapshot: {
          source: 'involve',
          provider_offer_id: 7,
          name: 'Lazada',
        },
        customer_snapshot: {
          name: 'private-name-value',
          email: 'private-email-value',
          phone: 'private-phone-value',
        },
        order_id: 'ORDER-99881',
        order_amount: 1250.5,
        remarks: 'Never copied into a snapshot.',
        evidence_refs: ['evidence-1'],
        status: 'pending',
        currency: 'THB',
        purchase_date: purchased,
        createdAt: created,
        updatedAt: created,
        __v: 0,
      },
      {
        _id: new Types.ObjectId(ORDER_OWN_NO_PURCHASE),
        user_id: new Types.ObjectId(MEMBER),
        offer_id: new Types.ObjectId('64b0000000000000000000f1'),
        offer_snapshot: {
          source: 'involve',
          provider_offer_id: 8,
          name: 'Shopee',
        },
        status: 'approved',
        currency: 'THB',
        createdAt: created,
        updatedAt: created,
        __v: 0,
      },
      {
        _id: new Types.ObjectId(ORDER_OWN_PADDED),
        user_id: new Types.ObjectId(MEMBER),
        offer_id: new Types.ObjectId('64b0000000000000000000f1'),
        offer_snapshot: {
          source: 'involve',
          provider_offer_id: 9,
          name: '  Padded Shop  ',
        },
        status: '  rejected  ',
        currency: '   ',
        purchase_date: purchased,
        createdAt: created,
        updatedAt: created,
        __v: 0,
      },
      {
        _id: new Types.ObjectId(ORDER_OTHERS),
        user_id: new Types.ObjectId(OTHER_MEMBER),
        offer_id: new Types.ObjectId('64b0000000000000000000f1'),
        offer_snapshot: {
          source: 'involve',
          provider_offer_id: 10,
          name: 'Other Member Shop',
        },
        status: 'pending',
        currency: 'THB',
        purchase_date: purchased,
        createdAt: created,
        updatedAt: created,
        __v: 0,
      },
    ]);
    await withdraws.collection.insertMany([
      {
        _id: new Types.ObjectId(WITHDRAW_OWN),
        user_id: new Types.ObjectId(MEMBER),
        status: 'pending',
        currency: 'USDC',
        amount: 42.5,
        address: 'private-destination-value',
        createdAt: created,
        updatedAt: created,
        __v: 0,
      },
      {
        _id: new Types.ObjectId(WITHDRAW_OTHERS),
        user_id: new Types.ObjectId(OTHER_MEMBER),
        status: 'approved',
        currency: 'USDC',
        createdAt: created,
        updatedAt: created,
        __v: 0,
      },
    ]);
    service = new SupportChatContextService(
      new MongoSupportInboxMemberRecordsAdapter(
        orders as never,
        withdraws as never,
        undefined as never,
      ),
    );
    failing = new SupportChatContextService(
      new MongoSupportInboxMemberRecordsAdapter(
        failingOrders as never,
        failingWithdraws as never,
        undefined as never,
      ),
    );
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await reader?.close();
    await connection?.close();
    jest.useRealTimers();
    const orphans = replay.unreplayed();
    if (orphans.length > 0) {
      throw new Error(`No step replayed ${orphans.join(', ')}`);
    }
  });

  const resolve = (
    target: SupportChatContextService,
    userId: string,
    type: string,
    refId: string,
  ) =>
    settle(() =>
      target.resolve(userId, { type: type as never, ref_id: refId }),
    );

  it('01-missing-order-found', async () => {
    const call = { userId: MEMBER, type: 'missing_order', ref_id: ORDER_OWN };
    await replay('01-missing-order-found', call, () =>
      resolve(service, MEMBER, 'missing_order', ORDER_OWN),
    );
  });

  it('02-missing-order-without-purchase-date-uses-created-at', async () => {
    const call = {
      userId: MEMBER,
      type: 'missing_order',
      ref_id: ORDER_OWN_NO_PURCHASE,
    };
    await replay(
      '02-missing-order-without-purchase-date-uses-created-at',
      call,
      () => resolve(service, MEMBER, 'missing_order', ORDER_OWN_NO_PURCHASE),
    );
  });

  it('03-missing-order-padded-text-is-trimmed-and-blank-is-null', async () => {
    const call = {
      userId: MEMBER,
      type: 'missing_order',
      ref_id: ORDER_OWN_PADDED,
    };
    await replay(
      '03-missing-order-padded-text-is-trimmed-and-blank-is-null',
      call,
      () => resolve(service, MEMBER, 'missing_order', ORDER_OWN_PADDED),
    );
  });

  it('04-missing-order-of-another-member', async () => {
    const call = {
      userId: MEMBER,
      type: 'missing_order',
      ref_id: ORDER_OTHERS,
    };
    await replay('04-missing-order-of-another-member', call, () =>
      resolve(service, MEMBER, 'missing_order', ORDER_OTHERS),
    );
  });

  it('05-missing-order-absent', async () => {
    const call = {
      userId: MEMBER,
      type: 'missing_order',
      ref_id: ORDER_ABSENT,
    };
    await replay('05-missing-order-absent', call, () =>
      resolve(service, MEMBER, 'missing_order', ORDER_ABSENT),
    );
  });

  it('06-withdrawal-found', async () => {
    const call = { userId: MEMBER, type: 'withdrawal', ref_id: WITHDRAW_OWN };
    await replay('06-withdrawal-found', call, () =>
      resolve(service, MEMBER, 'withdrawal', WITHDRAW_OWN),
    );
  });

  it('07-withdrawal-of-another-member', async () => {
    const call = {
      userId: MEMBER,
      type: 'withdrawal',
      ref_id: WITHDRAW_OTHERS,
    };
    await replay('07-withdrawal-of-another-member', call, () =>
      resolve(service, MEMBER, 'withdrawal', WITHDRAW_OTHERS),
    );
  });

  it('08-withdrawal-absent', async () => {
    const call = {
      userId: MEMBER,
      type: 'withdrawal',
      ref_id: WITHDRAW_ABSENT,
    };
    await replay('08-withdrawal-absent', call, () =>
      resolve(service, MEMBER, 'withdrawal', WITHDRAW_ABSENT),
    );
  });

  it('09-member-id-is-not-24-hex', async () => {
    const call = {
      userId: `${MEMBER}0`,
      type: 'missing_order',
      ref_id: ORDER_OWN,
    };
    await replay('09-member-id-is-not-24-hex', call, () =>
      resolve(service, `${MEMBER}0`, 'missing_order', ORDER_OWN),
    );
  });

  it('10-reference-id-is-not-24-hex', async () => {
    const call = {
      userId: MEMBER,
      type: 'withdrawal',
      ref_id: WITHDRAW_OWN.slice(1),
    };
    await replay('10-reference-id-is-not-24-hex', call, () =>
      resolve(service, MEMBER, 'withdrawal', WITHDRAW_OWN.slice(1)),
    );
  });

  it('11-capital-hex-ids-are-accepted', async () => {
    const call = {
      userId: MEMBER.toUpperCase(),
      type: 'missing_order',
      ref_id: ORDER_OWN.toUpperCase(),
    };
    await replay('11-capital-hex-ids-are-accepted', call, () =>
      resolve(
        service,
        MEMBER.toUpperCase(),
        'missing_order',
        ORDER_OWN.toUpperCase(),
      ),
    );
  });

  it('12-unknown-context-type', async () => {
    const call = { userId: MEMBER, type: 'conversion', ref_id: ORDER_OWN };
    await replay('12-unknown-context-type', call, () =>
      resolve(service, MEMBER, 'conversion', ORDER_OWN),
    );
  });

  it('13-missing-order-store-down', async () => {
    const call = { userId: MEMBER, type: 'missing_order', ref_id: ORDER_OWN };
    await replay('13-missing-order-store-down', call, () =>
      resolve(failing, MEMBER, 'missing_order', ORDER_OWN),
    );
  });

  it('14-withdrawal-store-down', async () => {
    const call = { userId: MEMBER, type: 'withdrawal', ref_id: WITHDRAW_OWN };
    await replay('14-withdrawal-store-down', call, () =>
      resolve(failing, MEMBER, 'withdrawal', WITHDRAW_OWN),
    );
  });
});
