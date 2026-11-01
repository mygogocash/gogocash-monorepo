import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

import {
  PAYOUT_RECORDS_COLLECTION,
  PAYOUT_RECORD_INDEXES,
  PAYOUT_RECORD_KINDS,
  PAYOUT_RECORD_ORIGINS,
  PAYOUT_RECORD_TYPES,
  type PayoutRecordKind,
  type PayoutRecordOrigin,
  type PayoutRecordType,
} from '../payout-record';

export type PayoutRecordDocument = HydratedDocument<PayoutRecord>;

/**
 * #3114 D6: one Payout & Point cash or referral bonus payout, with the exact
 * decimal amount of its source row. Money facts are written once; only
 * `status` follows the source. Nothing reads this collection yet (S2c). Two
 * writers decide through planPayoutRecord: the founder-run sync and, behind
 * PAYOUT_RECORD_DUAL_WRITE_ENABLED, the payout write paths (#3114 S2b). Kept like
 * its source rows: the account erasure job leaves financial records in place.
 */
@Schema({
  collection: PAYOUT_RECORDS_COLLECTION,
  timestamps: false,
  autoIndex: false,
  versionKey: false,
})
export class PayoutRecord {
  @Prop({ type: String, required: true, enum: PAYOUT_RECORD_TYPES })
  record_type: PayoutRecordType;

  @Prop({ type: String, required: true, enum: PAYOUT_RECORD_KINDS })
  kind: PayoutRecordKind;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  user_id: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.Decimal128, required: true })
  amount: Types.Decimal128;

  @Prop({ type: String, required: true, match: /^[A-Z]{3}$/ })
  currency: string;

  @Prop({ type: String, required: true })
  status: string;

  @Prop({ type: Date, required: true })
  occurred_at: Date;

  @Prop({ type: String, required: true, enum: PAYOUT_RECORD_ORIGINS })
  origin_collection: PayoutRecordOrigin;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  origin_id: Types.ObjectId;

  @Prop({ type: String, required: false })
  origin_key?: string;

  @Prop({ type: Number, required: false })
  source_conversion_id?: number;

  @Prop({ type: Date, required: true })
  first_synced_at: Date;

  @Prop({ type: Date, required: true })
  last_synced_at: Date;
}

export const PayoutRecordSchema = SchemaFactory.createForClass(PayoutRecord);

for (const index of PAYOUT_RECORD_INDEXES) {
  PayoutRecordSchema.index(
    { ...index.key },
    { name: index.name, ...(index.unique ? { unique: true } : {}) },
  );
}
