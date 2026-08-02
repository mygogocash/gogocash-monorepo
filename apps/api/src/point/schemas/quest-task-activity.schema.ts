import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { QUEST_TASK_TYPES } from '../dto/quest-task.dto';
import { Quest } from './quest.schema';

export const QUEST_TASK_ACTIVITY_EVENT_TYPES = ['view', 'click'] as const;
export type QuestTaskActivityEventType =
  (typeof QUEST_TASK_ACTIVITY_EVENT_TYPES)[number];

export const QUEST_TASK_ACTIVITY_ACTOR_KINDS = ['user', 'anonymous'] as const;
export type QuestTaskActivityActorKind =
  (typeof QUEST_TASK_ACTIVITY_ACTOR_KINDS)[number];

export const QUEST_TASK_ACTIVITY_SURFACES = [
  'quest_tasks',
  'quest_tasks_desktop',
] as const;
export type QuestTaskActivitySurface =
  (typeof QUEST_TASK_ACTIVITY_SURFACES)[number];

/** Catalog task kinds that may appear on telemetry rows (includes legacy). */
export const QUEST_TASK_ACTIVITY_TASK_TYPES = [
  ...QUEST_TASK_TYPES,
  'points_threshold_bonus',
] as const;
export type QuestTaskActivityTaskType =
  (typeof QUEST_TASK_ACTIVITY_TASK_TYPES)[number];

export type QuestTaskActivityDocument = HydratedDocument<QuestTaskActivity>;

/**
 * Day-bucketed quest task engagement facts (first-party).
 *
 * Upsert shape: `$setOnInsert` identity + `$inc occurrences` + `$max last_occurred_at`.
 * Growth is bounded at actors × tasks × Bangkok days.
 */
@Schema({
  collection: 'quest_task_activities',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
})
export class QuestTaskActivity {
  @Prop({ index: true, ref: Quest.name, required: true, type: Types.ObjectId })
  quest_id: Types.ObjectId;

  @Prop({ required: true, type: String })
  task_key: string;

  @Prop({
    enum: QUEST_TASK_ACTIVITY_EVENT_TYPES,
    required: true,
    type: String,
  })
  event_type: QuestTaskActivityEventType;

  @Prop({ required: true, type: String })
  actor_key: string;

  @Prop({
    enum: QUEST_TASK_ACTIVITY_ACTOR_KINDS,
    required: true,
    type: String,
  })
  actor_kind: QuestTaskActivityActorKind;

  /** YYYY-MM-DD in Asia/Bangkok. */
  @Prop({ required: true, type: String })
  day_bucket: string;

  @Prop({ required: true, unique: true, type: String })
  dedupe_key: string;

  @Prop({ default: 1, min: 1, required: true, type: Number })
  occurrences: number;

  @Prop({ required: true, type: Date })
  last_occurred_at: Date;

  @Prop({
    enum: QUEST_TASK_ACTIVITY_TASK_TYPES,
    required: false,
    type: String,
  })
  task_type?: QuestTaskActivityTaskType;

  @Prop({
    enum: QUEST_TASK_ACTIVITY_SURFACES,
    required: false,
    type: String,
  })
  surface?: QuestTaskActivitySurface;

  @Prop({ min: 0, required: false, type: Number })
  config_revision?: number;

  @Prop({ default: Date.now, required: true, type: Date })
  occurred_at: Date;
}

export const QuestTaskActivitySchema =
  SchemaFactory.createForClass(QuestTaskActivity);

QuestTaskActivitySchema.index({
  quest_id: 1,
  event_type: 1,
  task_key: 1,
  occurred_at: -1,
});
QuestTaskActivitySchema.index({
  quest_id: 1,
  event_type: 1,
  occurred_at: -1,
  actor_key: 1,
});
