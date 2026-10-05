/**
 * configure-quest-provisional-scoring — put one quest on the tracked-pending board.
 *
 * #1468 / leaderboard. A quest with no `provisional_scoring` is served by the
 * legacy aggregation: approved-only conversions inside a rolling 10-day window on
 * the PURCHASE date. Since most conversions sit pending for weeks, that board
 * reads zero for nearly everyone, which is the reported symptom.
 *
 * Setting this config switches the quest onto `tracked_pending_v1`, which scores
 * pending, approved, paid and yet_to_consume at 1 THB = 1 point over a Bangkok
 * calendar month, with a grace tail for conversions that arrive late.
 *
 * It also changes the CLIENT: `mapQuestWindow` formats its route dates with
 * `formatBangkokQuestDate` once scoring metadata is present, and falls back to a
 * UTC truncation when it is absent. So this write fixes the request the app sends
 * as well as the board that answers it.
 *
 * Config alone is not enough. The read path additionally requires all of:
 *   QUEST_PROVISIONAL_SCORE_MODE=live
 *   QUEST_PROVISIONAL_SCORE_QUEST_IDS=<this quest id>
 *   QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED=true   (worker + gap scan)
 * Every clause of `QuestProvisionalScoreReadService.allowlisted` must pass or the
 * board silently falls back to legacy — no error, just the old numbers.
 *
 * Reads MONGO_URI. Dry run by default.
 *
 *   npm run configure:quest-scoring -- --quest <24hex> --month 2026-08
 *   ... --state live --grace-days 6 --apply
 */
import mongoose, { Model, Types } from 'mongoose';

import { Quest, QuestSchema } from '../src/point/schemas/quest.schema';
import {
  buildQuestProvisionalWindow,
  graceOutlastsPayout,
} from '../src/point/quest-provisional-window';
import { questPayoutDueAt } from '../src/point/quest-payout-schedule';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

const TAG = '[configure-quest-provisional-scoring]';
const OBJECT_ID = /^[a-f0-9]{24}$/i;

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const questId = arg('quest');
  const month = arg('month');
  const state = (arg('state') ?? 'shadow') as 'shadow' | 'live';
  const graceDays = Number(arg('grace-days') ?? 6);

  if (!questId || !OBJECT_ID.test(questId)) {
    console.error(`${TAG} --quest must be a 24-hex ObjectId. Aborting.`);
    process.exit(2);
  }
  if (!month) {
    console.error(`${TAG} --month is required (YYYY-MM). Aborting.`);
    process.exit(2);
  }
  if (state !== 'shadow' && state !== 'live') {
    console.error(`${TAG} --state must be shadow or live. Aborting.`);
    process.exit(2);
  }

  const window = buildQuestProvisionalWindow({ month, graceDays, state });

  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error(`${TAG} MONGO_URI is not set. Aborting.`);
    process.exit(1);
  }

  console.log(`${TAG} connecting (${apply ? 'APPLY' : 'DRY RUN'})…`);
  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('configure-quest-provisional-scoring'),
  );
  const QuestModel = (mongoose.models[Quest.name] ??
    mongoose.model(Quest.name, QuestSchema)) as Model<Quest>;

  const questOid = new Types.ObjectId(questId);
  const quest = await QuestModel.findById(questOid).lean();
  if (!quest) {
    console.error(`${TAG} quest ${questId} not found. Aborting.`);
    await mongoose.disconnect();
    process.exit(1);
    return;
  }

  console.log(`${TAG} quest ${questId}`);
  console.log(`   status       ${quest.status} / ${quest.publication_status}`);
  console.log(`   start_date   ${asIso(quest.start_date)}`);
  console.log(`   end_date     ${asIso(quest.end_date)}`);
  console.log(`   timezone     ${quest.timezone ?? '(unset)'}`);
  console.log(
    `   rewards      ${Array.isArray(quest.rewards) ? quest.rewards.length : 0} tier(s)`,
  );
  console.log(`${TAG} proposed window (Asia/Bangkok ${month})`);
  console.log(`   window_start_at        ${window.window_start_at.toISOString()}`);
  console.log(
    `   window_end_exclusive_at ${window.window_end_exclusive_at.toISOString()}`,
  );
  console.log(
    `   arrival_grace_end_at    ${window.arrival_grace_end_at.toISOString()}`,
  );
  console.log(`   state                  ${window.state}`);

  // A window that outlives the quest's own payout freezes the prize manifest
  // against standings the board is still changing. Refuse rather than warn: the
  // money is paid from that manifest.
  if (graceOutlastsPayout(window, quest)) {
    console.error(
      `${TAG} REFUSED: grace ends ${window.arrival_grace_end_at.toISOString()} but this quest's prize is due ${questPayoutDueAt(quest)?.toISOString() ?? '(never)'}. Prizes would be computed from a board still taking arrivals. Use fewer --grace-days, or lengthen the prize delay.`,
    );
    await mongoose.disconnect();
    process.exit(1);
    return;
  }

  if (quest.provisional_scoring) {
    console.error(
      `${TAG} REFUSED: this quest already carries provisional_scoring. Overwriting a live window mid-month would move points between periods. Release it deliberately first.`,
    );
    await mongoose.disconnect();
    process.exit(1);
    return;
  }

  if (!Array.isArray(quest.rewards) || quest.rewards.length === 0) {
    console.log(
      `${TAG} ! NOTE: this quest has no reward tiers. The board will score correctly, but the rank-payout cron pays from quest.rewards and will pay nobody.`,
    );
  }

  if (!apply) {
    console.log(
      `${TAG} DRY RUN — nothing written. Re-run with --apply to set it.`,
    );
    await mongoose.disconnect();
    return;
  }

  // Only ever writes onto a quest that has none, so a concurrent write is never
  // clobbered — same fence the link writers use.
  const result = await QuestModel.updateOne(
    { _id: questOid, provisional_scoring: { $exists: false } },
    { $set: { provisional_scoring: window } },
  );

  if (result.modifiedCount === 1) {
    console.log(`${TAG} CONFIGURED quest=${questId} month=${month}`);
    console.log(
      `${TAG} next: set QUEST_PROVISIONAL_SCORE_MODE=live, QUEST_PROVISIONAL_SCORE_QUEST_IDS=${questId}, QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED=true`,
    );
    console.log(
      `${TAG} reversible: $unset provisional_scoring returns the quest to the legacy board.`,
    );
  } else {
    console.error(
      `${TAG} nothing written — the quest gained a provisional_scoring mid-run.`,
    );
    await mongoose.disconnect();
    process.exit(1);
  }

  await mongoose.disconnect();
}

function asIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value ?? '(unset)');
}

main().catch(async (err) => {
  console.error(`${TAG} failed:`, err);
  await mongoose.disconnect().catch(() => undefined);
  process.exit(1);
});
