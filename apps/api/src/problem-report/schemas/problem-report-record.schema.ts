import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Types } from 'mongoose';

/**
 * #5710 E7: the minimal record of one report sent to the Super Admin address:
 * who, when (`createdAt`, and the time inside `_id`), which page, which error
 * and which request. Never the report body, a screenshot or the address:
 * `problem-report.http.spec.ts` pins the exact keys.
 *
 * The 50-a-day ceiling counts these rows by `_id` (the default index), so no
 * migration owns an index here. `autoIndex` is off like every collection.
 */
export const PROBLEM_REPORT_RECORDS_COLLECTION = 'problem_report_records';

@Schema({
  collection: PROBLEM_REPORT_RECORDS_COLLECTION,
  timestamps: { createdAt: true, updatedAt: false },
  autoIndex: false,
})
export class ProblemReportRecord {
  /**
   * Mongoose adds `_id` (an ObjectId). The send time is inside it, so the
   * 50-a-day ceiling counts rows with a range on `_id`.
   */
  _id?: Types.ObjectId;

  /** The admin who pressed Send (`req.user.sub`). */
  @Prop({ type: String, required: true })
  admin_id: string;

  /** The page's route template, shape-checked (`isProblemReportRouteTemplate`). */
  @Prop({ type: String, required: true })
  route: string;

  @Prop({ type: String, required: false, default: null })
  error_code?: string | null;

  /** The correlation id of the failing answer (`x-request-id`), when it had one. */
  @Prop({ type: String, required: false, default: null })
  request_id?: string | null;
}

export const ProblemReportRecordSchema =
  SchemaFactory.createForClass(ProblemReportRecord);
