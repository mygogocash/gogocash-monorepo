/**
 * One-way repair: give a legacy quest real `Quest.tasks` for the offer rows it
 * already renders and pays for.
 *
 * Every production quest stores zero tasks, because the economics freeze blocks
 * authoring the FIRST task as hard as the tenth. Their six visible rows are
 * synthesised from live Offers on every read and carry `editable_fields: []`.
 * Seeding turns them into records an admin can edit.
 *
 * Safe because it is a no-op at seed time: each task carries the price of the
 * offer it came from, so neither the rendered catalogue nor the payout manifest
 * moves. With the overlay in place, offers added later still join both.
 *
 * Usage — dry run first, always:
 *   MONGO_URI=... npm run seed:quest-tasks:dry
 *   MONGO_URI=... npm run seed:quest-tasks:apply -- --confirm-quest-task-seed
 *
 * Production Mongo is on a railway.internal host, so this runs inside the
 * container rather than from a laptop:
 *   railway ssh -s gogocash-api 'cd /app/apps/api && npm run seed:quest-tasks:dry'
 *
 * Apply is a compare-and-set on `config_revision` AND on the task array still
 * being empty, so a concurrent admin edit loses instead of being overwritten.
 */

import 'dotenv/config';
import mongoose, { Model } from 'mongoose';
import {
  Quest,
  QuestDocument,
  QuestSchema,
} from '../src/point/schemas/quest.schema';
import {
  Offer,
  OfferDocument,
  OfferSchema,
} from '../src/offer/schemas/offer.schema';
import {
  QuestSeed,
  planQuestTaskSeed,
} from '../src/point/quest-task-seed-from-offers';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

/** Mirrors ACTIVE_OFFER_FILTER in point/quest-service-shared.ts and offer.service.ts:95. */
const ACTIVE_OFFER_FILTER = {
  disabled: { $ne: true },
  status: { $nin: ['pending_review', 'rejected'] },
};

/** Mirrors the catalogue's own ordering so seeded sort_order matches what customers see. */
const CATALOG_ORDER = { extra_point: -1, offer_name: 1, _id: 1 } as const;
const LEGACY_CATALOG_TASK_LIMIT = 100;

async function applySeed(
  questModel: Model<QuestDocument>,
  seed: QuestSeed,
): Promise<'applied' | 'lost_race'> {
  const revisionGuard =
    seed.expected_config_revision === 0
      ? {
          $or: [
            { config_revision: 0 },
            { config_revision: { $exists: false } },
          ],
        }
      : { config_revision: seed.expected_config_revision };

  const result = await questModel.updateOne(
    {
      _id: seed.quest_id,
      // Second guard: refuse if anything authored tasks since the dry run.
      'tasks.0': { $exists: false },
      ...revisionGuard,
    } as any,
    {
      $set: { tasks: seed.tasks, reward_model: 'legacy_v1' },
      $inc: { config_revision: 1 },
    } as any,
  );
  return result.modifiedCount === 1 ? 'applied' : 'lost_race';
}

async function main() {
  const apply = process.argv.includes('--apply');
  const confirmed = process.argv.includes('--confirm-quest-task-seed');
  if (apply && !confirmed) {
    throw new Error(
      'Apply requires --confirm-quest-task-seed after reviewing a captured dry run and a database backup.',
    );
  }
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) throw new Error('MONGO_URI is not set. Aborting.');

  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('seed-quest-tasks-from-offers'),
  );
  try {
    const QuestModel = (mongoose.models[Quest.name] ??
      mongoose.model(Quest.name, QuestSchema)) as Model<QuestDocument>;
    const OfferModel = (mongoose.models[Offer.name] ??
      mongoose.model(Offer.name, OfferSchema)) as Model<OfferDocument>;

    const quests = (await QuestModel.find(
      {},
      {
        _id: 1,
        title: 1,
        reward_model: 1,
        tasks: 1,
        config_revision: 1,
        end_date: 1,
      },
    ).lean()) as unknown as Record<string, unknown>[];

    const offers = (await OfferModel.find({
      extra_point: { $gt: 1 },
      ...ACTIVE_OFFER_FILTER,
    } as any)
      .select(
        '_id offer_id merchant_id extra_point offer_name offer_name_display',
      )
      .sort(CATALOG_ORDER)
      .limit(LEGACY_CATALOG_TASK_LIMIT)
      .lean()) as unknown as Record<string, unknown>[];

    const plan = planQuestTaskSeed(quests, offers);
    const outcomes: Record<string, string> = {};
    if (apply) {
      for (const seed of plan.seeds) {
        outcomes[seed.quest_id] = await applySeed(QuestModel, seed);
      }
    }

    console.log(
      JSON.stringify(
        {
          mode: apply ? 'apply' : 'dry-run',
          qualifying_offers: offers.length,
          scanned: plan.scanned,
          skipped: plan.skipped,
          rejected_offers: plan.rejected_offers,
          seeds: plan.seeds.map((seed) => ({
            quest_id: seed.quest_id,
            title: seed.title,
            expected_config_revision: seed.expected_config_revision,
            task_count: seed.tasks.length,
            tasks: seed.tasks.map((task) => ({
              merchant_id: task.merchant_id,
              points: task.points,
              wording_en: task.wording_en,
            })),
            ...(apply ? { outcome: outcomes[seed.quest_id] } : {}),
          })),
        },
        null,
        2,
      ),
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
