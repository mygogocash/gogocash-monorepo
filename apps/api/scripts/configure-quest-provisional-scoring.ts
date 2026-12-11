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
import type { Pool } from 'pg';

import { pgSql, pgTable } from '../src/data-access/postgres/pg-sql';
import { Quest, QuestSchema } from '../src/point/schemas/quest.schema';
import {
  buildQuestProvisionalWindow,
  graceOutlastsPayout,
} from '../src/point/quest-provisional-window';
import { questPayoutDueAt } from '../src/point/quest-payout-schedule';
import {
  createScriptPgPool,
  describePgTarget,
  normalizeHexId,
  redactPgUri,
  resolveScriptDataStore,
} from './pg-script-client';

const TAG = '[configure-quest-provisional-scoring]';
const OBJECT_ID = /^[a-f0-9]{24}$/i;
const questsTable = pgTable('quests');

export type ConfigureQuestScoringDeps = {
  log?: (line: string) => void;
  error?: (line: string) => void;
  connectPg?: (uri: string) => Promise<Pool>;
};

function argFrom(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(`--${name}`);
  return index === -1 ? undefined : argv[index + 1];
}

export async function runConfigureQuestScoringCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
  deps: ConfigureQuestScoringDeps = {},
): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const error = deps.error ?? ((line: string) => console.error(line));

  const apply = argv.includes('--apply');
  const questId = argFrom(argv, 'quest');
  const month = argFrom(argv, 'month');
  const state = (argFrom(argv, 'state') ?? 'shadow') as 'shadow' | 'live';
  const graceDays = Number(argFrom(argv, 'grace-days') ?? 6);

  if (!questId || !OBJECT_ID.test(questId)) {
    error(`${TAG} --quest must be a 24-hex ObjectId. Aborting.`);
    return 2;
  }
  if (!month) {
    error(`${TAG} --month is required (YYYY-MM). Aborting.`);
    return 2;
  }
  if (state !== 'shadow' && state !== 'live') {
    error(`${TAG} --state must be shadow or live. Aborting.`);
    return 2;
  }

  let dataStore: 'mongo' | 'postgres';
  try {
    dataStore = resolveScriptDataStore(env);
  } catch (err) {
    error(`${TAG} ${(err as Error).message}`);
    return 2;
  }

  const window = buildQuestProvisionalWindow({ month, graceDays, state });

  if (dataStore === 'postgres') {
    let targetLabel: string;
    try {
      targetLabel = describePgTarget(env.POSTGRES_URL).target;
    } catch (err) {
      error(`${TAG} ${(err as Error).message}`);
      return 2;
    }

    const normalizedId = normalizeHexId(questId, 'quest');
    log(
      `${TAG} connecting postgres (${apply ? 'APPLY' : 'DRY RUN'}) target=${targetLabel}…`,
    );
    let pool: Pool | undefined;
    try {
      pool = deps.connectPg
        ? await deps.connectPg(env.POSTGRES_URL!)
        : createScriptPgPool(env.POSTGRES_URL!, {
            applicationName: 'configure-quest-provisional-scoring',
          });
      const selectQuery = pgSql`
        SELECT
          id,
          status,
          publication_status,
          start_date,
          end_date,
          timezone,
          rewards,
          reward_distribution_mode,
          reward_distribution_delay_days,
          reward_distribution_scheduled_at,
          provisional_scoring_policy,
          provisional_scoring_state,
          provisional_scoring_projection_version,
          provisional_scoring_window_start_at,
          provisional_scoring_window_end_exclusive_at,
          provisional_scoring_window_end_exclusive_at_is_null,
          provisional_scoring_arrival_grace_end_at,
          provisional_scoring_frozen_at,
          provisional_scoring_economics_epoch
        FROM ${questsTable}
        WHERE id = ${normalizedId}
        LIMIT 1
      `.compile();
      const found = await pool.query<{
        id: string;
        status: string | null;
        publication_status: string | null;
        start_date: Date | null;
        end_date: Date | null;
        timezone: string | null;
        rewards: unknown;
        reward_distribution_mode: string | null;
        reward_distribution_delay_days: number | null;
        reward_distribution_scheduled_at: Date | null;
        provisional_scoring_policy: string | null;
        provisional_scoring_state: string | null;
        provisional_scoring_projection_version: number | null;
        provisional_scoring_window_start_at: Date | null;
        provisional_scoring_window_end_exclusive_at: Date | null;
        provisional_scoring_window_end_exclusive_at_is_null: boolean | null;
        provisional_scoring_arrival_grace_end_at: Date | null;
        provisional_scoring_frozen_at: Date | null;
        provisional_scoring_economics_epoch: number | null;
      }>(selectQuery.text, selectQuery.values);
      const row = found.rows[0];
      if (!row) {
        error(`${TAG} quest ${questId} not found. Aborting.`);
        return 1;
      }

      log(`${TAG} quest ${questId}`);
      log(
        `   status       ${row.status ?? '(unset)'} / ${row.publication_status ?? '(unset)'}`,
      );
      log(`   start_date   ${asIso(row.start_date)}`);
      log(`   end_date     ${asIso(row.end_date)}`);
      log(`   timezone     ${row.timezone ?? '(unset)'}`);
      log(
        `   rewards      ${Array.isArray(row.rewards) ? row.rewards.length : 0} tier(s)`,
      );
      log(`${TAG} proposed window (Asia/Bangkok ${month})`);
      log(`   window_start_at        ${window.window_start_at.toISOString()}`);
      log(
        `   window_end_exclusive_at ${window.window_end_exclusive_at.toISOString()}`,
      );
      log(
        `   arrival_grace_end_at    ${window.arrival_grace_end_at.toISOString()}`,
      );
      log(`   state                  ${window.state}`);

      const scheduleInput = {
        end_date: row.end_date,
        reward_distribution_mode: row.reward_distribution_mode as
          'auto' | 'manual' | 'scheduled' | undefined,
        reward_distribution_delay_days: row.reward_distribution_delay_days,
        reward_distribution_scheduled_at: row.reward_distribution_scheduled_at,
      };
      if (graceOutlastsPayout(window, scheduleInput)) {
        error(
          `${TAG} REFUSED: grace ends ${window.arrival_grace_end_at.toISOString()} but this quest's prize is due ${questPayoutDueAt(scheduleInput)?.toISOString() ?? '(never)'}. Prizes would be computed from a board still taking arrivals. Use fewer --grace-days, or lengthen the prize delay.`,
        );
        return 1;
      }

      const hasExistingScoring =
        row.provisional_scoring_policy !== null ||
        row.provisional_scoring_state !== null ||
        row.provisional_scoring_projection_version !== null ||
        row.provisional_scoring_window_start_at !== null ||
        row.provisional_scoring_window_end_exclusive_at !== null ||
        row.provisional_scoring_window_end_exclusive_at_is_null !== null ||
        row.provisional_scoring_arrival_grace_end_at !== null ||
        row.provisional_scoring_frozen_at !== null ||
        row.provisional_scoring_economics_epoch !== null;
      if (hasExistingScoring) {
        error(
          `${TAG} REFUSED: this quest already carries provisional_scoring. Overwriting a live window mid-month would move points between periods. Release it deliberately first.`,
        );
        return 1;
      }

      if (!Array.isArray(row.rewards) || row.rewards.length === 0) {
        log(
          `${TAG} ! NOTE: this quest has no reward tiers. The board will score correctly, but the rank-payout cron pays from quest.rewards and will pay nobody.`,
        );
      }

      if (!apply) {
        log(`${TAG} DRY RUN — nothing written. Re-run with --apply to set it.`);
        return 0;
      }

      const updateQuery = pgSql`
        UPDATE ${questsTable}
        SET
          provisional_scoring_policy = ${window.policy},
          provisional_scoring_state = ${window.state},
          provisional_scoring_projection_version = ${window.projection_version},
          provisional_scoring_window_start_at = ${window.window_start_at},
          provisional_scoring_window_end_exclusive_at = ${window.window_end_exclusive_at},
          provisional_scoring_window_end_exclusive_at_is_null = NULL,
          provisional_scoring_arrival_grace_end_at = ${window.arrival_grace_end_at}
        WHERE id = ${normalizedId}
          AND provisional_scoring_policy IS NULL
          AND provisional_scoring_state IS NULL
          AND provisional_scoring_projection_version IS NULL
          AND provisional_scoring_window_start_at IS NULL
          AND provisional_scoring_window_end_exclusive_at IS NULL
          AND provisional_scoring_window_end_exclusive_at_is_null IS NULL
          AND provisional_scoring_arrival_grace_end_at IS NULL
          AND provisional_scoring_frozen_at IS NULL
          AND provisional_scoring_economics_epoch IS NULL
      `.compile();
      const result = await pool.query(updateQuery.text, updateQuery.values);
      if (result.rowCount === 1) {
        log(`${TAG} CONFIGURED quest=${questId} month=${month}`);
        log(
          `${TAG} next: set QUEST_PROVISIONAL_SCORE_MODE=live, QUEST_PROVISIONAL_SCORE_QUEST_IDS=${questId}, QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED=true`,
        );
        log(
          `${TAG} reversible: $unset provisional_scoring returns the quest to the legacy board.`,
        );
        return 0;
      }
      error(
        `${TAG} nothing written — the quest gained a provisional_scoring mid-run.`,
      );
      return 1;
    } catch (err) {
      error(
        `${TAG} failed: ${redactPgUri(err instanceof Error ? err.message : String(err), env.POSTGRES_URL)}`,
      );
      return 1;
    } finally {
      await pool?.end().catch(() => undefined);
    }
  }

  const mongoUri = env.MONGO_URI;
  if (!mongoUri) {
    error(`${TAG} MONGO_URI is not set. Aborting.`);
    return 1;
  }

  log(`${TAG} connecting (${apply ? 'APPLY' : 'DRY RUN'})…`);
  await mongoose.connect(mongoUri);
  try {
    const QuestModel = (mongoose.models[Quest.name] ??
      mongoose.model(Quest.name, QuestSchema)) as Model<Quest>;

    const questOid = new Types.ObjectId(questId);
    const quest = await QuestModel.findById(questOid).lean();
    if (!quest) {
      error(`${TAG} quest ${questId} not found. Aborting.`);
      return 1;
    }

    log(`${TAG} quest ${questId}`);
    log(`   status       ${quest.status} / ${quest.publication_status}`);
    log(`   start_date   ${asIso(quest.start_date)}`);
    log(`   end_date     ${asIso(quest.end_date)}`);
    log(`   timezone     ${quest.timezone ?? '(unset)'}`);
    log(
      `   rewards      ${Array.isArray(quest.rewards) ? quest.rewards.length : 0} tier(s)`,
    );
    log(`${TAG} proposed window (Asia/Bangkok ${month})`);
    log(`   window_start_at        ${window.window_start_at.toISOString()}`);
    log(
      `   window_end_exclusive_at ${window.window_end_exclusive_at.toISOString()}`,
    );
    log(
      `   arrival_grace_end_at    ${window.arrival_grace_end_at.toISOString()}`,
    );
    log(`   state                  ${window.state}`);

    if (graceOutlastsPayout(window, quest)) {
      error(
        `${TAG} REFUSED: grace ends ${window.arrival_grace_end_at.toISOString()} but this quest's prize is due ${questPayoutDueAt(quest)?.toISOString() ?? '(never)'}. Prizes would be computed from a board still taking arrivals. Use fewer --grace-days, or lengthen the prize delay.`,
      );
      return 1;
    }

    if (quest.provisional_scoring) {
      error(
        `${TAG} REFUSED: this quest already carries provisional_scoring. Overwriting a live window mid-month would move points between periods. Release it deliberately first.`,
      );
      return 1;
    }

    if (!Array.isArray(quest.rewards) || quest.rewards.length === 0) {
      log(
        `${TAG} ! NOTE: this quest has no reward tiers. The board will score correctly, but the rank-payout cron pays from quest.rewards and will pay nobody.`,
      );
    }

    if (!apply) {
      log(`${TAG} DRY RUN — nothing written. Re-run with --apply to set it.`);
      return 0;
    }

    const result = await QuestModel.updateOne(
      { _id: questOid, provisional_scoring: { $exists: false } },
      { $set: { provisional_scoring: window } },
    );

    if (result.modifiedCount === 1) {
      log(`${TAG} CONFIGURED quest=${questId} month=${month}`);
      log(
        `${TAG} next: set QUEST_PROVISIONAL_SCORE_MODE=live, QUEST_PROVISIONAL_SCORE_QUEST_IDS=${questId}, QUEST_PROVISIONAL_SCORE_CONSUMER_ENABLED=true`,
      );
      log(
        `${TAG} reversible: $unset provisional_scoring returns the quest to the legacy board.`,
      );
      return 0;
    }
    error(
      `${TAG} nothing written — the quest gained a provisional_scoring mid-run.`,
    );
    return 1;
  } finally {
    await mongoose.disconnect().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const code = await runConfigureQuestScoringCli(
    process.argv.slice(2),
    process.env,
  );
  if (code !== 0) {
    process.exit(code);
  }
}

function asIso(value: unknown): string {
  return value instanceof Date
    ? value.toISOString()
    : String(value ?? '(unset)');
}

if (require.main === module) {
  main().catch(async (err) => {
    console.error(`${TAG} failed:`, err);
    await mongoose.disconnect().catch(() => undefined);
    process.exit(1);
  });
}
