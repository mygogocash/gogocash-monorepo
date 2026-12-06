import mongoose, { type Connection, type Model } from 'mongoose';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { QuestRevisionPreflightService } from './quest-revision-preflight.service';
import { MongoQuestRevisionAdapter } from './quest-revision.mongo.adapter';
import { fixtureId } from './quest-task-catalog.port.contract';
import { Quest, QuestSchema } from './schemas/quest.schema';

const mongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);

/** The preflight on the probe's models, built as `PointModule` builds it. */
function preflightOn(quest: Model<Quest>, offer: Model<Offer>) {
  return new QuestRevisionPreflightService(
    new MongoQuestRevisionAdapter(quest, offer),
    {
      getByKey: async () => null,
    } as never,
  );
}

/** Which of the three preflight reads a sent `find` command is. */
function readOf(command: Record<string, unknown>): string {
  const filter = command.filter as Record<string, unknown>;
  if (command.find === 'offers') return 'offers';
  if ('$and' in filter) return 'source';
  if ('start_date' in filter) return 'overlap';
  return 'other';
}

/**
 * The wire order of `QuestRevisionPreflightService.evaluate`'s three reads
 * (#6403 Part 13b-1), as measured on main before the move. They start in one
 * `Promise.all`: the two quest `exists` reads go out first, source then
 * overlap, and the offer read, which runs in an `async` step, goes out last.
 * Part 13's recordings hold this round unordered, so this probe pins it.
 */
(mongoUri ? describe : describe.skip)(
  'quest revision preflight wire order on real MongoDB',
  () => {
    let connection: Connection;
    let quest: Model<Quest>;
    let offer: Model<Offer>;
    const sent: string[] = [];

    const now = new Date('2099-07-01T00:00:00.000Z');
    const sourceId = fixtureId(1);
    const draftId = fixtureId(2);
    const offerId = fixtureId(3);
    const draft = (patch: Record<string, unknown> = {}) => ({
      _id: draftId,
      publication_status: 'draft',
      revision_of: sourceId,
      revision_source_campaign_revision: 2,
      revision_source_config_revision: 3,
      start_date: new Date('2099-08-01T00:00:00.000Z'),
      end_date: new Date('2099-08-31T23:59:59.999Z'),
      tasks: [
        {
          task_type: 'brand_purchase',
          offer: offerId,
          offer_id: 10,
          merchant_id: 20,
          enabled: true,
        },
      ],
      ...patch,
    });

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(
          localMongoDatabaseUri(
            mongoUri!,
            `quest_revision_wire_order_${process.pid}_${Date.now()}`,
          ),
          { autoCreate: false, autoIndex: false, monitorCommands: true },
        )
        .asPromise();
      quest = connection.model(Quest.name, QuestSchema);
      offer = connection.model(Offer.name, OfferSchema);
      await quest.collection.insertOne({
        _id: sourceId,
        publication_status: 'published',
        campaign_revision: 2,
        config_revision: 3,
      });
      await offer.collection.insertOne({
        _id: offerId,
        offer_id: 10,
        merchant_id: 20,
      });
      connection.getClient().on('commandStarted', (event) => {
        if (event.commandName === 'find') {
          sent.push(readOf(event.command as Record<string, unknown>));
        }
      });
    });

    afterAll(async () => {
      try {
        await connection?.dropDatabase();
      } finally {
        await connection?.close();
      }
    });

    beforeEach(() => {
      sent.length = 0;
    });

    it('sends the source read, then the overlap read, then the offer read', async () => {
      await expect(
        preflightOn(quest, offer).evaluate(draft(), now),
      ).resolves.toEqual({ checked: true, blockers: [] });
      expect(sent).toEqual(['source', 'overlap', 'offers']);
    });

    it('sends the source read, then the overlap read, for a draft with no brand task', async () => {
      await expect(
        preflightOn(quest, offer).evaluate(draft({ tasks: [] }), now),
      ).resolves.toEqual({ checked: true, blockers: [] });
      expect(sent).toEqual(['source', 'overlap']);
    });

    it('sends the source read, then the offer read, and no overlap read for a sponsor draft', async () => {
      await expect(
        preflightOn(quest, offer).evaluate(
          draft({ quest_type: 'sponsor' }),
          now,
        ),
      ).resolves.toEqual({ checked: true, blockers: [] });
      expect(sent).toEqual(['source', 'offers']);
    });

    it('sends the overlap read, then the offer read, and no source read for a draft without its source revisions', async () => {
      await expect(
        preflightOn(quest, offer).evaluate(
          draft({ revision_source_config_revision: undefined }),
          now,
        ),
      ).resolves.toMatchObject({ checked: true });
      expect(sent).toEqual(['overlap', 'offers']);
    });
  },
);
