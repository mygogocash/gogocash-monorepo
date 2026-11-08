import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type DataExportRequestDocument = HydratedDocument<DataExportRequest>;

export type DataExportDelivery = 'attachment' | 'link';
export type DataExportStatus = 'sent' | 'failed';

@Schema({ timestamps: true, collection: 'data-export-request' })
export class DataExportRequest {
  @Prop({ type: Types.ObjectId, required: true, ref: 'User', index: true })
  userId: Types.ObjectId;

  @Prop({ type: Date, required: true, index: true })
  requestedAt: Date;

  @Prop({ type: String, enum: ['attachment', 'link'], required: false })
  delivery?: DataExportDelivery;

  @Prop({
    type: String,
    enum: ['sent', 'failed'],
    required: true,
    default: 'sent',
  })
  status: DataExportStatus;

  @Prop({ type: Number, required: false })
  sizeBytes?: number;

  /**
   * #5722 (#5765 review L2), on `failed` rows only: whether Resend may still
   * have delivered the export email (an attempt went unanswered, a 5xx, a 200
   * without an id). Such a row counts toward the 24-hour limit like a `sent`
   * one, since the member probably holds a full copy of their data already.
   * False when the email was certainly not sent. Missing on older rows, which
   * read as false.
   */
  @Prop({ type: Boolean, required: false })
  mayHaveBeenDelivered?: boolean;
}

export const DataExportRequestSchema =
  SchemaFactory.createForClass(DataExportRequest);

DataExportRequestSchema.index({ userId: 1, requestedAt: -1 });
