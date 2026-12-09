import { createHash } from 'node:crypto';

import mongoose, { Types, type Connection } from 'mongoose';
import type { CommandStartedEvent } from 'mongodb';

import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  loggerWarningLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import {
  QuestConversionLifecycleService,
  conversionLifecyclePayloadHash,
  type ConversionLifecycleOptions,
  type ConversionLifecycleOutcome,
} from './conversion-lifecycle.service';
import { MongoConversionLifecycleAdapter } from './conversion-lifecycle.mongo.adapter';
import { canonicalConversionAddress } from './conversion-provider-identity';
import { MERCHANT_ORDER_CLAIMS_COLLECTION } from './merchant-order-claim';
import { MongoQuestConfigFenceAdapter } from './quest-config-fence.mongo.adapter';
import { QuestRevisionFenceService } from './quest-revision-fence.service';
import { QUEST_TASK_V2_CANONICAL_FENCE_ID } from './quest-task-index.contract';
import {
  QuestConversionQuarantine,
  QuestConversionQuarantineSchema,
} from './schemas/quest-conversion-quarantine.schema';
import {
  QuestConversionTransition,
  QuestConversionTransitionSchema,
} from './schemas/quest-conversion-transition.schema';
import { QuestOutbox, QuestOutboxSchema } from './schemas/quest-outbox.schema';
import {
  QuestSourceConfigFence,
  QuestSourceConfigFenceSchema,
} from './schemas/quest-source-config-fence.schema';

const uri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeMongo = uri ? describe : describe.skip;
const RECORDINGS = `${__dirname}/../test-support/recorded/conversion-lifecycle-p9b`;
const NOW = new Date('2026-11-29T12:00:00.000Z');
const PURCHASE = new Date('2026-11-25T09:00:00.000Z');
const LATER = new Date('2026-11-26T09:00:00.000Z');
const LEGACY_ID = new Types.ObjectId('000000000000000000000641');
const QUEST_ID = new Types.ObjectId('000000000000000000000642');
const HOOKS = 'conversion_lifecycle_fixture_hooks';
const HOOK_ID = new Types.ObjectId('000000000000000000000644');
const FENCES = 'quest_source_config_fence';
const GUARD = 'CONVERSION_UPDATE_GUARD_ENABLED';
const WATCHED = [
  'conversions',
  'quest_conversion_transitions',
  'quest_conversion_quarantine',
  'quest_outbox',
  MERCHANT_ORDER_CLAIMS_COLLECTION,
  'quests',
  FENCES,
  HOOKS,
] as const;

function notice(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    conversion_id: 640301,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: 'fixture-conversion',
    offer_id: 10,
    offer_name: 'Fixture shop',
    merchant_id: 77,
    aff_sub1: 'user_id:000000000000000000000643',
    conversion_status: 'approved',
    datetime_conversion: PURCHASE,
    currency: 'THB',
    sale_amount: 1000,
    payout: 12.34,
    ...extra,
  };
}

/** Verify the fixture's real ambiguity key before replacing it in a recording. */
function quarantineKeys(): ReadonlyMap<string, string> {
  const entries = new Map<string, string>();
  const register = (
    label: string,
    input: Record<string, unknown>,
    version: number,
    tail: string[],
  ) => {
    const address = canonicalConversionAddress(input);
    const key = createHash('sha256')
      .update(
        [
          address.source,
          address.provider_account,
          address.provider_conversion_id,
          version,
          ...tail,
        ].join('\0'),
      )
      .digest('hex');
    entries.set(key, label);
  };
  const payload = (
    reason: string,
    input: Record<string, unknown>,
    version: number,
  ) =>
    register(reason, input, version, [
      reason,
      conversionLifecyclePayloadHash(input),
    ]);

  const corrected = notice({ payout: 20 });
  payload('provider_version_payload_conflict', corrected, 1);
  register('provider_order_ambiguous', corrected, 1, [
    conversionLifecyclePayloadHash(corrected),
  ]);
  payload(
    'immutable_datetime_conversion_conflict',
    notice({ datetime_conversion: LATER }),
    1,
  );
  payload(
    'missing_immutable_datetime_conversion',
    notice({ datetime_conversion: undefined }),
    0,
  );
  payload(
    'immutable_attribution_conflict',
    notice({ aff_sub1: 'user_id:000000000000000000000645' }),
    1,
  );
  payload(
    'merchant_order_identity_conflict',
    notice({
      adv_sub2: 'fixture-order-6403',
      conversion_id: 640302,
      provider_conversion_id: 'fixture-other-conversion',
    }),
    0,
  );
  for (const version of [0, 1]) {
    register(`status_regression_ignored_v${version}`, notice(), version, [
      'approved',
      'pending',
      'status_regression_ignored',
    ]);
  }
  register('legacy_lost_first_insert', notice(), 0, [
    'immutable_attribution_conflict',
    conversionLifecyclePayloadHash(notice()),
  ]);
  return entries;
}

