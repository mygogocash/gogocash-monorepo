import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

export const FLASH_SALE_MARKET_LOCK_COLLECTION = 'flash_sale_market_locks';

/**
 * One row per market, written only to serialise Flash Sale admin saves.
 *
 * "One enabled campaign per market" is a read (the overlap check) followed by
 * a write to a different document, so two concurrent saves could each read no
 * clash and both commit. Every enabled save bumps its market's row inside the
 * same transaction first; concurrent savers then write the same document, the
 * later one gets a write conflict, and `withTransaction` retries it against
 * the committed campaign (a 409).
 *
 * New collection, expand-only. The row is provisioned outside the transaction,
 * which also creates the collection outside any transaction.
 */
@Schema({ collection: FLASH_SALE_MARKET_LOCK_COLLECTION, versionKey: false })
export class FlashSaleMarketLock {
  /** The ISO 3166-1 alpha-2 market the row serialises. */
  @Prop({ type: String, required: true })
  _id: string;

  /** Bumped by every enabled save in the market; the value carries no meaning. */
  @Prop({ type: Number, required: true, default: 0 })
  rev: number;
}

export const FlashSaleMarketLockSchema =
  SchemaFactory.createForClass(FlashSaleMarketLock);
