import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type ErasureLedgerDocument = HydratedDocument<ErasureLedger>;

/**
 * Migration-window erasure ledger (plan §11.2; #3390).
 * Never erased by account purge. Id-only + keyed HMACs.
 */
@Schema({
  collection: 'erasure_ledger',
  timestamps: false,
  strict: true,
})
export class ErasureLedger {
  @Prop({ type: Types.ObjectId, required: true })
  user_id: Types.ObjectId;

  @Prop({ type: Buffer, default: null })
  email_hmac: Buffer | null;

  @Prop({ type: Buffer, default: null })
  phone_hmac: Buffer | null;

  @Prop({ type: Date, required: true })
  erased_at: Date;

  @Prop({ type: [String], default: () => ['mongo'] })
  stores_completed: string[];

  @Prop({ type: Date, default: () => new Date() })
  recorded_at: Date;
}

export const ErasureLedgerSchema = SchemaFactory.createForClass(ErasureLedger);

ErasureLedgerSchema.index(
  { user_id: 1, erased_at: 1 },
  { unique: true, name: 'uniq_erasure_ledger_user_erased_at' },
);
ErasureLedgerSchema.index(
  { erased_at: 1 },
  { name: 'erasure_ledger_erased_at' },
);
