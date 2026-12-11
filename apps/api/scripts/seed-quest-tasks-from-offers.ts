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
  QuestSeedPlan,
  SEED_OFFER_FIELDS,
  SEED_OFFER_FILTER,
  planQuestTaskSeed,
} from '../src/point/quest-task-seed-from-offers';
import { questPaysTaskBrandsOnly } from '../src/quest-provisional-score/quest-merchant-bonus-overlay';

/** Mirrors the catalogue's own ordering so seeded sort_order matches what customers see. */
const CATALOG_ORDER = { extra_point: -1, offer_name: 1, _id: 1 } as const;
const LEGACY_CATALOG_TASK_LIMIT = 100;

/**
 * From the January 2027 GGQ (product rule, 6 Dec 2026) each month has its own
 * task brands and there is no default set. Seeding copies every brand with its
 * own extra_point into an empty task list, which is exactly a default set, so
 * a quest starting on or after TASK_BRANDS_ONLY_FROM is never seeded.
 */
export function withoutTaskBrandsOnlyQuests(
  quests: readonly Record<string, unknown>[],
): {
  seedable: Record<string, unknown>[];
  skipped: Array<{ quest_id: string; reason: string }>;
} {
  const seedable: Record<string, unknown>[] = [];
  const skipped: Array<{ quest_id: string; reason: string }> = [];
  for (const quest of quests) {
    if (questPaysTaskBrandsOnly(quest)) {
      skipped.push({
        quest_id: String(quest._id ?? ''),
        reason: 'task_brands_only',
      });
    } else {
      seedable.push(quest);
    }
  }
  return { seedable, skipped };
}

/**
 * The quest fields `main` reads. `start_date` decides the task-brands-only
 * rule: without it every quest reads as starting before the rule, so a 2027
 * quest with no tasks would be seeded from brand numbers again.
 */
export const SEED_QUEST_PROJECTION = {
  _id: 1,
  title: 1,
  reward_model: 1,
  tasks: 1,
  config_revision: 1,
  start_date: 1,
  end_date: 1,
} as const;

/**
 * What `main` plans from the quests and offers it read: task-brands-only
 * quests are set aside first, and only the rest reach the planner.
 */
export function planSeedForQuests(
  quests: readonly Record<string, unknown>[],
  offers: readonly Record<string, unknown>[],
  now: Date = new Date(),
): {
  plan: QuestSeedPlan;
  taskBrandsOnly: Array<{ quest_id: string; reason: string }>;
} {
  const { seedable, skipped } = withoutTaskBrandsOnlyQuests(quests);
  return {
    plan: planQuestTaskSeed(seedable, offers, now),
    taskBrandsOnly: skipped,
  };
}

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

export interface SeedOptions {
  apply: boolean;
  confirmed: boolean;
}

/** Injected IO, so `runSeed`'s wiring is unit-testable without Mongo. */
export interface SeedDeps {
  /** `QuestModel.find({}, projection).lean()`. */
  loadQuests(
    projection: typeof SEED_QUEST_PROJECTION,
  ): Promise<Record<string, unknown>[]>;
  /** The qualifying offers, in catalogue order. */
  loadOffers(): Promise<Record<string, unknown>[]>;
  applySeed(seed: QuestSeed): Promise<'applied' | 'lost_race'>;
  /** Prints the report. Defaults to `console.log`, which ignores EPIPE. */
  stdout?: (text: string) => void;
  now?: Date;
}

/**
 * The flags `main` reads. Only `--apply` turns writes on; the confirmation
 * flag never does, and `--dry-run` with it still writes nothing.
 */
export function parseSeedOptions(argv: readonly string[]): SeedOptions {
  return {
    apply: argv.includes('--apply'),
    confirmed: argv.includes('--confirm-quest-task-seed'),
  };
}

/** Apply is refused unless the operator confirmed it. */
export function assertSeedConfirmed(options: SeedOptions): void {
  if (options.apply && !options.confirmed) {
    throw new Error(
      'Apply requires --confirm-quest-task-seed after reviewing a captured dry run and a database backup.',
    );
  }
}

/**
 * Everything `main` does once connected: read the quests and offers, plan
 * through `planSeedForQuests` (task-brands-only quests set aside first),
 * apply only on --apply, and print the report. Returns the report printed.
 */
export async function runSeed(
  options: SeedOptions,
  deps: SeedDeps,
): Promise<Record<string, unknown>> {
  assertSeedConfirmed(options);
  // console.log, not process.stdout.write: a reader that closes early
  // (`| head`) must not turn a finished run into an unhandled EPIPE exit 1.
  const stdout = deps.stdout ?? ((text: string) => console.log(text));

  const quests = await deps.loadQuests(SEED_QUEST_PROJECTION);
  const offers = await deps.loadOffers();

  const { plan, taskBrandsOnly } = planSeedForQuests(
    quests,
    offers,
    deps.now ?? new Date(),
  );
  const outcomes: Record<string, string> = {};
  if (options.apply) {
    for (const seed of plan.seeds) {
      outcomes[seed.quest_id] = await deps.applySeed(seed);
    }
  }

  const report = {
    mode: options.apply ? 'apply' : 'dry-run',
    qualifying_offers: offers.length,
    scanned: quests.length,
    skipped: [...taskBrandsOnly, ...plan.skipped],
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
      ...(options.apply ? { outcome: outcomes[seed.quest_id] } : {}),
    })),
  };
  stdout(JSON.stringify(report, null, 2));
  return report;
}

async function main() {
  const options = parseSeedOptions(process.argv.slice(2));
  // Refuse before connecting, as before.
  assertSeedConfirmed(options);
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) throw new Error('MONGO_URI is not set. Aborting.');

  await mongoose.connect(mongoUri);
  try {
    const QuestModel = (mongoose.models[Quest.name] ??
      mongoose.model(Quest.name, QuestSchema)) as Model<QuestDocument>;
    const OfferModel = (mongoose.models[Offer.name] ??
      mongoose.model(Offer.name, OfferSchema)) as Model<OfferDocument>;

    await runSeed(options, {
      loadQuests: async (projection) =>
        (await QuestModel.find({}, projection).lean()) as unknown as Record<
          string,
          unknown
        >[],
      loadOffers: async () =>
        (await OfferModel.find({
          extra_point: { $gt: 1 },
          ...SEED_OFFER_FILTER,
        } as any)
          .select(SEED_OFFER_FIELDS)
          .sort(CATALOG_ORDER)
          .limit(LEGACY_CATALOG_TASK_LIMIT)
          .lean()) as unknown as Record<string, unknown>[],
      applySeed: (seed) => applySeed(QuestModel, seed),
    });
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