const QUARANTINE_KEYS = quarantineKeys();

function quarantineKeyLabel(key: unknown): string {
  const label = typeof key === 'string' ? QUARANTINE_KEYS.get(key) : undefined;
  if (!label) throw new Error('Unknown fixture ambiguity_key');
  return label;
}

function normalize(
  value: unknown,
  generatedIds: ReadonlyMap<string, string>,
): unknown {
  if (Array.isArray(value))
    return value.map((entry) => normalize(entry, generatedIds));
  if (!value || typeof value !== 'object') return value;
  const row = value as Record<string, unknown>;
  const id =
    typeof row.$oid === 'string' ? generatedIds.get(row.$oid) : undefined;
  if (id) return { fixture_row: id };
  return Object.fromEntries(
    Object.entries(row).map(([key, entry]) => [
      key,
      key === 'ambiguity_key'
        ? { fixture_digest: quarantineKeyLabel(entry) }
        : normalize(entry, generatedIds),
    ]),
  );
}

function commandLog(
  connection: () => Connection,
  generatedIds: ReadonlyMap<string, string>,
): EffectSource {
  const names = new Set<string>(WATCHED);
  let commands: unknown[] = [];

  function started({ commandName, command }: CommandStartedEvent): void {
    if (
      !names.has(command[commandName]) &&
      commandName !== 'commitTransaction' &&
      commandName !== 'abortTransaction'
    ) {
      return;
    }
    const {
      $db: _database,
      $clusterTime: _clusterTime,
      lsid: _session,
      txnNumber: _transactionNumber,
      ...body
    } = command;
    const { BSON } = mongoose.mongo;
    const wire = BSON.deserialize(
      BSON.serialize(body, { ignoreUndefined: false }),
    );
    commands.push({
      command: commandName,
      body: BSON.EJSON.serialize(wire),
    });
  }

  return {
    begin() {
      commands = [];
      connection().getClient().on('commandStarted', started);
    },
    end() {
      connection().getClient().off('commandStarted', started);
      return normalize(commands.splice(0), generatedIds);
    },
  };
}

