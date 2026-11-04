import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type MembershipTierDocument = HydratedDocument<MembershipTier>;

@Schema({ timestamps: true })
export class MembershipTier {
  @Prop({ required: true })
  name: string;

  @Prop({ type: Number, default: 0 })
  price: number;

  @Prop({ default: 'THB' })
  currency: string;

  @Prop({ type: [String], default: [] })
  benefits: string[];

  @Prop({ type: Number, default: 0 })
  cashback_bonus_percent: number;

  @Prop({ type: Boolean, default: true })
  is_active: boolean;

  @Prop({ type: Number, default: 0 })
  sort_order: number;

  /**
   * #4367: a counter each admin tier assignment (`changeTier`) increments in
   * its transaction. A tier delete writes this row too (it deletes it), so an
   * assignment and a delete that overlap meet a WriteConflict, and the driver
   * reruns the loser from a snapshot that sees the winner: the delete then
   * counts the new member (409), or the assignment finds no tier (404).
   * Never read, and left out of query results.
   */
  @Prop({ type: Number, select: false })
  assignment_fence?: number;
}

export const MembershipTierSchema =
  SchemaFactory.createForClass(MembershipTier);
