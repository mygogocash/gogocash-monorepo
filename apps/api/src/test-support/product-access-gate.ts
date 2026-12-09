import type { AppChromeRowLike } from '@gogocash/contracts';

import { MongoAppChromeAdapter } from '../app-chrome/app-chrome.mongo.adapter';
import { AppChromeService } from '../app-chrome/app-chrome.service';
import type {
  ProductAccessMode,
  ProductAccessProduct,
} from '../product-access/can-use-product';
import { ProductAccessGate } from '../product-access/product-access-gate';
import { MongoProductAccessAdapter } from '../product-access/product-access.mongo.adapter';
import { ProductAccessService } from '../product-access/product-access.service';
import { MongoUserReadAdapter } from '../user/user-read.mongo.adapter';
import type { UserReadPort } from '../user/user-read.port';

import { queryReturning } from './query-returning';

type Switch = 'live' | 'hidden';

export type ProductAccessGateSeed = {
  /** Each product's mode; a product left out has no row, so it is Off. */
  modes: Partial<Record<ProductAccessProduct, ProductAccessMode>>;
  /** Member ids on each product's list. */
  grants?: Partial<Record<ProductAccessProduct, string[]>>;
  /** Stored `users` rows by id: the fields the gate reads. Absent id: no row. */
  members?: Record<string, Record<string, unknown>>;
  /** market_app_chrome cells: country, then product, then the switch. */
  switches?: Record<string, Partial<Record<ProductAccessProduct, Switch>>>;
  /** A read that fails, for the fail-closed cases. */
  failing?: { members?: Error; switches?: Error };
  /**
   * The port the gate reads through. When omitted, the real adapter wraps
   * the member stand-in, so a spec still sees the query the adapter sends.
   */
  users?: UserReadPort;
};

/** A query double that rejects however the caller finishes it. */
function queryRejecting(error: Error) {
  const fail = () => Promise.reject(error);
  const finished = {
    exec: fail,
    then: <R1, R2 = never>(
      onFulfilled?: ((result: never) => R1 | PromiseLike<R1>) | null,
      onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
    ) => fail().then(onFulfilled, onRejected),
  };
  const query: Record<string, unknown> = {
    exec: finished.exec,
    then: finished.then,
    select: () => query,
    lean: () => finished,
  };
  return query;
}

/**
 * #4921: the real ProductAccessGate over the real ProductAccessService and the
 * real AppChromeService, with only Mongo faked, so the mode rules, the
 * Thailand default and "no switch recorded is off" are the production ones.
 */
export function productAccessGateOver(seed: ProductAccessGateSeed) {
  const userReads: string[] = [];
  let switchReads = 0;
  /** The `maxTimeMS` each read was given, by read. */
  const bounds: { members: number[]; switches: number[] } = {
    members: [],
    switches: [],
  };
  const bounded = (
    query: Record<string, unknown>,
    record: number[],
  ): Record<string, unknown> => {
    query.maxTimeMS = (ms: number) => {
      record.push(ms);
      return query;
    };
    return query;
  };
  const accessModel = {
    findOne: ({ product }: { product: ProductAccessProduct }) =>
      queryReturning(
        seed.modes[product] ? { product, mode: seed.modes[product] } : null,
      ),
  };
  const grantModel = {
    find: ({ product }: { product: ProductAccessProduct }) =>
      queryReturning(
        (seed.grants?.[product] ?? []).map((user_id) => ({ user_id })),
      ),
  };
  const userModel = {
    findById: (id: string) => {
      userReads.push(id);
      if (seed.failing?.members) {
        return bounded(queryRejecting(seed.failing.members), bounds.members);
      }
      const members = seed.members ?? {};
      return bounded(
        queryReturning(id in members ? { _id: id, ...members[id] } : null),
        bounds.members,
      );
    },
  };
  const rows: AppChromeRowLike[] = Object.entries(seed.switches ?? {}).flatMap(
    ([market, products]) =>
      Object.entries(products).map(([product, destination]) => ({
        market,
        slot: `feature.${product}`,
        destination,
      })),
  );
  const entryModel = {
    find: () => {
      switchReads += 1;
      return bounded(
        seed.failing?.switches
          ? queryRejecting(seed.failing.switches)
          : queryReturning(rows),
        bounds.switches,
      );
    },
  };

  const access = new ProductAccessService(
    new MongoProductAccessAdapter(
      accessModel as never,
      grantModel as never,
      {} as never,
    ),
  );
  const appChrome = new AppChromeService(
    new MongoAppChromeAdapter(entryModel as never),
    {} as never,
    {} as never,
  );
  const gate = new ProductAccessGate(
    access,
    appChrome,
    seed.users ?? new MongoUserReadAdapter(userModel as never),
  );
  return {
    gate,
    userReads,
    bounds,
    switchReads: () => switchReads,
  };
}
