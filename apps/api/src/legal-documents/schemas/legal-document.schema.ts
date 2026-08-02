import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import {
  LEGAL_DOCUMENT_TYPES,
  LegalDocumentType,
} from '../legal-document.contract';

export type LegalDocumentDocument = HydratedDocument<LegalDocument>;

@Schema({ collection: 'legal_documents', timestamps: true })
export class LegalDocument {
  @Prop({ required: true, trim: true })
  slug!: string;

  @Prop({ type: String, required: true, enum: LEGAL_DOCUMENT_TYPES })
  type!: LegalDocumentType;

  /** Unique only for the singleton Terms and Privacy document types. */
  @Prop({ type: String, required: false })
  singleton_key?: 'terms_of_service' | 'privacy_notice';

  @Prop({ required: true, default: 0, min: 0 })
  revision!: number;

  @Prop({ type: Date, required: false, default: null })
  archived_at?: Date | null;

  @Prop({ type: String, required: false })
  archived_by?: string;
}

export const LegalDocumentSchema = SchemaFactory.createForClass(LegalDocument);
LegalDocumentSchema.index(
  { slug: 1 },
  { unique: true, name: 'uniq_legal_document_slug' },
);
LegalDocumentSchema.index(
  { singleton_key: 1 },
  { unique: true, sparse: true, name: 'uniq_legal_document_singleton_type' },
);
