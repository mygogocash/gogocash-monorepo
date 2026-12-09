import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel, getModelToken } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { PostgresCommerceCartAdapter } from './commerce-cart.postgres.adapter';

import { ACTIVE_CART_INDEX } from './cart-active-index.migration';
import {
  CommerceCartPort,
  type CartLineKey,
  type CartRow,
  type NewCartLine,
} from './commerce-cart.port';
import { Cart } from './schemas/cart.schema';

/**
 * The cart's lines without the given product and variant, as a pipeline
 * expression. It keeps a line when `String(product_id)` or `variant_sku`
 * differs, the same test the service ran in memory before #6464.
 */
function cartItemsExcept(productId: string, variantSku: string) {
  return {
    $filter: {
      input: '$items',
      as: 'line',
      cond: {
        $or: [
          {
            $ne: [{ $toString: '$$line.product_id' }, { $literal: productId }],
          },
          { $ne: ['$$line.variant_sku', { $literal: variantSku }] },
        ],
      },
    },
  };
}

/** The sum of `unit_amount * quantity` over the cart's lines, in line order. */
const CART_SUBTOTAL = {
  $reduce: {
    input: '$items',
    initialValue: 0,
    in: {
      $add: [
        '$$value',
        { $multiply: ['$$this.unit_amount', '$$this.quantity'] },
      ],
    },
  },
};

/** A duplicate-key error raised by the one-active-cart index, and no other. */
function isActiveCartDuplicate(error: unknown): boolean {
  const duplicate = error as {
    code?: unknown;
    keyPattern?: Record<string, unknown>;
  };
  return (
    duplicate?.code === 11000 &&
    JSON.stringify(duplicate.keyPattern ?? null) ===
      JSON.stringify(ACTIVE_CART_INDEX.key)
  );
}

/**
 * `CommerceCartPort` on MongoDB, the `commerce_carts` collection (#6464 Part
 * K6): each query is the one `CommerceService` sent before the move, with the
 * same filter, update, options, `.lean()` and `.exec()`. The active-cart read
 * and both line writes are lean, so a row is the stored document as it is.
 * The create is hydrated, as it was, so the schema's casts, defaults and
 * timestamps apply, and it answers the created document's `toObject()`. The
 * schema has no getter, transform or Map, and its only nested path is the
 * `items` array, which a create always fills (`[]`).
 */
@Injectable()
export class MongoCommerceCartAdapter extends CommerceCartPort {
  constructor(@InjectModel(Cart.name) private readonly cartModel: Model<Cart>) {
    super();
  }

  async findOrCreateActive(userId: string): Promise<CartRow> {
    const existing = await this.findActive(userId);
    if (existing) return existing;
    try {
      const created = await this.cartModel.create({
        user_id: userId,
        items: [],
        subtotal_amount: 0,
        currency: 'THB',
      });
      return created.toObject() as CartRow;
    } catch (error) {
      // Two first reads for one member at the same moment both insert. The
      // partial unique index on the active cart (cart-active-index.migration)
      // refuses the second insert; that request returns the cart that won.
      if (!isActiveCartDuplicate(error)) throw error;
      const winner = await this.findActive(userId);
      if (!winner) throw error;
      return winner;
    }
  }

  async putLine(
    cartId: Types.ObjectId,
    key: CartLineKey,
    line: NewCartLine,
  ): Promise<CartRow | null> {
    // Cast the line the way the cart schema casts an update (trim, uppercase,
    // numbers): the pipeline below is not cast by Mongoose.
    const cast = new this.cartModel({ items: [line] }).toObject().items[0]!;

    // One atomic update on the current cart: drop this product and variant's
    // line, append the new line, and total the result. A read-then-replace of
    // the whole array lost a line when two adds arrived together (#6464).
    return (await this.cartModel
      .findByIdAndUpdate(
        cartId,
        [
          {
            $set: {
              items: {
                $concatArrays: [
                  cartItemsExcept(key.productId, key.variantSku),
                  [{ $literal: cast }],
                ],
              },
            },
          },
          {
            $set: {
              currency: { $literal: cast.currency },
              subtotal_amount: CART_SUBTOTAL,
            },
          },
        ],
        { returnDocument: 'after', updatePipeline: true },
      )
      .lean()
      .exec()) as CartRow | null;
  }

  async removeLine(
    cartId: Types.ObjectId,
    key: CartLineKey,
  ): Promise<CartRow | null> {
    // One atomic update on the current cart, so a line another request adds
    // at the same moment is kept (#6464).
    return (await this.cartModel
      .findByIdAndUpdate(
        cartId,
        [
          { $set: { items: cartItemsExcept(key.productId, key.variantSku) } },
          { $set: { subtotal_amount: CART_SUBTOTAL } },
        ],
        { returnDocument: 'after', updatePipeline: true },
      )
      .lean()
      .exec()) as CartRow | null;
  }

  async markActiveConverted(userId: string): Promise<void> {
    await this.cartModel.updateMany(
      { user_id: userId, status: 'active' },
      { status: 'converted' },
    );
  }

  /** The member's active cart, lean; null when there is none. */
  private async findActive(userId: string): Promise<CartRow | null> {
    return (await this.cartModel
      .findOne({ user_id: userId, status: 'active' })
      .lean()
      .exec()) as CartRow | null;
  }
}

/** Registers `CommerceCartPort` for the active data store. */
export const COMMERCE_CART_PORT_PROVIDER: Provider = {
  provide: CommerceCartPort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Cart.name), optional: true },
  ],
  useFactory: (
    pool: Pool | null | undefined,
    cartModel: Model<Cart> | undefined,
  ): CommerceCartPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresCommerceCartAdapter(pool);
    }
    if (!cartModel) {
      throw new Error('Cart model is required when DATA_STORE is mongo.');
    }
    return new MongoCommerceCartAdapter(cartModel);
  },
};
