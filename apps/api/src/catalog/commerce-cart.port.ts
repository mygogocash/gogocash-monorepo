import type { Types } from 'mongoose';

import type { Cart, CartItem } from './schemas/cart.schema';

/**
 * The member carts' port (Neon move, #6464 Part K6). `CommerceService` reads
 * and writes the `commerce_carts` collection through it for the member's cart
 * (`GET /commerce/cart`), a line put (`POST` and `PUT /commerce/cart/items`)
 * and a line removal (`DELETE /commerce/cart/items/:productId/:variantSku`).
 * The checkout reads the member's cart through it too.
 * `MongoCommerceCartAdapter` is the MongoDB side, and every adapter runs
 * `commerce-cart.port.contract.ts`.
 *
 * A cart is money state: its lines and subtotal become the order's at
 * checkout. Every write is one atomic write on the store, so two requests for
 * one member at the same moment never lose a line or leave two active carts.
 *
 * Rows are plain. A read returns the cart as stored, unchecked: a field the
 * stored row lacks is absent (no schema default fills it), and ids stay
 * `ObjectId`. A store failure throws; it is never an empty cart or a null.
 */

/** A cart as stored, with the fields the schema's timestamps add. */
export type CartRow = Cart & {
  _id: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
  __v?: number;
};

/** A cart line as the service built it from a validated request. */
export type NewCartLine = Readonly<CartItem>;

/** Which line of a cart a put replaces or a removal drops. */
export type CartLineKey = {
  /**
   * The product id as the request gave it. A line matches when its stored
   * `product_id`, as a hex string, is exactly this text.
   */
  productId: string;
  /** The variant SKU as the request gave it, compared exactly. */
  variantSku: string;
};

export abstract class CommerceCartPort {
  /**
   * The member's active cart: the cart whose `user_id` is exactly `userId`
   * and whose `status` is `active`. When the member has none, stores an empty
   * one (no lines, subtotal 0, currency THB, status active, with `createdAt`,
   * `updatedAt` and `__v: 0`) and answers it.
   *
   * When another request stores the member's active cart at the same moment
   * and the store's one-active-cart rule (the partial unique index of
   * `cart-active-index.migration.ts`) refuses this store, answers the cart
   * that won. Without that rule both stores land and each request answers its
   * own cart, as before #6464.
   *
   * A refusal of anything else is thrown unchanged: the schema's own checks
   * (an empty `userId` fails its required check) and a duplicate on any other
   * unique key. So is the refusal when the winning cart is no longer active by
   * the time it is read again. Any other store failure throws.
   */
  abstract findOrCreateActive(userId: string): Promise<CartRow>;

  /**
   * In one write on the cart with this id: drops every line that matches
   * `key`, appends `line` (cast as the cart schema casts a line: text trimmed,
   * the currency upper-cased, the product id an `ObjectId`; no check runs),
   * sets the cart's `currency` to the line's, sets `subtotal_amount` to the
   * sum of `unit_amount * quantity` over the lines, and moves `updatedAt` to
   * the time of the write. A line another request adds or removes at the same
   * moment is kept or dropped as that request wrote it.
   *
   * Answers the cart as stored after the write, or null when no cart has this
   * id; nothing is stored then. The cart's status is not read: the write
   * lands on a cart of any status.
   */
  abstract putLine(
    cartId: Types.ObjectId,
    key: CartLineKey,
    line: NewCartLine,
  ): Promise<CartRow | null>;

  /**
   * In one write on the cart with this id: drops every line that matches
   * `key`, sets `subtotal_amount` to the sum over the lines left, and moves
   * `updatedAt` to the time of the write. Removing a line the cart does not
   * hold changes only `subtotal_amount` (recomputed) and `updatedAt`.
   *
   * Answers the cart as stored after the write, or null when no cart has this
   * id; nothing is stored then.
   */
  abstract removeLine(
    cartId: Types.ObjectId,
    key: CartLineKey,
  ): Promise<CartRow | null>;

  /** Marks active carts for `userId` as `converted` after order payment succeeds. */
  abstract markActiveConverted(userId: string): Promise<void>;
}