describeMongo(
  'conversion lifecycle before the data-access move (#6403 Part 9b)',
  () => {
    jest.setTimeout(60_000);
    const database = `conversion_lifecycle_p9b_${process.pid}_${Date.now()}`;
    const savedGuard = process.env[GUARD];
    let connection: Connection;
    let rival: Connection;
    let service: QuestConversionLifecycleService;
    let durable: boolean;
    const generatedIds = new Map<string, string>();
    const rowStore = () => connection.db!;
    const conversions = () => rowStore().collection('conversions');
    const claims = () =>
      rowStore().collection(MERCHANT_ORDER_CLAIMS_COLLECTION);
    const outbox = () => rowStore().collection('quest_outbox');
    const transitions = () =>
      rowStore().collection('quest_conversion_transitions');
    const hooks = () => rowStore().collection(HOOKS);

    async function rows() {
      return Promise.all(
        WATCHED.map(
          async (name) =>
            [
              name,
              await rowStore()
                .collection(name)
                .find({})
                .sort({ _id: 1 })
                .toArray(),
            ] as const,
        ),
      );
    }

    function labelGeneratedIds(snapshot: Awaited<ReturnType<typeof rows>>) {
      for (const [name, documents] of snapshot) {
        if (name !== 'conversions' && name !== 'quest_conversion_quarantine')
          continue;
        for (const document of documents) {
          const id = String(document._id);
          if (id === LEGACY_ID.toHexString()) continue;
          const key =
            name === 'conversions'
              ? JSON.stringify([
                  document.source,
                  document.provider_account,
                  document.provider_conversion_id,
                  document.conversion_id,
                ])
              : quarantineKeyLabel(document.ambiguity_key);
          generatedIds.set(id, `${name}/${key}`);
        }
      }
    }

    const commands = commandLog(() => connection, generatedIds);
    const warnings = loggerWarningLog();
    const recorded = recordedServiceCalls(RECORDINGS, {
      // End command capture before reading the committed rows.
      effects: {
        commands,
        rows: {
          async begin() {},
          async end() {
            const snapshot = await rows();
            labelGeneratedIds(snapshot);
            return normalize(
              mongoose.mongo.BSON.EJSON.serialize(Object.fromEntries(snapshot)),
              generatedIds,
            );
          },
        },
        warnings,
      },
    });

    beforeAll(async () => {
      const address = localMongoDatabaseUri(uri!, database);
      connection = await mongoose
        .createConnection(address, {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      rival = await mongoose
        .createConnection(address, {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const conversion = connection.model(Conversion.name, ConversionSchema);
      const transition = connection.model(
        QuestConversionTransition.name,
        QuestConversionTransitionSchema,
      );
      const quarantine = connection.model(
        QuestConversionQuarantine.name,
        QuestConversionQuarantineSchema,
      );
      const event = connection.model(QuestOutbox.name, QuestOutboxSchema);
      const quest = connection.model(Quest.name, QuestSchema);
      const fence = connection.model(
        QuestSourceConfigFence.name,
        QuestSourceConfigFenceSchema,
      );
      for (const name of WATCHED) await rowStore().createCollection(name);
      for (const model of [conversion, transition, quarantine, event]) {
        await model.createIndexes();
      }
      service = new QuestConversionLifecycleService(
        connection,
        new MongoConversionLifecycleAdapter(
          conversion as never,
          transition as never,
          quarantine as never,
          event as never,
          connection,
        ),
        {
          durableJournalRequired: async () => durable,
          assertReady: async () => undefined,
        } as never,
        new QuestRevisionFenceService(
          new MongoQuestConfigFenceAdapter(
            quest,
            fence,
            {} as never,
            {} as never,
            {} as never,
            {} as never,
          ),
        ),
      );
    });

    afterAll(async () => {
      try {
        checkEveryStepReplayed(
          recorded.unreplayed(),
          RECORDINGS,
          jestRunFilter(),
        );
      } finally {
        await rival?.close();
        if (connection) {
          await connection.dropDatabase();
          await connection.close();
        }
      }
    });

    beforeEach(async () => {
      jest.useFakeTimers({
        now: NOW,
        doNotFake: [
          'nextTick',
          'queueMicrotask',
          'setImmediate',
          'setInterval',
          'setTimeout',
          'clearImmediate',
          'clearInterval',
          'clearTimeout',
          'hrtime',
          'performance',
        ],
      });
      for (const constructor of new Set([
        Types.ObjectId,
        mongoose.mongo.ObjectId,
      ])) {
        const generator = constructor as unknown as {
          index: number;
          PROCESS_UNIQUE: Uint8Array;
        };
        generator.index = 0;
        generator.PROCESS_UNIQUE = Uint8Array.of(0x64, 3, 9, 0x0b, 0);
      }
      delete process.env[GUARD];
      durable = true;
      generatedIds.clear();
      for (const name of WATCHED)
        await rowStore().collection(name).deleteMany({});
      await rowStore().command({
        collMod: 'quest_outbox',
        validator: {},
        validationLevel: 'off',
      });
      await rowStore()
        .collection<{ _id: string; fence_key: string; revision: number }>(
          FENCES,
        )
        .insertOne({
          _id: QUEST_TASK_V2_CANONICAL_FENCE_ID,
          fence_key: QUEST_TASK_V2_CANONICAL_FENCE_ID,
          revision: 0,
        });
      await rowStore()
        .collection('quests')
        .insertOne({
          _id: QUEST_ID,
          reward_model: 'task_v2',
          publication_status: 'published',
          config_revision: 7,
          start_date: new Date('2026-11-01T00:00:00.000Z'),
          end_date: new Date('2026-11-30T00:00:00.000Z'),
        });
    });

    afterEach(() => {
      // The shared recorder ends effects after the call returns. An assertion
      // failure inside a step still needs to remove this step's listeners.
      commands.end();
      warnings.end();
      jest.useRealTimers();
      if (savedGuard === undefined) delete process.env[GUARD];
      else process.env[GUARD] = savedGuard;
    });

    function step(
      name: string,
      input: Record<string, unknown>,
      expectation: Partial<ConversionLifecycleOutcome>,
      options: ConversionLifecycleOptions = {},
      prepare?: () => Promise<unknown>,
    ) {
      it(name, async () => {
        await prepare?.();
        labelGeneratedIds(await rows());
        await recorded(
          name,
          { input, options, durable, legacyGuard: process.env[GUARD] },
          async () => {
            const answer = await service.ingest(input, options);
            expect(answer).toMatchObject(expectation);
            return answer;
          },
        );
      });
    }

    const postback = { adapter: 'postback' } as const;
    const ordered = notice({ adv_sub2: 'fixture-order-6403' });
    const pending = notice({ conversion_status: 'pending' });
    const versionOne = { ...postback, provider_transition_version: 1 };
    const versionTwo = { ...postback, provider_transition_version: 2 };
    const seedPending = () => service.ingest(pending, versionOne);
    const seedLegacy = () =>
      conversions().insertOne(
        {
          ...pending,
          _id: LEGACY_ID,
          provider_account: undefined,
          provider_conversion_id: undefined,
        },
        { ignoreUndefined: true },
      );

    step(
      '01-durable-first-with-order-claim',
      ordered,
      {
        outcome: 'applied',
        high_water_version: 1,
      },
      versionOne,
    );
    step(
      '02-durable-adopts-legacy-row',
      notice(),
      {
        outcome: 'applied',
        high_water_version: 1,
      },
      versionOne,
      seedLegacy,
    );
    step(
      '03-durable-status-advance-with-matching-guard',
      notice(),
      {
        outcome: 'applied',
        from_status: 'pending',
        to_status: 'approved',
        high_water_version: 2,
      },
      { ...versionTwo, onlyIfStoredMatches: { conversion_status: 'pending' } },
      seedPending,
    );
    step(
      '04-durable-guard-refuses',
      notice(),
      {
        outcome: 'precondition_failed',
        high_water_version: 1,
      },
      { ...versionTwo, onlyIfStoredMatches: { conversion_status: 'rejected' } },
      seedPending,
    );
    step(
      '05-durable-same-key-replay',
      pending,
      {
        outcome: 'duplicate',
        high_water_version: 1,
      },
      versionOne,
      seedPending,
    );
    step(
      '06-durable-stale-version',
      notice({ payout: 20 }),
      {
        outcome: 'stale',
        high_water_version: 2,
      },
      versionOne,
      () => service.ingest(notice(), versionTwo),
    );
    step(
      '07-durable-same-version-changed-payout',
      notice({ payout: 20 }),
      {
        outcome: 'quarantined',
        high_water_version: 1,
      },
      versionOne,
      () => service.ingest(notice(), versionOne),
    );
    step(
      '08-durable-unordered-changed-payout',
      notice({ payout: 20 }),
      {
        outcome: 'quarantined',
        high_water_version: 1,
      },
      postback,
      () => service.ingest(notice(), versionOne),
    );
    step(
      '09-durable-immutable-date-conflict',
      notice({ datetime_conversion: LATER }),
      {
        outcome: 'quarantined',
        high_water_version: 1,
      },
      versionTwo,
      () => service.ingest(notice(), versionOne),
    );
    step(
      '10-durable-refuses-status-regression',
      pending,
      {
        outcome: 'ignored_regression',
        high_water_version: 1,
      },
      versionTwo,
      () => service.ingest(notice(), versionOne),
    );
    step(
      '11-durable-synthetic-skips-journal',
      notice({ quest_synthetic_reward: true }),
      {
        outcome: 'excluded_synthetic',
        high_water_version: 1,
      },
      versionOne,
    );
    step(
      '12-durable-other-identity-owns-order',
      {
        ...ordered,
        conversion_id: 640302,
        provider_conversion_id: 'fixture-other-conversion',
      },
      {
        outcome: 'quarantined',
        quarantine_reason: 'merchant_order_identity_conflict',
      },
      versionOne,
      () => service.ingest(ordered, versionOne),
    );
    step(
      '13-durable-rejected-order-does-not-claim',
      {
        ...ordered,
        conversion_status: 'rejected',
      },
      { outcome: 'applied', to_status: 'rejected' },
      versionOne,
    );
    step(
      '14-durable-missing-immutable-date',
      notice({ datetime_conversion: undefined }),
      {
        outcome: 'quarantined',
        high_water_version: 0,
      },
      versionOne,
    );
    step(
      '15-legacy-first-guard-off',
      notice(),
      { outcome: 'legacy_applied' },
      postback,
      async () => {
        durable = false;
      },
    );
    step(
      '16-legacy-first-guard-on',
      notice(),
      { outcome: 'legacy_applied' },
      postback,
      async () => {
        durable = false;
        process.env[GUARD] = '1';
      },
    );
    step(
      '17-legacy-update-guard-off',
      notice(),
      { outcome: 'legacy_applied' },
      postback,
      async () => {
        durable = false;
        await seedLegacy();
      },
    );
    step(
      '18-legacy-update-guard-on',
      notice(),
      { outcome: 'legacy_applied' },
      postback,
      async () => {
        durable = false;
        process.env[GUARD] = '1';
        await seedLegacy();
      },
    );
    step(
      '19-legacy-caller-guard-refuses',
      notice(),
      { outcome: 'precondition_failed' },
      { ...postback, onlyIfStoredMatches: { conversion_status: 'rejected' } },
      async () => {
        durable = false;
        process.env[GUARD] = '1';
        await seedLegacy();
      },
    );
    step(
      '20-legacy-other-identity-owns-order',
      {
        ...ordered,
        conversion_id: 640302,
        provider_conversion_id: 'fixture-other-conversion',
      },
      {
        outcome: 'quarantined',
        quarantine_reason: 'merchant_order_identity_conflict',
      },
      postback,
      async () => {
        durable = false;
        await service.ingest(ordered, postback);
      },
    );
    step(
      '21-legacy-status-regression',
      pending,
      { outcome: 'ignored_regression' },
      postback,
      async () => {
        durable = false;
        await service.ingest(notice(), postback);
      },
    );

    it('22-outbox-refusal-rolls-back-the-ingest', async () => {
      await rowStore().command({
        collMod: 'quest_outbox',
        validator: { attempts: { $gt: 0 } },
        validationLevel: 'strict',
      });
      await recorded(
        '22-outbox-refusal-rolls-back-the-ingest',
        {
          input: ordered,
          options: versionOne,
          fixture: 'outbox validation refuses',
        },
        async () => {
          const outcome = await service
            .ingest(ordered, {
              ...versionOne,
              beforeWriteInTransaction: async (session) => {
                expect(session?.inTransaction()).toBe(true);
                await hooks().insertOne({ phase: 'before' }, { session });
                return { refuseNotice: false };
              },
            })
            .catch((error: unknown) => error);
          expect(outcome).toMatchObject({
            name: 'MongoServerError',
            code: 121,
          });
          const error = outcome as { name: string; code: number };
          return { name: error.name, code: error.code };
        },
      );
      expect(await conversions().countDocuments()).toBe(0);
      expect(await claims().countDocuments()).toBe(0);
      expect(await transitions().countDocuments()).toBe(0);
      expect(await outbox().countDocuments()).toBe(0);
      expect(await hooks().countDocuments()).toBe(0);
      expect(await rowStore().collection(FENCES).findOne()).toMatchObject({
        revision: 0,
      });
      expect(
        await rowStore().collection('quests').findOne(),
      ).not.toHaveProperty('task_v2_state_frozen_at');
    });

    it('23-after-apply-refusal-rolls-back-the-ingest', async () => {
      const failure = new Error('fixture audit refused');
      await recorded(
        '23-after-apply-refusal-rolls-back-the-ingest',
        {
          input: ordered,
          options: versionOne,
          fixture: 'after-apply hook throws',
        },
        async () => {
          const outcome = await service
            .ingest(ordered, {
              ...versionOne,
              afterApplyInTransaction: async (session, answer) => {
                expect(session?.inTransaction()).toBe(true);
                expect(answer).toMatchObject({
                  outcome: 'applied',
                  transition_version: 1,
                });
                await hooks().insertOne({ phase: 'after' }, { session });
                throw failure;
              },
            })
            .catch((error: unknown) => error);
          expect(outcome).toBe(failure);
          return { name: failure.name, message: failure.message };
        },
      );
      expect(await outbox().countDocuments()).toBe(0);
      expect(await hooks().countDocuments()).toBe(0);
    });

    step(
      '24-legacy-duplicate-status',
      pending,
      { outcome: 'duplicate' },
      postback,
      async () => {
        durable = false;
        await seedLegacy();
      },
    );
    step(
      '25-durable-attribution-change',
      notice({
        aff_sub1: 'user_id:000000000000000000000645',
      }),
      { outcome: 'quarantined', high_water_version: 1 },
      versionTwo,
      seedPending,
    );
    step(
      '26-durable-authoritative-reuses-purchase-date',
      notice({
        datetime_conversion: LATER,
      }),
      { outcome: 'applied', high_water_version: 2, conversion_at: PURCHASE },
      { ...versionTwo, authoritative: true },
      seedPending,
    );

    it('27-legacy-caller-guard-loses-between-read-and-write', async () => {
      durable = false;
      await seedLegacy();
      const guard = { conversion_status: 'pending' };
      let checks = 0;
      const options: ConversionLifecycleOptions = {
        ...postback,
        onlyIfStoredMatches: guard,
        writeFence: {
          assertInSession: async () => {
            throw new Error('legacy asks for the standalone fence');
          },
          assertHeld: async () => {
            checks += 1;
            const result = await rival
              .db!.collection('conversions')
              .updateOne(
                { _id: LEGACY_ID, conversion_status: 'pending' },
                { $set: { conversion_status: 'rejected', payout: 0 } },
              );
            expect(result.modifiedCount).toBe(1);
          },
        },
      };
      await recorded(
        '27-legacy-caller-guard-loses-between-read-and-write',
        {
          input: notice(),
          guard,
          rival: 'reject before write',
        },
        async () => {
          const result = await service.ingest(notice(), options);
          expect(result).toEqual({ outcome: 'precondition_failed' });
          expect(checks).toBe(1);
          return result;
        },
      );
      expect(await conversions().findOne({ _id: LEGACY_ID })).toMatchObject({
        conversion_status: 'rejected',
        payout: 0,
      });
    });

    it('28-legacy-update-guard-rereads-the-rival', async () => {
      durable = false;
      await seedLegacy();
      let checks = 0;
      const options: ConversionLifecycleOptions = {
        ...postback,
        writeFence: {
          assertInSession: async () => {
            throw new Error('legacy asks for the standalone fence');
          },
          assertHeld: async () => {
            checks += 1;
            const result = await rival
              .db!.collection('conversions')
              .updateOne(
                { _id: LEGACY_ID, conversion_status: 'pending' },
                { $set: { conversion_status: 'approved', payout: 35 } },
              );
            expect(result.modifiedCount).toBe(1);
          },
        },
      };
      const input = notice({ conversion_status: 'pending' });
      await recorded(
        '28-legacy-update-guard-rereads-the-rival',
        {
          input,
          rival: 'approve before write',
        },
        async () => {
          const result = await service.ingest(input, options);
          expect(result).toMatchObject({ outcome: 'ignored_regression' });
          expect(checks).toBe(1);
          return result;
        },
      );
      expect(await conversions().findOne({ _id: LEGACY_ID })).toMatchObject({
        conversion_status: 'approved',
        payout: 35,
      });
    });

    it('29-durable-before-hook-duplicate-retries-with-a-new-transaction', async () => {
      await hooks().insertOne({ _id: HOOK_ID, phase: 'already committed' });
      let attempts = 0;
      await recorded(
        '29-durable-before-hook-duplicate-retries-with-a-new-transaction',
        {
          input: ordered,
          options: versionOne,
          fixture: 'hook duplicate on first attempt',
        },
        async () => {
          const result = await service.ingest(ordered, {
            ...versionOne,
            beforeWriteInTransaction: async (session) => {
              expect(session?.inTransaction()).toBe(true);
              attempts += 1;
              if (attempts === 1) {
                await hooks().insertOne(
                  { _id: HOOK_ID, phase: 'duplicate' },
                  { session },
                );
              }
              return { refuseNotice: false };
            },
          });
          expect(attempts).toBe(2);
          expect(result).toMatchObject({
            outcome: 'applied',
            high_water_version: 1,
          });
          return result;
        },
      );
      expect(await hooks().find({}).toArray()).toEqual([
        { _id: HOOK_ID, phase: 'already committed' },
      ]);
      expect(await outbox().countDocuments()).toBe(1);
    });

    it('30-legacy-unguarded-insert-rereads-and-retries-after-a-real-duplicate', async () => {
      durable = false;
      const index = 'p9b_fixture_unique_legacy_id';
      await conversions().createIndex(
        { conversion_id: 1 },
        { name: index, unique: true },
      );
      const model = connection.model(Conversion.name, ConversionSchema);
      const original = model.findOne.bind(model);
      const read = jest
        .spyOn(model, 'findOne')
        .mockImplementationOnce((...args) => {
          const query = original(...args);
          const execute = query.exec.bind(query);
          query.exec = async () => {
            const found = await execute();
            expect(found).toBeNull();
            // This old row carries no provider id. The first upsert and the
            // retry both miss its filter. Only the unique raw id stops a new row.
            await rival.db!.collection('conversions').insertOne(
              {
                ...pending,
                _id: LEGACY_ID,
                provider_conversion_id: undefined,
              },
              { ignoreUndefined: true },
            );
            return found;
          };
          return query;
        });
      try {
        await recorded(
          '30-legacy-unguarded-insert-rereads-and-retries-after-a-real-duplicate',
          {
            input: notice(),
            fixture: 'legacy winner appears after the first read',
          },
          async () => {
            const result = await service.ingest(notice(), postback);
            expect(result).toMatchObject({
              outcome: 'quarantined',
              high_water_version: 0,
            });
            return result;
          },
        );
        expect(await conversions().find({}).toArray()).toEqual([
          expect.objectContaining({
            _id: LEGACY_ID,
            conversion_status: 'pending',
          }),
        ]);
      } finally {
        read.mockRestore();
        await conversions().dropIndex(index);
      }
    });

    it('31-durable-owned-order-retries-once-after-a-transition-duplicate', async () => {
      await service.ingest(ordered, versionOne);
      // Reproduce a history with the exact claim and transition still stored
      // but no projection. The journal key then independently refuses the write.
      await conversions().deleteMany({});
      await outbox().deleteMany({});
      await recorded(
        '31-durable-owned-order-retries-once-after-a-transition-duplicate',
        {
          input: ordered,
          options: versionOne,
          fixture: 'orphaned transition and owned claim',
        },
        async () => {
          const result = await service
            .ingest(ordered, versionOne)
            .catch((error: unknown) => error);
          expect(result).toMatchObject({
            name: 'MongoServerError',
            code: 11000,
          });
          const error = result as { name: string; code: number };
          return { name: error.name, code: error.code };
        },
      );
      expect(await claims().countDocuments()).toBe(1);
      expect(await transitions().countDocuments()).toBe(1);
      expect(await conversions().countDocuments()).toBe(0);
      expect(await outbox().countDocuments()).toBe(0);
      expect(await rowStore().collection(FENCES).findOne()).toMatchObject({
        revision: 1,
      });
    });

    step(
      '32-durable-raw-claim-is-owned-by-another-identity',
      {
        ...ordered,
        conversion_id: 640302,
        provider_conversion_id: 'fixture-other-conversion',
      },
      {
        outcome: 'quarantined',
        quarantine_reason: 'merchant_order_identity_conflict',
      },
      versionOne,
      async () => {
        await service.ingest(ordered, versionOne);
        await conversions().deleteMany({});
        await outbox().deleteMany({});
      },
    );

    it('33-durable-commits-both-caller-hooks-with-the-journal', async () => {
      await recorded(
        '33-durable-commits-both-caller-hooks-with-the-journal',
        {
          input: ordered,
          options: versionOne,
          fixture: 'before and after hooks write',
        },
        async () => {
          const result = await service.ingest(ordered, {
            ...versionOne,
            beforeWriteInTransaction: async (session) => {
              expect(session?.inTransaction()).toBe(true);
              await hooks().insertOne({ phase: 'before' }, { session });
              return { refuseNotice: false };
            },
            afterApplyInTransaction: async (session, outcome) => {
              expect(outcome).toMatchObject({
                outcome: 'applied',
                transition_version: 1,
              });
              expect(await outbox().countDocuments({}, { session })).toBe(1);
              await hooks().insertOne({ phase: 'after' }, { session });
            },
          });
          expect(result).toMatchObject({ outcome: 'applied' });
          return result;
        },
      );
      expect(await hooks().countDocuments()).toBe(2);
      expect(await outbox().countDocuments()).toBe(1);
    });

    it('concurrent same-key deliveries produce one durable transition and an idempotent replay', async () => {
      await seedPending();
      let arrivals = 0;
      let release!: () => void;
      const ready = new Promise<void>((resolve) => {
        release = resolve;
      });
      const options: ConversionLifecycleOptions = {
        ...versionTwo,
        beforeWriteInTransaction: async (session) => {
          // Establish each transaction snapshot while the seeded version is
          // still 1. A driver retry must read again without waiting at the gate.
          const read = await conversions().findOne(
            { conversion_id: 640301 },
            { session },
          );
          const entry = arrivals++;
          if (entry < 2) {
            expect(read).toMatchObject({ lifecycle_transition_version: 1 });
            if (entry === 1) release();
            await ready;
          }
          return { refuseNotice: false };
        },
      };
      const results = await Promise.all([
        service.ingest(notice(), options),
        service.ingest(notice(), options),
      ]);
      expect(results.map(({ outcome }) => outcome).sort()).toEqual([
        'applied',
        'duplicate',
      ]);
      expect(arrivals).toBeGreaterThanOrEqual(3);
      expect(await service.ingest(notice(), versionTwo)).toEqual({
        outcome: 'duplicate',
        high_water_version: 2,
      });
      expect(await conversions().find({}).toArray()).toEqual([
        expect.objectContaining({
          lifecycle_transition_version: 2,
          payout: 12.34,
        }),
      ]);
      expect(
        await transitions().countDocuments({ transition_version: 2 }),
      ).toBe(1);
      expect(await outbox().countDocuments({ transition_version: 2 })).toBe(1);
      expect(await rowStore().collection(FENCES).findOne()).toMatchObject({
        revision: 2,
      });
    });
  },
);
