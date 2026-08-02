import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import {
  LEGAL_DOCUMENT_TYPES,
  LegalDocumentType,
} from '../legal-document.contract';

export type LegalDocumentRevisionDocument =
  HydratedDocument<LegalDocumentRevision>;
export type LegalPublicationStatus =
  'draft' | 'scheduled' | 'published' | 'cancelled';

@Schema({ _id: false })
export class LegalNavigation {
  @Prop({ required: true, default: false }) profile!: boolean;
  @Prop({ required: true, default: false }) footer!: boolean;
  @Prop({ required: true, trim: true, maxlength: 120 }) label_en!: string;
  @Prop({ required: true, trim: true, maxlength: 120 }) label_th!: string;
  @Prop({ required: true, min: 0, max: 10000 }) order!: number;
}
const LegalNavigationSchema = SchemaFactory.createForClass(LegalNavigation);

@Schema({ collection: 'legal_document_revisions', timestamps: true })
export class LegalDocumentRevision {
  @Prop({ required: true, trim: true, index: true }) slug!: string;
  @Prop({ type: String, required: true, enum: LEGAL_DOCUMENT_TYPES })
  type!: LegalDocumentType;
  @Prop({ required: true, trim: true, maxlength: 200 }) title!: string;
  @Prop({ required: true, trim: true, maxlength: 32 }) version!: string;
  @Prop({ required: true }) effective_at!: Date;
  @Prop({ required: true }) markdown!: string;
  @Prop({ required: true, match: /^[a-f0-9]{64}$/ }) content_sha256!: string;
  @Prop({
    type: String,
    required: true,
    enum: ['draft', 'scheduled', 'published', 'cancelled'],
  })
  publication_status!: LegalPublicationStatus;
  @Prop({ required: true, default: 0, min: 0 }) revision!: number;
  @Prop({ type: LegalNavigationSchema, required: true })
  navigation!: LegalNavigation;
  @Prop({ required: true }) created_by!: string;
  @Prop({ required: true }) updated_by!: string;
  @Prop({ type: Date, required: false }) published_at?: Date;
  @Prop({ required: false }) published_by?: string;
  @Prop({ required: false }) publish_request_key?: string;
  @Prop({ required: false, match: /^[a-f0-9]{64}$/ })
  publish_payload_hash?: string;
  @Prop({ type: Date, required: false }) cancelled_at?: Date;
  @Prop({ required: false }) cancelled_by?: string;
  @Prop({ required: false, maxlength: 500 }) cancellation_reason?: string;
}

export const LegalDocumentRevisionSchema = SchemaFactory.createForClass(
  LegalDocumentRevision,
);
LegalDocumentRevisionSchema.index(
  { slug: 1, version: 1 },
  { unique: true, name: 'uniq_legal_document_version' },
);
LegalDocumentRevisionSchema.index(
  { publish_request_key: 1 },
  { unique: true, sparse: true, name: 'uniq_legal_publish_request_key' },
);
LegalDocumentRevisionSchema.index(
  { slug: 1 },
  {
    unique: true,
    partialFilterExpression: { publication_status: 'draft' },
    name: 'uniq_editable_legal_draft_per_slug',
  },
);
LegalDocumentRevisionSchema.index({
  slug: 1,
  publication_status: 1,
  effective_at: -1,
  _id: -1,
});
LegalDocumentRevisionSchema.index({
  type: 1,
  publication_status: 1,
  effective_at: -1,
  _id: -1,
});
