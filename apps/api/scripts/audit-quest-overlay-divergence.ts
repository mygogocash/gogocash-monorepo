/**
 * READ-ONLY pre-flight for wiring the quest brand-bonus overlay.
 *
 * Opens no write path: it reads quests and offers, runs the shipped
 * `planQuestOverlayDivergence`, and prints JSON. There is no --apply.
 *
 * Answers the question that gates the wiring:
 *   - how many quests store tasks at all (the count that decides whether the
 *     change is inert), and
 *   - which quests have PARTIAL task coverage, the only shape where the
 *     overlay scores differently from the all-or-nothing rule it replaces.
 *
 * `divergent: []` means wiring the overlay is a no-op on today's data.
 * A non-empty `divergent` names every quest whose leaderboard would move, and
 * the merchants that would newly price for it — decide those case by case
 * BEFORE touching `getQuestExtraPointTasksForRange`, which feeds payout
 * manifests.
 *
 * Usage:
 *   MONGO_URI='<read-only uri>' npm run audit:quest-overlay-divergence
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
  DivergenceQuestInput,
  planQuestOverlayDivergence,
} from '../src/quest-provisional-score/quest-overlay-divergence';
import { SEED_OFFER_FILTER } from '../src/point/quest-task-seed-from-offers';

/**
 * The offers the overlay prices from: the set the seed and the quest board
 * read, cashback clause included (#3118). The audit must query that set; a
 * drifted copy here would report a false all-clear.
 */
export const AUDIT_OFFER_FILTER = {
  extra_point: { $gt: 1 },
  ...SEED_OFFER_FILTER,
};

/**
 * The quest fields the audit reads. `start_date` decides the task-brands-only
 * rule: without it a 2027 quest reads as starting before the rule and is
 * audited as if brand numbers still priced it.
 */
export const AUDIT_QUEST_PROJECTION = {
  _id: 1,
  title: 1,
  reward_model: 1,
  tasks: 1,
  start_date: 1,
} as const;

async function main() {
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) throw new Error('MONGO_URI is not set. Aborting.');

  await mongoose.connect(mongoUri);
  try {
    const QuestModel = (mongoose.models[Quest.name] ??
      mongoose.model(Quest.name, QuestSchema)) as Model<QuestDocument>;
    const OfferModel = (mongoose.models[Offer.name] ??
      mongoose.model(Offer.name, OfferSchema)) as Model<OfferDocument>;

    const quests = (await QuestModel.find(
      {},
      AUDIT_QUEST_PROJECTION,
    ).lean()) as unknown as DivergenceQuestInput[];

    const offers = (await OfferModel.find(AUDIT_OFFER_FILTER as any)
      .select('merchant_id extra_point')
      .lean()) as unknown as { merchant_id: number; extra_point: number }[];

    const plan = planQuestOverlayDivergence(quests, offers);
    console.log(
      JSON.stringify(
        {
          mode: 'read-only',
          qualifying_offers: offers.length,
          ...plan,
          verdict:
            plan.divergent.length === 0
              ? 'SAFE: wiring the overlay is a no-op on this data.'
              : `REVIEW: ${plan.divergent.length} quest(s) would score differently.`,
        },
        null,
        2,
      ),
    );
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
