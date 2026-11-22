import { HttpException, Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';

import { TrackingTap, TrackingTapSchema } from './schemas/tracking-tap.schema';
import { MongoTrackingTapDropCountAdapter } from './tracking-tap-drop-count.mongo.adapter';
import { TrackingTapMemberDataService } from './tracking-tap-member-data.service';
import { MongoTrackingTapAdapter } from './tracking-tap.mongo.adapter';
import {
  TRACKING_TAP_MAX_IN_FLIGHT,
  TrackingTapService,
  type TrackingTapContext,
} from './tracking-tap.service';

/**
 * #6398 Part 1. The commands the two tracking-tap services send, recorded on
 * the code before it moves behind the data-access layer. The services have no
 * route, so each public method that reaches the database is replayed on a real
 * MongoDB (`npm run test:mongo`; skipped unless QA_LOCAL_MONGO_URI is a
 * loopback URI) and compared with a file under
 * `src/test-support/recorded/tracking-tap/`: the call, what it answered, the
 * Nest log lines, the driver commands on `tracking_taps`,
 * `tracking_tap_drop_counts` and `offers`, and the rows left behind.
 *
 * The clock is frozen at 12:00 on 15 Nov 2026 in Bangkok. A failing store is a
 * stand-in model that rejects every call with "mongo down"; where the Part
 * moves the services onto ports, the stand-in is wrapped in the adapter.
 * `recordedServiceCalls` keeps no `maxTimeMS`, so the time limits are pinned
 * by the adapter spec instead.
 */
const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
const NOW_MS = RECORDED_NOW.getTime();
const USER = '64b000000000000000000001';
const OTHER = '64b000000000000000000002';
const NOBODY = '64b0000000000000000000ff';
const T_SUCCESS = '65f000000000000000000a01';
const T_FAILURE = '65f000000000000000000a02';
const T_RACE = '65f000000000000000000a03';
const T_HOLD = '65f000000000000000000a04';
const T_READ_FAIL = '65f000000000000000000a05';
const T_GONE = '65f000000000000000000aff';
const FIXED_IDS = new Set([T_SUCCESS, T_FAILURE, T_RACE, T_HOLD, T_READ_FAIL]);
const SLOT_ENV = 'TRACKING_TAP_ID_SLOT_ENABLED';
const LINK = `https://invl.me/out?aff_sub=user_id%3A${USER}`;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const WATCHED = ['tracking_taps', 'tracking_tap_drop_counts', 'offers'];

describeLocalMongo(
  'tracking-tap services, recorded before the port (#6398 Part 1)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let taps: Model<unknown>;
    let offers: Model<unknown>;
    const stubDropCalls: unknown[] = [];

    const replay = recordedServiceCalls(
      `${__dirname}/../test-support/recorded/tracking-tap`,
      {
        effects: {
          logs: loggerLines(),
          commands: commandLog(() => connection, WATCHED),
          stubDropCalls: {
            begin() {
              stubDropCalls.length = 0;
            },
            end() {
              return stubDropCalls.splice(0);
            },
          },
          rows: {
            async begin() {
              return undefined;
            },
            async end() {
              const rows = (await taps
                .find()
                .lean()
                .exec()) as unknown as Array<Record<string, unknown>>;
              return rows
                .map((row) => {
                  const id = String(row._id);
                  const copy = { ...row };
                  if (FIXED_IDS.has(id)) copy._id = `fixed:${id}`;
                  else delete copy._id;
                  return copy;
                })
                .sort((a, b) =>
                  JSON.stringify(a) < JSON.stringify(b) ? -1 : 1,
                );
            },
          },
          dropRows: {
            async begin() {
              return undefined;
            },
            async end() {
              return connection
                .collection('tracking_tap_drop_counts')
                .find()
                .sort({ _id: 1 })
                .toArray();
            },
          },
        },
      },
    );

    const buildService = (tapModel: unknown = taps) =>
      new TrackingTapService(
        new MongoTrackingTapAdapter(tapModel as never, offers as never),
        new MongoTrackingTapDropCountAdapter(tapModel as never),
      );
    const buildMemberData = (tapModel: unknown = taps) =>
      new TrackingTapMemberDataService(
        new MongoTrackingTapAdapter(tapModel as never, offers as never),
      );

    async function tap(
      service: TrackingTapService,
      context: TrackingTapContext,
      failure?: unknown,
    ) {
      if (failure === undefined) service.recordSuccess(context);
      else service.recordFailure(context, failure);
      await service.flush();
    }

    /** Fills the in-flight cap with taps whose write never settles. */
    async function saturate(service: TrackingTapService, extra: number) {
      for (let i = 0; i < TRACKING_TAP_MAX_IN_FLIGHT + extra; i += 1) {
        service.recordSuccess({ flow: 'sponsor_go', partner: 'involve' });
      }
      await new Promise((resolve) => setImmediate(resolve));
    }

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_NOW,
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
      process.env[SLOT_ENV] = '1';
      const database = `recorded_tracking_tap_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      taps = model(connection, TrackingTap.name, TrackingTapSchema);
      offers = model(connection, Offer.name, OfferSchema);
      await taps.createCollection();
      await offers.createCollection();
      await offers.collection.insertMany([
        {
          offer_id: 4242,
          source: 'involve',
          countries_iso: ['TH', 'vn', 'SG', 7],
        },
        { offer_id: 4343, countries_iso: ['VN'] },
      ] as never);
    });

    afterAll(async () => {
      delete process.env[SLOT_ENV];
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    it('records the writes, the reads, the retention updates, the erasure and the drop counts', async () => {
      const service = buildService();

      // The tap write: every optional field, then the cached country.
      await replay(
        '01-success-every-field',
        { method: 'recordSuccess', flow: 'affiliate_tracking_link' },
        () =>
          caught(() =>
            tap(service, {
              flow: 'affiliate_tracking_link',
              partner: 'involve',
              userId: USER,
              offerId: 4242,
              merchantId: 7,
              shopId: ' shop-1 ',
              startedAtMs: NOW_MS - 25,
              client: { platform: 'android', version: '1.0.10' },
              tapId: new Types.ObjectId(T_SUCCESS),
            }),
          ),
      );
      await replay(
        '02-failure-country-cached',
        { method: 'recordFailure', flow: 'affiliate_tracking_link' },
        () =>
          caught(() =>
            tap(
              service,
              {
                flow: 'affiliate_tracking_link',
                partner: 'involve',
                userId: USER,
                offerId: 4242,
                startedAtMs: NOW_MS - 10,
                client: { platform: 'ios', version: '1.0.9' },
                tapId: new Types.ObjectId(T_FAILURE),
              },
              new HttpException(
                { code: 'OFFER_NOT_AVAILABLE', upstreamStatusCode: 503 },
                502,
              ),
            ),
          ),
      );
      await replay(
        '03-minimal-no-member-no-offer',
        { method: 'recordSuccess', flow: 'sponsor_go', partner: '' },
        () => caught(() => tap(service, { flow: 'sponsor_go', partner: '' })),
      );
      await replay(
        '04-bad-member-bad-client-offer-without-row',
        { method: 'recordSuccess', flow: 'involve_xtra_click' },
        () =>
          caught(async () => {
            await tap(service, {
              flow: 'involve_xtra_click',
              partner: 'accesstrade',
              userId: 'not-an-object-id',
              offerId: 99,
              shopId: 123,
              client: { platform: 'windows', version: '1.0.10<x>' } as never,
            });
            await tap(service, {
              flow: 'involve_manual_click',
              partner: 'involve',
              userId: OTHER,
              offerId: 4343,
              startedAtMs: NOW_MS - 5,
            });
          }),
      );
      await replay(
        '05-observe-failure-rethrows',
        { method: 'observe', flow: 'gototrack_activate' },
        () =>
          caught(async () => {
            try {
              await service.observe(
                {
                  flow: 'gototrack_activate',
                  partner: 'involve',
                  userId: USER,
                  startedAtMs: NOW_MS - 3,
                },
                Promise.reject(new Error('mint failed')),
              );
            } finally {
              await service.flush();
            }
          }),
      );
      await replay(
        '06-observe-success',
        { method: 'observe', flow: 'sponsor_go' },
        () =>
          caught(async () => {
            const value = await service.observe(
              {
                flow: 'sponsor_go',
                partner: 'accesstrade',
                userId: USER,
                startedAtMs: NOW_MS - 2,
              },
              Promise.resolve('value'),
            );
            await service.flush();
            return value;
          }),
      );
      for (const [name, id] of [
        ['07-seed-race-tap', T_RACE],
        ['08-seed-hold-tap', T_HOLD],
        ['09-seed-read-fail-tap', T_READ_FAIL],
      ] as const) {
        await replay(name, { method: 'recordSuccess', tapId: id }, () =>
          caught(() =>
            tap(service, {
              flow: 'involve_create_affiliate',
              partner: 'involve',
              userId: USER,
              startedAtMs: NOW_MS - 1,
              tapId: new Types.ObjectId(id),
            }),
          ),
        );
      }

      // The member's latest tap, for a poll's cached link.
      const poll = (offerId: number, userId: string, partner = 'involve') =>
        service.stampCachedLink(
          {
            flow: 'affiliate_tracking_link',
            partner,
            userId,
            offerId,
          },
          LINK,
        );
      await replay(
        '10-stamp-cached-link-found',
        { method: 'stampCachedLink', offerId: 4242 },
        () => caught(() => poll(4242, USER)),
      );
      await replay(
        '11-stamp-cached-link-none',
        { method: 'stampCachedLink', offerId: 1 },
        () => caught(() => poll(1, USER)),
      );
      await replay(
        '12-stamp-cached-link-bad-member',
        { method: 'stampCachedLink', userId: 'nope' },
        () => caught(() => poll(4242, 'nope')),
      );
      await replay(
        '13-stamp-cached-link-partner-without-slot',
        { method: 'stampCachedLink', partner: 'optimise' },
        () => caught(() => poll(4242, USER, 'optimise')),
      );

      // Whether the latest tap failed.
      const failed = (userId: string, offerId: number, windowMs: number) =>
        service.hasRecentFailure(userId, 'involve', offerId, windowMs);
      await replay(
        '14-recent-failure-true',
        { method: 'hasRecentFailure', windowMs: 30_000 },
        () => caught(() => failed(USER, 4242, 30_000)),
      );
      await replay(
        '15-recent-failure-other-offer',
        { method: 'hasRecentFailure', offerId: 1 },
        () => caught(() => failed(USER, 1, 30_000)),
      );
      await replay(
        '16-recent-failure-window-too-short',
        { method: 'hasRecentFailure', windowMs: 1 },
        () => caught(() => failed(USER, 4242, 1)),
      );
      await replay(
        '17-recent-failure-bad-member',
        { method: 'hasRecentFailure', userId: 'nope' },
        () => caught(() => failed('nope', 4242, 30_000)),
      );

      // The order link.
      const conversion = {
        conversion_id: 9,
        user_id: new Types.ObjectId(USER),
      };
      const link = (value: unknown, order: object = conversion) =>
        service.linkConversion(value, order);
      await replay(
        '18-link-conversion-own-member',
        { method: 'linkConversion', tap: T_SUCCESS },
        () => caught(() => link(`t_${T_SUCCESS}`)),
      );
      await replay(
        '19-link-conversion-other-member',
        { method: 'linkConversion', tap: T_SUCCESS, owner: OTHER },
        () =>
          caught(() =>
            link(`t_${T_SUCCESS}`, {
              conversion_id: 10,
              user_id: new Types.ObjectId(OTHER),
            }),
          ),
      );
      await replay(
        '20-link-conversion-failed-tap',
        { method: 'linkConversion', tap: T_FAILURE },
        () => caught(() => link(`t_${T_FAILURE}`)),
      );
      await replay(
        '21-link-conversion-unknown-tap',
        { method: 'linkConversion', tap: T_GONE },
        () => caught(() => link(`t_${T_GONE}`)),
      );
      await replay(
        '22-link-conversion-bare-id-reads-nothing',
        { method: 'linkConversion', tap: 'bare' },
        () => caught(() => link(T_SUCCESS)),
      );

      // The order state and the tap's deadline.
      const state = (
        id: unknown,
        key: string,
        next: 'open' | 'confirmed' | 'rejected' | null,
        at = RECORDED_NOW,
      ) => service.recordOrderState(id, key, next, at);
      const later = new Date(NOW_MS + 60 * 60 * 1000);
      await replay(
        '23-order-state-first-open',
        { method: 'recordOrderState', key: 'involve:default:1' },
        () => caught(() => state(T_SUCCESS, 'involve:default:1', 'open')),
      );
      await replay(
        '24-order-state-second-open',
        { method: 'recordOrderState', key: 'involve:default:2' },
        () => caught(() => state(T_SUCCESS, 'involve:default:2', 'open')),
      );
      await replay(
        '25-order-state-one-confirmed-one-open',
        { method: 'recordOrderState', key: 'involve:default:1' },
        () => caught(() => state(T_SUCCESS, 'involve:default:1', 'confirmed')),
      );
      await replay(
        '26-order-state-last-final-sets-deadline',
        { method: 'recordOrderState', key: 'involve:default:2' },
        () =>
          caught(() =>
            state(T_SUCCESS, 'involve:default:2', 'rejected', later),
          ),
      );
      await replay(
        '27-order-state-unchanged-writes-nothing',
        { method: 'recordOrderState', key: 'involve:default:2' },
        () =>
          caught(() =>
            state(T_SUCCESS, 'involve:default:2', 'rejected', later),
          ),
      );
      await replay(
        '28-order-state-tap-gone',
        { method: 'recordOrderState', tap: T_GONE },
        () => caught(() => state(T_GONE, 'k', 'open')),
      );
      await replay(
        '29-order-state-bad-id-and-blank-key',
        { method: 'recordOrderState', tap: 'nope' },
        () =>
          caught(async () => {
            await state('nope', 'k', 'open');
            await state(T_SUCCESS, '', 'open');
          }),
      );
      await replay(
        '30-order-state-lost-race-retries',
        { method: 'recordOrderState', tap: T_RACE, race: 'once' },
        () =>
          caught(async () => {
            const original = taps.updateOne.bind(taps);
            let raced = false;
            const spy = jest.spyOn(taps, 'updateOne').mockImplementation(((
              ...args: unknown[]
            ) => {
              if (raced) return (original as never as Fn)(...args);
              raced = true;
              return taps.collection
                .updateOne(
                  { _id: new Types.ObjectId(T_RACE) },
                  {
                    $set: {
                      retention_orders: [
                        { key: 'other', state: 'open', at: RECORDED_NOW },
                      ],
                      retention_version: 1,
                    },
                  },
                )
                .then(() => (original as never as Fn)(...args));
            }) as never);
            try {
              await state(T_RACE, 'k', 'confirmed');
            } finally {
              spy.mockRestore();
            }
          }),
      );
      await replay(
        '31-order-state-keeps-colliding-holds-the-tap',
        { method: 'recordOrderState', tap: T_HOLD, race: 'always' },
        () =>
          caught(async () => {
            const original = taps.updateOne.bind(taps);
            const spy = jest.spyOn(taps, 'updateOne').mockImplementation(((
              ...args: unknown[]
            ) => {
              const filter = args[0] as Record<string, unknown>;
              if (!('retention_version' in filter)) {
                return (original as never as Fn)(...args);
              }
              return taps.collection
                .updateOne(
                  { _id: new Types.ObjectId(T_HOLD) },
                  { $inc: { retention_version: 1 } },
                )
                .then(() => (original as never as Fn)(...args));
            }) as never);
            try {
              await state(T_HOLD, 'k', 'rejected');
            } finally {
              spy.mockRestore();
            }
          }),
      );
      await replay(
        '32-order-state-read-fails-holds-the-tap',
        { method: 'recordOrderState', tap: T_READ_FAIL, readFails: true },
        () =>
          caught(async () => {
            const spy = jest.spyOn(taps, 'findById').mockImplementation((() => {
              throw new Error('mongo down');
            }) as never);
            try {
              await state(T_READ_FAIL, 'k', 'confirmed');
            } finally {
              spy.mockRestore();
            }
          }),
      );

      // The member's rows: export and erasure.
      const memberData = buildMemberData();
      await replay(
        '33-gather-member-oldest-first',
        { method: 'gatherForUser', userId: USER },
        () => caught(() => memberData.gatherForUser(USER)),
      );
      await replay(
        '34-gather-other-member',
        { method: 'gatherForUser', userId: OTHER },
        () => caught(() => memberData.gatherForUser(OTHER)),
      );
      await replay(
        '35-gather-member-without-taps',
        { method: 'gatherForUser', userId: NOBODY },
        () => caught(() => memberData.gatherForUser(NOBODY)),
      );
      await replay(
        '36-gather-bad-member-id-reads-nothing',
        { method: 'gatherForUser', userId: 'nope' },
        () => caught(() => memberData.gatherForUser('nope')),
      );

      // The dropped-tap counts.
      await replay(
        '37-drop-count-first-write-of-a-day',
        { method: 'flushDropCounts', dropped: 25 },
        () =>
          caught(async () => {
            const hung = buildService();
            const spy = hang(taps);
            try {
              await saturate(hung, 25);
              spy.release();
              await hung.flush();
            } finally {
              spy.restore();
            }
          }),
      );
      await replay(
        '38-drop-count-same-day-adds',
        { method: 'flushDropCounts', dropped: 3 },
        () =>
          caught(async () => {
            const hung = buildService();
            const spy = hang(taps);
            try {
              await saturate(hung, 3);
              spy.release();
              await hung.flush();
            } finally {
              spy.restore();
            }
          }),
      );
      await replay(
        '39-drop-count-next-bangkok-day',
        { method: 'flushDropCounts', dropped: 2, day: 'next' },
        () =>
          caught(async () => {
            // 17:30 UTC on the 15th is 00:30 on the 16th in Bangkok.
            jest.setSystemTime(new Date('2026-11-15T17:30:00.000Z'));
            try {
              const hung = buildService();
              const spy = hang(taps);
              try {
                await saturate(hung, 2);
                spy.release();
                await hung.flush();
              } finally {
                spy.restore();
              }
            } finally {
              jest.setSystemTime(RECORDED_NOW);
            }
          }),
      );
      await replay(
        '40-drop-count-write-fails-and-is-kept',
        { method: 'flushDropCounts', dropped: 4, failsOnce: true },
        () =>
          caught(async () => {
            let calls = 0;
            const flaky = {
              create: () => new Promise(() => undefined),
              db: {
                collection: (name: string) => ({
                  updateOne: async (...args: unknown[]) => {
                    calls += 1;
                    stubDropCalls.push({ name, args: stamp(args) });
                    if (calls === 1) throw new Error('mongo down');
                    return {};
                  },
                }),
              },
            };
            const flakyService = buildService(flaky);
            await saturate(flakyService, 4);
            await flakyService.flushDropCounts();
            await flakyService.flushDropCounts();
            return { calls };
          }),
      );

      // The erasure comes last: it deletes the rows the steps above wrote.
      await replay(
        '41-purge-other-member-leaves-the-rest',
        { method: 'purgeForUser', userId: OTHER },
        () => caught(() => memberData.purgeForUser(new Types.ObjectId(OTHER))),
      );
      await replay(
        '42-purge-member',
        { method: 'purgeForUser', userId: USER },
        () => caught(() => memberData.purgeForUser(new Types.ObjectId(USER))),
      );
      await replay(
        '43-purge-member-without-taps',
        { method: 'purgeForUser', userId: NOBODY },
        () => caught(() => memberData.purgeForUser(new Types.ObjectId(NOBODY))),
      );

      // A store that fails every call.
      const down = buildService(downModel());
      const downData = buildMemberData(downModel());
      await replay(
        '44-down-write-is-swallowed-and-logged',
        { method: 'recordSuccess', down: true },
        () =>
          caught(() =>
            tap(down, {
              flow: 'sponsor_go',
              partner: 'involve',
              userId: USER,
            }),
          ),
      );
      await replay(
        '45-down-order-state-holds-and-logs-both',
        { method: 'recordOrderState', down: true },
        () =>
          caught(() =>
            down.recordOrderState(T_SUCCESS, 'k', 'open', RECORDED_NOW),
          ),
      );
      await replay(
        '46-down-link-conversion-answers-nothing',
        { method: 'linkConversion', down: true },
        () => caught(() => down.linkConversion(`t_${T_SUCCESS}`, conversion)),
      );
      await replay(
        '47-down-stamp-cached-link-unstamped',
        { method: 'stampCachedLink', down: true },
        () =>
          caught(() =>
            down.stampCachedLink(
              {
                flow: 'affiliate_tracking_link',
                partner: 'involve',
                userId: USER,
                offerId: 4242,
              },
              LINK,
            ),
          ),
      );
      await replay(
        '48-down-recent-failure-is-false',
        { method: 'hasRecentFailure', down: true },
        () =>
          caught(() => down.hasRecentFailure(USER, 'involve', 4242, 30_000)),
      );
      await replay(
        '49-down-gather-rejects',
        { method: 'gatherForUser', down: true },
        () => caught(() => downData.gatherForUser(USER)),
      );
      await replay(
        '50-down-purge-rejects',
        { method: 'purgeForUser', down: true },
        () => caught(() => downData.purgeForUser(new Types.ObjectId(USER))),
      );
    });
  },
);

type Fn = (...args: unknown[]) => unknown;

/**
 * A command as the driver sends it, with each array Mongoose cast to a document
 * array copied into a plain array. A document array replaces `map` with a
 * version that calls back into the mapper without end, so the retention update
 * (its `retention_orders` list) could not be summarized and the write threw.
 * The shared summarizer now copies array indexes and reads a cast sub-document
 * through `toObject`. This copy stays so the listener still hands it a plain
 * command.
 */
function plainCommand(value: unknown): unknown {
  if (Array.isArray(value)) return Array.from(value as unknown[], plainCommand);
  if (value instanceof Date) return value;
  if (value && typeof value === 'object') {
    if ((value as { _bsontype?: string })._bsontype) return value;
    const owned = value as { toObject?: () => unknown };
    // A cast sub-document is a Mongoose document: its own plain copy is what it stores.
    if (typeof owned.toObject === 'function') {
      return plainCommand(owned.toObject());
    }
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = plainCommand(inner);
    }
    return out;
  }
  return value;
}

/** Driver commands on `collections` during one step, summarized as the shared log does. */
function commandLog(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const seen: unknown[] = [];
  const names = new Set(collections);
  type Started = { commandName: string; command: Record<string, unknown> };
  let listener: ((event: Started) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        for (const row of summarizeMongoCommand(
          event.commandName,
          plainCommand(event.command) as Record<string, unknown>,
        )) {
          const collection = (row as { collection?: unknown }).collection;
          if (typeof collection === 'string' && names.has(collection)) {
            seen.push(row);
          }
        }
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

/** Dates and ids in a stand-in call, in the form a recording keeps. */
function stamp(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

/** Makes `create` on the model wait until `release()` is called. */
function hang(tapModel: Model<unknown>) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const spy = jest
    .spyOn(tapModel, 'create')
    .mockImplementation((() => gate) as never);
  return { release, restore: () => spy.mockRestore() };
}

function downModel() {
  const down = () => new Error('mongo down');
  const chain = () => {
    const query = {
      sort: () => query,
      select: () => query,
      maxTimeMS: () => query,
      lean: () => Promise.reject(down()),
    };
    return query;
  };
  return {
    create: () => Promise.reject(down()),
    findOne: chain,
    findById: chain,
    find: chain,
    updateOne: () => Promise.reject(down()),
    deleteMany: () => Promise.reject(down()),
    db: { collection: () => ({ updateOne: () => Promise.reject(down()) }) },
  };
}

function model(
  connection: Connection,
  name: string,
  schema: mongoose.Schema,
): Model<unknown> {
  // connection.model() is typed wider than Model<unknown>.
  return connection.model(name, schema) as never;
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return { ok: true, value: value === undefined ? null : value };
  } catch (error) {
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function loggerLines(): EffectSource {
  const lines: unknown[] = [];
  const spies: jest.SpyInstance[] = [];
  return {
    begin() {
      lines.length = 0;
      for (const spy of spies.splice(0)) spy.mockRestore();
      for (const level of ['log', 'warn', 'error'] as const) {
        spies.push(
          jest
            .spyOn(Logger.prototype, level)
            .mockImplementation((message: unknown) => {
              lines.push({ level, message: String(message) });
            }),
        );
      }
    },
    end() {
      for (const spy of spies.splice(0)) spy.mockRestore();
      return lines.splice(0);
    },
  };
}
