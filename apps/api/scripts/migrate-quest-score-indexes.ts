/**
 * migrate-quest-score-indexes — create the indexes the quest scoring guard demands.
 *
 * `QuestProvisionalScoreStartupGuard.assertRequiredIndexes` refuses to boot when
 * any of these is missing, so enabling provisional scoring without them takes the
 * API down. Measured on production: all three collections
 * (`quest_conversion_score_events`, `quest_conversion_score_states`,
 * `quest_user_score_projections`) are ABSENT and all six indexes with them.
 *
 * The specs are never retyped here. Both this migration and the guard read
 * `QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES` and compare with
 * `questProvisionalScoreIndexMatches`, so they cannot drift — and the symptom of
 * drift would be a fatal boot in production.
 *
 * Safe by shape: no data exists, nothing is backfilled, and `createIndex`
 * materialises the collection. Idempotent — a matching index is skipped.
 *
 * Reads MONGO_URI. Dry run by default.
 *
 *   npm run migrate:quest-score-indexes
 *   npm run migrate:quest-score-indexes -- --apply
 */
import mongoose from 'mongoose';

import { planQuestScoreIndexWork } from '../src/quest-provisional-score/quest-provisional-score.index-plan';
import {
  QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES,
  QuestProvisionalScoreObservedIndex,
} from '../src/quest-provisional-score/quest-provisional-score.indexes';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

const TAG = '[migrate-quest-score-indexes]';
/** Mongo's "collection does not exist" — expected on a first run, not an error. */
const NAMESPACE_NOT_FOUND = 26;

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');

  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error(`${TAG} MONGO_URI is not set. Aborting.`);
    process.exit(1);
  }

  console.log(`${TAG} connecting (${apply ? 'APPLY' : 'DRY RUN'})…`);
  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('migrate-quest-score-indexes'),
  );
  const db = mongoose.connection.db;
  if (!db) {
    console.error(`${TAG} no database handle. Aborting.`);
    await mongoose.disconnect();
    process.exit(1);
    return;
  }

  const collections = [
    ...new Set(QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES.map((i) => i.collection)),
  ];
  const observedByCollection = new Map<
    string,
    QuestProvisionalScoreObservedIndex[]
  >();
  for (const collection of collections) {
    try {
      observedByCollection.set(
        collection,
        (await db
          .collection(collection)
          .indexes()) as unknown as QuestProvisionalScoreObservedIndex[],
      );
    } catch (error) {
      if ((error as { code?: number })?.code === NAMESPACE_NOT_FOUND) continue;
      throw error;
    }
  }

  const plan = planQuestScoreIndexWork(
    QUEST_PROVISIONAL_SCORE_REQUIRED_INDEXES,
    observedByCollection,
  );

  for (const index of plan.satisfied) {
    console.log(`${TAG}   OK       ${index.collection}.${index.name}`);
  }
  for (const index of plan.create) {
    console.log(
      `${TAG}   CREATE   ${index.collection}.${index.name} key=${JSON.stringify(index.key)}${index.unique ? ' unique' : ''}`,
    );
  }

  // Never auto-resolved. Repairing one means DROPPING the existing index, and
  // two of these are unique constraints on a money-path projection — dropping
  // one even briefly lets two rows claim a single identity. Operator + window.
  if (plan.conflicts.length > 0) {
    for (const { required, observed } of plan.conflicts) {
      console.error(
        `${TAG}   CONFLICT ${required.collection}.${required.name}`,
      );
      console.error(`${TAG}     want ${JSON.stringify(required)}`);
      console.error(`${TAG}     have ${JSON.stringify(observed)}`);
    }
    console.error(
      `${TAG} REFUSED: ${plan.conflicts.length} index(es) exist under the required name with a different spec. Repairing means dropping a live index — decide that deliberately, do not let a migration do it.`,
    );
    await mongoose.disconnect();
    process.exit(1);
    return;
  }

  if (plan.create.length === 0) {
    console.log(`${TAG} nothing to do — the contract is already satisfied.`);
    await mongoose.disconnect();
    return;
  }

  if (!apply) {
    console.log(
      `${TAG} DRY RUN — ${plan.create.length} index(es) would be created. Re-run with --apply.`,
    );
    await mongoose.disconnect();
    return;
  }

  let created = 0;
  for (const index of plan.create) {
    await db.collection(index.collection).createIndex(index.key, {
      name: index.name,
      ...(index.unique ? { unique: true } : {}),
      ...(index.partialFilterExpression
        ? { partialFilterExpression: index.partialFilterExpression }
        : {}),
    });
    created += 1;
    console.log(`${TAG}   created ${index.collection}.${index.name}`);
  }

  console.log(`${TAG} CREATED ${created} index(es).`);
  console.log(
    `${TAG} re-run without --apply to confirm the guard's contract is satisfied.`,
  );
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(`${TAG} failed:`, err);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
