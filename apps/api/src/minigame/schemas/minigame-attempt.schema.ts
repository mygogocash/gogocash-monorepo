import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import {
  MINIGAME_ATTEMPT_STATUSES,
  MINIGAME_KEYS,
  type MinigameAttemptStatus,
  type MinigameKey,
} from '../minigame.contract';

export type MinigameAttemptDocument = HydratedDocument<MinigameAttempt>;

/**
 * One member's run at one day's puzzle.
 *
 * Upsert shape copied from `quest_task_activities`: `$setOnInsert` identity,
 * `$inc attempts`, `$max last_attempt_at`. `dedupe_key` carries the unique
 * index, so a member cannot hold two accepted rows for the same puzzle day
 * however many times the request is retried. Growth is bounded at
 * members x games x Bangkok days.
 */
@Schema({
  collection: 'minigame_attempts',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
})
export class MinigameAttempt {
  @Prop({ index: true, required: true, type: Types.ObjectId })
  user_id: Types.ObjectId;

  @Prop({ enum: MINIGAME_KEYS, required: true, type: String })
  game_key: MinigameKey;

  /** `YYYY-MM-DD` in Asia/Bangkok. */
  @Prop({ required: true, type: String })
  puzzle_day: string;

  /** `${gameKey}:${puzzleDay}:${userId}` — carries the unique index. */
  @Prop({ required: true, type: String, unique: true })
  dedupe_key: string;

  @Prop({ enum: MINIGAME_ATTEMPT_STATUSES, required: true, type: String })
  status: MinigameAttemptStatus;

  /** Wall-clock the client reported, kept for the plausibility audit. */
  @Prop({ min: 0, required: true, type: Number })
  duration_ms: number;

  @Prop({ min: 0, required: true, type: Number })
  move_count: number;

  @Prop({ default: 0, min: 0, type: Number })
  hints_used: number;

  /**
   * Where any boost came from. Empty in phase 1; once ads land this is what
   * makes an ad-boosted solve auditable and retroactively excludable.
   */
  @Prop({ default: [], type: [String] })
  boost_sources: string[];

  /** Set when `status` is `flagged`. */
  @Prop({ default: null, type: String })
  flagged_reason: string | null;

  @Prop({ default: 1, min: 1, type: Number })
  attempts: number;

  @Prop({ default: Date.now, type: Date })
  last_attempt_at: Date;
}

export const MinigameAttemptSchema =
  SchemaFactory.createForClass(MinigameAttempt);

// Leaderboard/audit reads go by day, then by member.
MinigameAttemptSchema.index({ game_key: 1, puzzle_day: -1, status: 1 });
MinigameAttemptSchema.index({ user_id: 1, puzzle_day: -1 });
