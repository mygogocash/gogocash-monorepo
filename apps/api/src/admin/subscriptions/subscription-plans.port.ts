/**
 * SubscriptionPlansPort: the data-access port of the subscription plans
 * (#6402 Part 22). `SubscriptionsService` reads and writes the plan
 * collection only through it. `MongoSubscriptionPlansAdapter` is the MongoDB
 * side, and every adapter runs `subscription-plans.port.contract.ts`.
 *
 * Every method is a query the service sent before the move, call for call: the
 * plan list, and the reads and writes of a plan's create, edit and delete.
 *
 * A plan is a money setting (its price, cycle and trial, #3960), so each save
 * and its Platform activity event commit together: the service makes the save
 * inside one `TransactionPort.run`, and every write takes the run's token. The
 * service keeps every decision: the fields an edit sets, the audit diff and the
 * answers. The port only reads and writes rows.
 *
 * Rows are plain objects (no document methods) with every stored field, each
 * value as the store keeps it: an id stays the store's id (an ObjectId on
 * MongoDB) and a date a date. The routes answer these rows whole, and the
 * audit event is built from their values, so neither changes with the move.
 * A plan id given to the port is its 24 hex characters.
 *
 * Every method is async, so a failure, even one raised while the query is
 * built, is a rejection. A store failure rejects: no method answers an empty
 * list, a missing row or a zero for a database that is down. Nothing here
 * logs. The plans have no unique key besides their id, which the store makes,
 * so no write answers a duplicate.
 */
import type { TransactionToken } from 'src/data-access/transaction.port';

/** A stored plan: plain, every stored field, each value as stored. */
export type SubscriptionPlanRow = Readonly<Record<string, unknown>>;

/**
 * A new plan as the admin sent it (`CreateSubscriptionPlanDto`). The store
 * adds what the plan schema defaults (`currency` THB, `features` [],
 * `trial_days` 0, `is_active` true), its id and its `createdAt` and
 * `updatedAt` stamps.
 */
export type NewSubscriptionPlan = Readonly<{
  name: string;
  description: string;
  price: number;
  currency?: string;
  billing_cycle: string;
  features?: string[];
  trial_days?: number;
  is_active?: boolean;
}>;

/**
 * The fields an edit sets, in the order the service set them. Only these
 * change; a field left out keeps its stored value.
 */
export type SubscriptionPlanPatch = Readonly<Partial<NewSubscriptionPlan>>;

export abstract class SubscriptionPlansPort {
  /**
   * Every plan, cheapest first: ascending `price`, a plan with no stored
   * price ahead of every priced one. Plans of one price come in no promised
   * order.
   */
  abstract listCheapestFirst(): Promise<SubscriptionPlanRow[]>;

  /**
   * Inside `tx`: stores one new plan and answers it as stored, with the
   * store's defaults, id and stamps. The store's rules refuse a plan with no
   * name, description, price or billing cycle: the call rejects and stores
   * nothing.
   */
  abstract create(
    plan: NewSubscriptionPlan,
    tx: TransactionToken,
  ): Promise<SubscriptionPlanRow>;

  /**
   * The plan with this id, or null when no plan has it. With `tx`, the read
   * runs inside that transaction and sees its writes; without it, the read
   * sees only what is committed.
   */
  abstract findById(
    id: string,
    tx?: TransactionToken,
  ): Promise<SubscriptionPlanRow | null>;

  /**
   * Inside `tx`: sets `patch`'s fields on the plan with this id, moves its
   * `updatedAt` (an empty patch moves only that), and answers the plan as it
   * is after the write. Null when no plan has this id: nothing is written.
   */
  abstract update(
    id: string,
    patch: SubscriptionPlanPatch,
    tx: TransactionToken,
  ): Promise<SubscriptionPlanRow | null>;

  /**
   * Inside `tx`: deletes the plan with this id. Answers how many plans the
   * delete removed: 1, or 0 when no plan has this id.
   */
  abstract deleteById(id: string, tx: TransactionToken): Promise<number>;
}
