import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE } from '@gogocash/contracts';

import type { AdminGeoAccess } from '../scope/admin-geo-scope';
import type {
  ActiveCategoryRow,
  CategoryOrderPort,
} from './category-order.port';
import { CategoryOrderService } from './category-order.service';

/**
 * #6402 Part 26: `CategoryOrderService` on a stub `CategoryOrderPort`, in
 * CI. The service reads the active categories once, decides, writes the
 * positions once and appends the audit row, in that order, and lets every
 * failure escape as it came. The port's own behaviour is the contract's
 * (`category-order.port.contract.ts`); what goes to the store is the
 * adapter's spec. Ids are synthetic.
 */
const id = (n: number) => `6426f1${String(n).padStart(18, '0')}`;
const C1 = id(1);
const C2 = id(2);
const C3 = id(3);
const C4 = id(4);
const C7 = id(7);
const C8 = id(8);

const THAILAND: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const ACTOR = { id: 'admin-synthetic', label: 'Synthetic Admin' };

function build(rows: ActiveCategoryRow[] = []) {
  const steps: string[] = [];
  const port = {
    activeCategories: jest.fn(async () => {
      steps.push('read');
      return rows;
    }),
    setPositions: jest.fn(async (_ids: readonly string[]) => {
      steps.push('write');
    }),
  };
  const adminActivity = {
    append: jest.fn(async (_event: unknown) => {
      steps.push('audit');
    }),
  };
  const service = new CategoryOrderService(
    port as unknown as CategoryOrderPort,
    adminActivity as never,
  );
  return { service, port, adminActivity, steps };
}

/**
 * A promise already rejected with `error`, its rejection handled: a mutant
 * that drops the service's `await` then fails a named test here instead of
 * leaving a rejection unhandled, which crashes the Jest worker.
 */
function rejectedWith(error: Error): Promise<never> {
  const rejected = Promise.reject(error);
  rejected.catch(() => undefined);
  return rejected;
}

