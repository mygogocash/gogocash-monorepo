import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types } from 'mongoose';

import type {
  AdminV2MemberMergeMoved,
  AdminV2MemberMergeResponse,
  AdminV2MemberMergeStoredPicture,
} from '@gogocash/contracts';

export const MEMBER_MERGES_COLLECTION = 'member_merges';
export const MEMBER_MERGE_ID_INDEX = 'uniq_member_merges_merge_id';

export const MEMBER_MERGE_STATUSES = ['running', 'done'] as const;
export type MemberMergeStatus = (typeof MEMBER_MERGE_STATUSES)[number];

/**
 * #4336 slice B1: one admin merge of two member accounts, the record behind
 * `POST /admin/member-merges` (`packages/contracts/src/admin-v2-member-merge.ts`).
 *
 * - `merge_id` is the page's idempotency key, unique
 *   (`uniq_member_merges_merge_id`). The write inserts this record FIRST,
 *   inside its transaction, so the unique index is the atomic claim: a
 *   second request with the same id conflicts while the first runs and finds
 *   the record once it commits. A refused merge aborts, so it leaves no
 *   record and the id stays free (contract rule 3).
 * - `status` is `running` from the claim until the last step of the same
 *   transaction sets `done`. Only `done` is ever committed by the write; a
 *   committed `running` record (none should exist) answers 503, never a 4xx.
 * - `moved` is the 201 answer's summary; slice B1 writes a zero placeholder
 *   (it moves nothing) and slice B2's movers fill it. `result` is the whole
 *   201 answer, replayed with `duplicate: true` (contract rule 4).
 *
 * `autoIndex: false`, the repo rule: an API deploy never builds indexes. The
 * write creates this schema's index with `createIndexes()` before its first
 * claim and refuses (503) until that has succeeded, as AdminMoneyOperation
 * does. Kept for good: the audit trail and the base of any repair.
 */
@Schema({
  collection: MEMBER_MERGES_COLLECTION,
  timestamps: true,
  autoIndex: false,
  versionKey: false,
})
export class MemberMerge {
  @Prop({ type: String, required: true })
  merge_id: string;

  @Prop({ type: String, required: true, enum: MEMBER_MERGE_STATUSES })
  status: MemberMergeStatus;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  kept_user_id: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  closed_user_id: Types.ObjectId;

  /** The Super Admin who merged, as AdminActor names them. */
  @Prop({ type: String, required: true })
  merged_by_id: string;

  @Prop({ type: String, required: true })
  merged_by_label: string;

  @Prop({ type: String, required: true })
  reason: string;

  /** Picture names and types only; the bytes are never stored here. */
  @Prop({ type: [Object], default: [] })
  pictures: AdminV2MemberMergeStoredPicture[];

  @Prop({ type: Date, required: true })
  started_at: Date;

  @Prop({ type: Date, required: false })
  merged_at?: Date;

  @Prop({ type: Object, required: true })
  moved: AdminV2MemberMergeMoved;

  /** The 201 answer, without `duplicate`; set with `status: done`. */
  @Prop({ type: Object, required: false })
  result?: Omit<AdminV2MemberMergeResponse, 'duplicate'>;

  /**
   * #4336 slice B2 (review L3, privacy review M-P1): what the movers report
   * for the audit and not in the 201 answer. `moved` and `left` count, per
   * collection, the rows that moved and the rows deliberately left on the
   * closed account; `conversionHashesLeft` the moved conversions whose stored
   * lifecycle hash could not be reproduced. Moves after the commit add to
   * `moved`. Counts only (`MemberMergeAudit`).
   */
  @Prop({ type: Object, required: false })
  audit?: {
    conversionHashesLeft: number;
    moved: Record<string, number>;
    left: Record<string, number>;
    /** Rows the merge deleted from the closed account (push devices). */
    removed: Record<string, number>;
  };

  /**
   * Privacy review M-P1: the ids of the rows that moved, per collection (the
   * MyCashback link ids under `mycashback_links`, the friends' user ids under
   * `friends`), in the merge and after it. Ids only, never a value. At most
   * `MEMBER_MERGE_MOVED_IDS_CAP` a collection; a collection cut there is in
   * `moved_ids_truncated`, and its count in `audit.moved` stays exact.
   */
  @Prop({ type: Object, required: false })
  moved_ids?: Record<string, string[]>;

  /**
   * #4336 push-device review M-D1: the ids of the rows the merge deleted from
   * the closed account (its push devices, as a sign-out does), per
   * collection. Ids only, never a token. Capped as `moved_ids`; a cut list's
   * collection is in `moved_ids_truncated` too.
   */
  @Prop({ type: Object, required: false })
  removed_ids?: Record<string, string[]>;

  @Prop({ type: [String], required: false })
  moved_ids_truncated?: string[];

  /**
   * #4336 slice B2 review M1: the late sweep (`member-merge-late-sweep.ts`).
   * Set true in the merge transaction itself, so it survives a process that
   * stops right after the commit. The scheduled sweep moves what writers
   * that take no member lock (conversion ingest) put on the closed account
   * while the merge ran, and sets it false only after a pass, run once the
   * merge is a few minutes old, finds nothing left.
   */
  @Prop({ type: Boolean, required: false })
  late_sweep_due?: boolean;

  /** A sweep holds the record until this time (one runner per record). */
  @Prop({ type: Date, required: false })
  late_sweep_lease_until?: Date | null;

  @Prop({ type: String, required: false })
  late_sweep_lease_token?: string | null;

  /** Sweeps started on this record, failed ones included. */
  @Prop({ type: Number, required: false })
  late_sweep_attempts?: number;

  /** Rows the scheduled sweeps moved, in total. */
  @Prop({ type: Number, required: false })
  late_sweep_moved?: number;

  /** The error name of the last failed sweep (never a message or a row). */
  @Prop({ type: String, required: false })
  late_sweep_last_error?: string | null;

  @Prop({ type: Date, required: false })
  late_sweep_cleared_at?: Date | null;
}

export const MemberMergeSchema = SchemaFactory.createForClass(MemberMerge);
MemberMergeSchema.index(
  { merge_id: 1 },
  { unique: true, name: MEMBER_MERGE_ID_INDEX },
);
