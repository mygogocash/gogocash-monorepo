import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type DataExportClaimDocument = HydratedDocument<DataExportClaim>;

/**
 * P-M1 (#5862): a member's data export while it runs. The document's `_id`
 * is the member's id, so the unique `_id` index (always there, no index
 * build) lets one request at a time hold it. `PdpaExportService` claims it
 * before the 24-hour check, the gather and the zip, and deletes it when the
 * request ends, so requests sent together cannot all pass the check.
 *
 * A claim left by a request that never finished (a crash or a redeploy
 * mid-export) is not deleted on a timer: the member's next request takes it
 * over once `claimedAt` is older than the service's stale window, and gives
 * it back when it ends. Account erasure deletes the member's claim
 * (`UserService.runAccountErasures`, #5862 review round 1, R1-L3). Nothing
 * else reads this collection.
 */
@Schema({ collection: 'data-export-claim', versionKey: false })
export class DataExportClaim {
  @Prop({ type: Date, required: true })
  claimedAt: Date;

  /**
   * Random per request: the delete matches it, so a request that finishes
   * after its claim was taken over never removes the newer request's claim.
   */
  @Prop({ type: String, required: true })
  token: string;
}

export const DataExportClaimSchema =
  SchemaFactory.createForClass(DataExportClaim);
