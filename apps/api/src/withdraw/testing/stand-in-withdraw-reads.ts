import { MongoWithdrawReadAdapter } from '../withdraw-read.mongo.adapter';
import type { WithdrawReadPort } from '../withdraw-read.port';
import type { WithdrawService } from '../withdraw.service';

/**
 * #6405 Part 25a: specs that build `WithdrawService` with stand-in models.
 *
 * The balance gate now reads through `WithdrawReadPort`. These helpers give
 * such a spec the real `MongoWithdrawReadAdapter` over its own stand-ins, so
 * every call the spec pins still reaches the same stand-in with the same
 * arguments, and every row it answers still reaches the service.
 *
 * One thing differs: where main read a member or the fee row hydrated, the
 * adapter answers the document's `toObject()`. A stand-in answers a plain
 * row, which has none. So a row a stand-in's `findOne` answers is given a
 * `toObject()` that answers the row itself, unchanged: the service sees the
 * very object the stand-in answered, as it did on main.
 */
type Fn = (...args: unknown[]) => unknown;

/** The six models the adapter reads, as a spec hands them in. */
export type WithdrawReadStandIns = {
  userModel: unknown;
  feeRateModel: unknown;
  conversionModel: unknown;
  withdrawModel: unknown;
  walletAdjustmentModel: unknown;
  userMyCashbackModel: unknown;
};

const isObject = (value: unknown): value is object =>
  (typeof value === 'object' && value !== null) || typeof value === 'function';

/** The row, answering itself from `toObject()` when it has none. */
function withToObject(row: unknown): unknown {
  if (!isObject(row)) return row;
  if (typeof (row as { toObject?: unknown }).toObject === 'function') {
    return row;
  }
  return new Proxy(row, {
    get: (target, prop, receiver) =>
      prop === 'toObject' ? () => target : Reflect.get(target, prop, receiver),
  });
}

/** A stand-in `findOne` answer, read the way the adapter reads it. */
function asHydrated(result: unknown): unknown {
  if (!isObject(result)) return result;
  const exec = (result as { exec?: unknown }).exec;
  if (typeof exec === 'function') {
    return new Proxy(result, {
      get: (target, prop, receiver) =>
        prop === 'exec'
          ? (...args: unknown[]) =>
              Promise.resolve((exec as Fn).apply(target, args)).then(
                withToObject,
              )
          : prop === 'toObject' &&
              typeof Reflect.get(target, prop, receiver) !== 'function'
            ? () => target
            : Reflect.get(target, prop, receiver),
    });
  }
  if (typeof (result as { then?: unknown }).then === 'function') {
    return Promise.resolve(result).then(withToObject);
  }
  return withToObject(result);
}

/** The stand-in model, with each `findOne` answer read as hydrated. */
function hydratedStandIn(model: unknown): unknown {
  if (!isObject(model)) return model;
  return new Proxy(model, {
    get: (target, prop, receiver) => {
      const value: unknown = Reflect.get(target, prop, receiver);
      if (prop !== 'findOne' || typeof value !== 'function') return value;
      return (...args: unknown[]) =>
        asHydrated((value as Fn).apply(target, args));
    },
  });
}

/** The read port over a spec's stand-in models. */
export function standInWithdrawReadPort(
  models: WithdrawReadStandIns,
): WithdrawReadPort {
  return new MongoWithdrawReadAdapter(
    hydratedStandIn(models.userModel) as never,
    hydratedStandIn(models.feeRateModel) as never,
    models.conversionModel as never,
    models.withdrawModel as never,
    models.walletAdjustmentModel as never,
    models.userMyCashbackModel as never,
  );
}

/**
 * The service, with its balance gate reading through the port over the
 * stand-in models it already holds. For a service built by position or with
 * `Object.create`: call it after the models are in place.
 */
export function withStandInWithdrawReads<T extends WithdrawService>(
  service: T,
): T {
  const slots = service as unknown as Record<string, unknown>;
  const storeSlots =
    slots.store && typeof slots.store === 'object'
      ? (slots.store as Record<string, unknown>)
      : {};
  slots.withdrawReads = standInWithdrawReadPort({
    userModel: slots.userModel ?? storeSlots.userModel,
    feeRateModel: slots.feeRateModel ?? storeSlots.feeRateModel,
    conversionModel: slots.conversionModel ?? storeSlots.conversionModel,
    withdrawModel: slots.withdrawModel ?? storeSlots.withdrawModel,
    walletAdjustmentModel:
      slots.walletAdjustmentModel ?? storeSlots.walletAdjustmentModel,
    userMyCashbackModel:
      slots.userMyCashbackModel ?? storeSlots.userMyCashbackModel,
  });
  return service;
}
