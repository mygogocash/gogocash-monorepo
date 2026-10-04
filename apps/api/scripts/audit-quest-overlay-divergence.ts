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
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

/**
 * Mirrors ACTIVE_OFFER_FILTER in point/quest-service-shared.ts (itself a
 * duplicate of offer.service.ts:95, which is not exported). The audit must
 * query the offer set the scorer prices from; a drifted copy here would report
 * a false all-clear.
 */
const ACTIVE_OFFER_FILTER = {
  disabled: { $ne: true },
  status: { $nin: ['pending_review', 'rejected'] },
};

async function main() {
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) throw new Error('MONGO_URI is not set. Aborting.');

  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('audit-quest-overlay-divergence'),
  );
  try {
    const QuestModel = (mongoose.models[Quest.name] ??
      mongoose.model(Quest.name, QuestSchema)) as Model<QuestDocument>;
    const OfferModel = (mongoose.models[Offer.name] ??
      mongoose.model(Offer.name, OfferSchema)) as Model<OfferDocument>;

    const quests = (await QuestModel.find(
      {},
      { _id: 1, title: 1, reward_model: 1, tasks: 1 },
    ).lean()) as unknown as DivergenceQuestInput[];

    const offers = (await OfferModel.find({
      extra_point: { $gt: 1 },
      ...ACTIVE_OFFER_FILTER,
    } as any)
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

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
