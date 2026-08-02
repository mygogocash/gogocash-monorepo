import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type WithdrawMethodDocument = HydratedDocument<WithdrawMethod>;

export const WITHDRAW_METHOD_IDENTITY_INDEX = {
  collection: 'withdrawmethods',
  name: 'uniq_withdraw_method_user_account_no',
  key: { user_id: 1, account_no: 1 },
  partialFilterExpression: {
    user_id: { $type: 'objectId' },
    account_no: { $type: 'string', $gt: '' },
  },
} as const;

// Index creation is staged through migrate-withdraw-method-index.ts. Disabling
// autoIndex prevents an API deployment from racing the required duplicate
// audit and trying to build a unique index over unresolved production data.
@Schema({ timestamps: true, autoIndex: false })
export class WithdrawMethod {
  @Prop({ required: true })
  account_no: string;

  @Prop({ required: true })
  account_name: string;

  @Prop({ required: true })
  bank_name: string;

  @Prop({ required: true })
  bank_code: string;

  @Prop({ required: false })
  is_default: boolean;

  @Prop({ type: Types.ObjectId, required: true, ref: 'User' })
  user_id: Types.ObjectId;
}

export const WithdrawMethodSchema =
  SchemaFactory.createForClass(WithdrawMethod);

WithdrawMethodSchema.index(WITHDRAW_METHOD_IDENTITY_INDEX.key, {
  name: WITHDRAW_METHOD_IDENTITY_INDEX.name,
  unique: true,
  partialFilterExpression:
    WITHDRAW_METHOD_IDENTITY_INDEX.partialFilterExpression,
});
