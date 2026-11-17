import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Quest, QuestSchema } from 'src/point/schemas/quest.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { catalogueEffects } from 'src/test-support/recorded/catalogue-small-effects';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';

import { MongoShareAdapter } from './share.mongo.adapter';
import { ShareService } from './share.service';

/**
 * #6397 Part 1. What ShareService returns, warns and reads today, before
 * the quest read moves behind a port. Shop cards stay on OfferService.
 * 12:00 on 15 Nov 2026 in Bangkok is the frozen clock.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const QUEST_FOUND = '639700000000000000000001';
const QUEST_MISSING = '639700000000000000000002';
const QUEST_DOWN = '639700000000000000000003';
const QUEST_DRAFT = '639700000000000000000004';
const SHOP_FOUND = '639700000000000000000010';
const SHOP_MISSING = '639700000000000000000019';
const QUESTS = 'quests';
const QUESTS_DOWN = 'quests_down';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const oid = (hex: string) => new Types.ObjectId(hex);

describeLocalMongo('share service, recorded calls (#6397 Part 1)', () => {
  jest.setTimeout(120_000);
  let connection: Connection;
  let databaseName = '';
  let share: ShareService;
  let shareDown: ShareService;

  const conn = () => connection;
  const effects = catalogueEffects({
    databaseName: () => databaseName,
    connection: conn,
    collections: [QUESTS, QUESTS_DOWN],
  });
  const replay = recordedServiceCalls(
    path.join(__dirname, '../test-support/recorded/share'),
    {
      effects: {
        warnings: effects.warnings(),
        quests: changedRowsIn(conn, QUESTS),
        commands: effects.commands(),
      },
    },
  );

  const offers = {
    findOne: async (id: string) => {
      if (id === SHOP_FOUND) {
        return {
          _id: id,
          offer_name: 'Shopee',
          offer_name_display: 'Shopee',
          commission_store: '7%',
        };
      }
      if (id === '639700000000000000000018') {
        throw new Error('offer read failed');
      }
      return null;
    },
  };

  function openShare(quest: Model<Quest>) {
    return new ShareService(new MongoShareAdapter(quest), offers as never);
  }

  beforeAll(async () => {
    jest.useFakeTimers({
      now: RECORDED_AT,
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
    const database = `recorded_share_6397_${process.pid}_${Date.now()}`;
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
      })
      .asPromise();
    databaseName = connection.db!.databaseName;
    const quests = connection.model(Quest.name, QuestSchema);
    await quests.createCollection();
    if (quests.collection.name !== QUESTS) {
      throw new Error(`quest collection is ${quests.collection.name}`);
    }
    await createFailingView(connection, QUESTS, QUESTS_DOWN);
    await connection.collection(QUESTS).insertMany([
      {
        _id: oid(QUEST_FOUND),
        publication_status: 'published',
        quest_type: 'ggq',
        description_en: 'November quest',
        description_th: 'November quest',
        end_date: new Date('2027-01-01T00:00:00.000Z'),
        rewards: [{ rank: 1, reward: 1000, currency: 'THB' }],
      },
      {
        _id: oid(QUEST_DRAFT),
        publication_status: 'draft',
        quest_type: 'ggq',
        description_en: 'Hidden draft',
        description_th: 'Hidden draft',
        end_date: new Date('2027-01-01T00:00:00.000Z'),
        rewards: [{ rank: 1, reward: 500, currency: 'THB' }],
      },
    ]);
    const down = connection.model('QuestDown', QuestSchema, QUESTS_DOWN);
    share = openShare(quests);
    shareDown = openShare(down);
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
    jest.useRealTimers();
    const orphans = replay.unreplayed();
    if (orphans.length > 0) {
      throw new Error(`No step replayed ${orphans.join(', ')}`);
    }
  });

  const call = (method: string, input: Record<string, unknown>) => ({
    service: 'ShareService',
    method,
    ...input,
  });

  it('quest found', () =>
    replay('quest-found', call('questCard', { questId: QUEST_FOUND }), () =>
      share.questCard(QUEST_FOUND),
    ));

  it('quest missing', () =>
    replay('quest-missing', call('questCard', { questId: QUEST_MISSING }), () =>
      share.questCard(QUEST_MISSING),
    ));

  it('draft quest is not a card', () =>
    replay('quest-draft', call('questCard', { questId: QUEST_DRAFT }), () =>
      share.questCard(QUEST_DRAFT),
    ));

  it('invalid quest id reads nothing', () =>
    replay('quest-invalid', call('questCard', { questId: 'not-an-id' }), () =>
      share.questCard('not-an-id'),
    ));

  it('quest store failure degrades to the generic card', () =>
    replay('quest-store-down', call('questCard', { questId: QUEST_DOWN }), () =>
      shareDown.questCard(QUEST_DOWN),
    ));

  it('shop found through OfferService', () =>
    replay('shop-found', call('shopCard', { offerId: SHOP_FOUND }), () =>
      share.shopCard(SHOP_FOUND),
    ));

  it('shop missing', () =>
    replay('shop-missing', call('shopCard', { offerId: SHOP_MISSING }), () =>
      share.shopCard(SHOP_MISSING),
    ));

  it('invalid shop id reads nothing', () =>
    replay('shop-invalid', call('shopCard', { offerId: 'not-an-id' }), () =>
      share.shopCard('not-an-id'),
    ));

  it('shop lookup failure degrades to the generic card', () =>
    replay(
      'shop-store-down',
      call('shopCard', { offerId: '639700000000000000000018' }),
      () => share.shopCard('639700000000000000000018'),
    ));

  it('invite reads nothing', () =>
    replay('invite', call('inviteCard', { code: 'ABC234' }), async () =>
      share.inviteCard('ABC234'),
    ));

  it('invite junk reads nothing', () =>
    replay(
      'invite-invalid',
      call('inviteCard', { code: 'bad code' }),
      async () => share.inviteCard('bad code'),
    ));

  it('boot does not warn about fonts when the files are present', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    openShare(connection.model(Quest.name) as Model<Quest>);
    const font = warn.mock.calls.filter((call) =>
      String(call[0]).includes('Share card fonts missing'),
    );
    warn.mockRestore();
    expect(font).toEqual([]);
  });
});
