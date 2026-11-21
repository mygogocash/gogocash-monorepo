/**
 * SubscriptionsPort: the data-access port of the members' subscriptions
 * (#6402 Part 22b). `SubscriptionsService` reads and writes the subscription
 * collection only through it, as it reads and writes the plans only through
 * `SubscriptionPlansPort` (Part 22a). `MongoSubscriptionsAdapter` is the
 * MongoDB side, and every adapter runs `subscriptions.port.contract.ts`.
 *
 * Every method is a query the service sent before the move, call for call:
 * the counts by status and by plan, the revenue of the plans the
 * subscriptions point at, the members who hold them, one page of them and how
 * many there are, one subscription with its member and plan, and an admin's
 * action on one. The service keeps every decision: the criteria, the page,
 * which fields of the member and the plan a read brings along, the market
 * check, and what an action changes. The port only reads and writes rows.
 *
 * Rows are plain objects (no document methods). A subscription row keeps
 * every stored field, each value as the store keeps it: an id stays the
 * store's id (an ObjectId on MongoDB) and a date a date. The routes answer
 * these rows whole, so neither changes with the move. A subscription or plan
 * id given to the port is its 24 hex characters, and a member id is 24 hex
 * characters in lower case.
 *
 * A read is sent when its method is called. A read that fails while it is
 * built throws at once, as the model's own call did, so a caller's
 * `Promise.all` list stops where it stopped before; a read that fails when it
 * runs rejects. A store failure rejects: no method answers an empty list, a
 * zero or a missing row for a database that is down. Nothing here logs.
 */

/** A stored subscription: plain, every stored field, each value as stored. */
export type SubscriptionRow = Readonly<Record<string, unknown>>;

/**
 * Which subscriptions a read looks at. Each field that is given narrows the
 * read; a field left out does not, so `{}` looks at every subscription.
 */
export type SubscriptionCriteria = Readonly<{
  /** Only the subscriptions in this status, as stored. */
  status?: string;
  /**
   * Only the subscriptions on this plan: the plan's id, 24 hex characters. A
   * subscription that keeps its plan as the id's text is not on it.
   */
  planId?: string;
  /**
   * Only the subscriptions held by one of these members, each a member id in
   * lower case. A subscription may keep its member as the store's id or as
   * that id's text in lower case; both are held by the member, and text in
   * upper case is not. An empty list matches no subscription.
   */
  memberIds?: readonly string[];
}>;

/** One group of a count: the value its subscriptions share, as stored, and how many share it. */
export type SubscriptionCountRow = Readonly<{ _id: unknown; count: number }>;

/** A member who holds a subscription: the member value as stored. */
export type SubscriptionHolderRow = Readonly<{ _id: unknown }>;

/** The prices of the plans a set of subscriptions points at, summed. */
export type SubscriptionRevenueRow = Readonly<{
  _id: null;
  total_revenue: number;
}>;

/** One page of a list: how many rows to pass over, and how many to answer at most. */
export type SubscriptionPage = Readonly<{ skip: number; limit: number }>;

/** A reference a subscription holds: its member (`user_id`) or its plan (`plan_id`). */
export type SubscriptionReference = 'user_id' | 'plan_id';

/** One reference a read fills in, and the fields it brings along. */
export type SubscriptionJoin = Readonly<{
  path: SubscriptionReference;
  /** The field names of the row the reference points at, one space apart. */
  fields: string;
}>;

/**
 * The references a read fills in, in the order given. A reference is
 * replaced by the row it points at, with that row's id and the fields named
 * (each one only where the row stores it), or by null when no row has that
 * id. A reference kept as an id's text in lower case finds its row; text in
 * upper case finds none, and a stored value that is no id at all fails the
 * whole read. Built as the reads were written before the move:
 * `SubscriptionJoins.none().populate('user_id', 'email username')`.
 */
export class SubscriptionJoins {
  private constructor(readonly list: readonly SubscriptionJoin[]) {}

  /** No reference filled in. */
  static none(): SubscriptionJoins {
    return new SubscriptionJoins([]);
  }

  /** These references, then `path` filled in with `fields`. */
  populate(path: SubscriptionReference, fields: string): SubscriptionJoins {
    return new SubscriptionJoins([...this.list, { path, fields }]);
  }
}

/**
 * What an admin's action sets on a subscription, in the order the service
 * sets it. A field left out keeps its stored value.
 */
export type SubscriptionChange = Readonly<{
  status?: string;
  paused_at?: Date | null;
  cancelled_at?: Date | null;
  current_period_end?: Date;
}>;

export abstract class SubscriptionsPort {
  /**
   * How many of the matching subscriptions are in each status: one row per
   * status as stored (`_id`), in no promised order, and no row when none
   * matches.
   */
  abstract countByStatus(
    criteria: SubscriptionCriteria,
  ): Promise<SubscriptionCountRow[]>;

  /**
   * The revenue of the matching subscriptions: one row, `{ _id: null,
   * total_revenue }`, the sum of the price of the plan each one points at.
   * A subscription whose plan is gone, or keeps no price, adds nothing but
   * still makes the row, so the row may hold 0. No row when none matches.
   */
  abstract planRevenue(
    criteria: SubscriptionCriteria,
  ): Promise<SubscriptionRevenueRow[]>;

  /**
   * How many of the matching subscriptions are on each plan: one row per
   * plan value as stored (`_id`), so a plan kept once as its id and once as
   * text makes two rows. In no promised order; no row when none matches.
   */
  abstract countByPlan(
    criteria: SubscriptionCriteria,
  ): Promise<SubscriptionCountRow[]>;

  /**
   * The members who hold the matching subscriptions: one row per member
   * value as stored (`_id`), each value once, in no promised order.
   */
  abstract holders(
    criteria: SubscriptionCriteria,
  ): Promise<SubscriptionHolderRow[]>;

  /**
   * One page of the matching subscriptions, newest `createdAt` first (two of
   * one instant in no promised order), with `joins` filled in: `page.skip`
   * rows passed over, then at most `page.limit` rows.
   */
  abstract listNewestFirst(
    criteria: SubscriptionCriteria,
    page: SubscriptionPage,
    joins: SubscriptionJoins,
  ): Promise<SubscriptionRow[]>;

  /** How many subscriptions match, whatever the page. */
  abstract count(criteria: SubscriptionCriteria): Promise<number>;

  /** The subscription with this id, with `joins` filled in, or null. */
  abstract findById(
    id: string,
    joins: SubscriptionJoins,
  ): Promise<SubscriptionRow | null>;

  /**
   * An admin's action on the subscription with this id. Reads it, hands the
   * row to `decide`, sets the fields `decide` answers in their order, writes
   * them, and answers the row as read with those fields set and `updatedAt`
   * as written.
   *
   * Only a field whose value changes is written, and `updatedAt` moves to
   * now when one does; a field the action leaves alone keeps whatever the
   * store holds then, even a value written after the read. The store's rules
   * for a subscription apply to the whole row: a row they refuse is not
   * written, and the call rejects. A subscription that is gone by the time
   * of the write rejects too, whether or not a field changes.
   *
   * Null when no subscription has this id: `decide` is not called and nothing
   * is written. When `decide` rejects, the call rejects with its error and
   * nothing is written.
   */
  abstract change(
    id: string,
    decide: (row: SubscriptionRow) => Promise<SubscriptionChange>,
  ): Promise<SubscriptionRow | null>;
}