/** A promise the test settles itself. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const SIX: ActiveCategoryRow[] = [
  // Stored positions: C2 0, C1 and C7 1 (the id breaks the tie), C8 3; C3
  // null and C4 none follow, by id. The rows come in no order.
  { _id: C3, sort_order: null },
  { _id: C7, sort_order: 1 },
  { _id: C8, sort_order: 3 },
  { _id: C4 },
  { _id: C1, sort_order: 1 },
  { _id: C2, sort_order: 0 },
];

describe('CategoryOrderService on CategoryOrderPort (#6402 Part 26)', () => {
  it('reads once, writes the order as given once, then appends the audit row, and answers the order', async () => {
    const { service, port, adminActivity, steps } = build(SIX);
    const order = [C8, C3, C1, C2, C7, C4];

    const answer = await service.saveCategoryOrder(order, undefined, ACTOR);

    expect(answer).toEqual({ order: [C8, C3, C1, C2, C7, C4] });
    expect(steps).toEqual(['read', 'write', 'audit']);
    expect(port.activeCategories.mock.calls).toEqual([[]]);
    expect(port.setPositions.mock.calls).toEqual([[[C8, C3, C1, C2, C7, C4]]]);
    expect(adminActivity.append).toHaveBeenCalledTimes(1);
  });

  it('puts the order before the save in the audit row: placed by position, ties by id, then the unplaced by id', async () => {
    const { service, adminActivity } = build(SIX);

    await service.saveCategoryOrder([C8, C3, C1, C2, C7, C4], undefined, ACTOR);

    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'category.order.updated',
        entity_type: 'category_order',
        entity_id: 'global',
        actor_id: ACTOR.id,
        actor_label: ACTOR.label,
        metadata: expect.objectContaining({
          changes: [
            {
              field: 'order',
              from: [C2, C1, C7, C8, C3, C4],
              to: [C8, C3, C1, C2, C7, C4],
            },
          ],
        }),
      }),
    );
  });

  it('writes the empty list when no category is active and the order is empty, as it always did', async () => {
    const { service, port, steps } = build([]);

    await expect(service.saveCategoryOrder([])).resolves.toEqual({
      order: [],
    });

    expect(port.setPositions.mock.calls).toEqual([[[]]]);
    expect(steps).toEqual(['read', 'write']);
  });

  it.each([
    ['lists a category twice', [C1, C1, C2]],
    ['leaves a category out', [C1, C2]],
    ['names a category that is not active', [C1, C2, C4]],
  ])(
    'refuses (409) an order that %s, and writes nothing',
    async (_label, order) => {
      const { service, port, adminActivity } = build([
        { _id: C1, sort_order: 0 },
        { _id: C2 },
        { _id: C3, sort_order: null },
      ]);

      const answer = service.saveCategoryOrder(order, undefined, ACTOR);

      await expect(answer).rejects.toThrow(
        new ConflictException(ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE),
      );
      expect(port.activeCategories).toHaveBeenCalledTimes(1);
      expect(port.setPositions).not.toHaveBeenCalled();
      expect(adminActivity.append).not.toHaveBeenCalled();
    },
  );

  it('refuses a country team before it reads anything', async () => {
    const { service, port, adminActivity } = build(SIX);

    const answer = service.saveCategoryOrder([C1], THAILAND, ACTOR);

    await expect(answer).rejects.toThrow(ForbiddenException);
    expect(port.activeCategories).not.toHaveBeenCalled();
    expect(port.setPositions).not.toHaveBeenCalled();
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it('writes the positions and no audit row for a caller with no id', async () => {
    const { service, port, adminActivity, steps } = build(SIX);

    await service.saveCategoryOrder([C8, C3, C1, C2, C7, C4]);

    expect(steps).toEqual(['read', 'write']);
    expect(port.setPositions).toHaveBeenCalledTimes(1);
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it("lets the read's failure escape as it came, and writes nothing", async () => {
    const { service, port, adminActivity } = build(SIX);
    const failure = new Error('connection closed');
    port.activeCategories.mockReturnValueOnce(rejectedWith(failure));

    const answer = service.saveCategoryOrder([C1], undefined, ACTOR);

    await expect(answer).rejects.toBe(failure);
    expect(port.setPositions).not.toHaveBeenCalled();
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it("lets the write's failure escape as it came, and appends no audit row", async () => {
    const { service, port, adminActivity } = build(SIX);
    const failure = new Error('write refused');
    port.setPositions.mockReturnValueOnce(rejectedWith(failure));

    const answer = service.saveCategoryOrder(
      [C8, C3, C1, C2, C7, C4],
      undefined,
      ACTOR,
    );

    await expect(answer).rejects.toBe(failure);
    expect(port.setPositions).toHaveBeenCalledTimes(1);
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it("lets the audit row's failure escape after the positions are written", async () => {
    const { service, port, adminActivity, steps } = build(SIX);
    const failure = new Error('audit refused');
    adminActivity.append.mockReturnValueOnce(rejectedWith(failure));

    const answer = service.saveCategoryOrder(
      [C8, C3, C1, C2, C7, C4],
      undefined,
      ACTOR,
    );

    await expect(answer).rejects.toBe(failure);
    expect(port.setPositions).toHaveBeenCalledTimes(1);
    expect(steps).toEqual(['read', 'write']);
  });

  it('decides only after the read answers, and appends the audit row only after the write answers', async () => {
    const { service, port, adminActivity } = build();
    const read = deferred<ActiveCategoryRow[]>();
    const write = deferred<void>();
    port.activeCategories.mockReturnValueOnce(read.promise);
    port.setPositions.mockReturnValueOnce(write.promise);

    const answer = service.saveCategoryOrder([C1], undefined, ACTOR);
    await Promise.resolve();
    expect(port.setPositions).not.toHaveBeenCalled();

    read.resolve([{ _id: C1, sort_order: 0 }]);
    await new Promise((done) => setImmediate(done));
    expect(port.setPositions).toHaveBeenCalledTimes(1);
    expect(adminActivity.append).not.toHaveBeenCalled();

    write.resolve();
    await expect(answer).resolves.toEqual({ order: [C1] });
    expect(adminActivity.append).toHaveBeenCalledTimes(1);
  });
});
