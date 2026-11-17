import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { TasksPort } from './tasks.port';

/**
 * The contract every `TasksPort` adapter keeps (#6401 Part 10a). The MongoDB
 * adapter runs it on a fake in CI and on a real replica set; a Postgres adapter
 * runs the same suite.
 *
 * Every filter predicate has a decoy: a row that meets every other condition
 * and differs in that one alone, stored before the wanted row, so a read with
 * the predicate dropped would find the decoy first. Each spelling the status
 * pattern lists (`approved` and `paid`) has rows that only it can match. The
 * write is checked for the row it may change (only its own fields) and for
 * every row it must leave alone. A store failure rejects with an error whose
 * message is not the unfinished-port sentinel, and each failure test first
 * asks the healthy port the same question, so the red run, which points the
 * port at a stub that throws the sentinel, fails on an assertion. Data is
 * synthetic.
 */
const UNBUILT_PORT_SENTINEL = 'tasks port is not built';

type Row = Record<string, unknown>;

export interface TasksContractHarness {
  port(): TasksPort;
  reset(): Promise<void>;
  /**
   * Conversions, written outside the port in this order. `_id` and `user_id`
   * are 24-digit hex text here, and the harness stores each in the store's own
   * id kind. A key a row lacks is absent, and a key set to null is stored as
   * null.
   */
  storeConversions(rows: Row[]): Promise<void>;
  /** Journalled transitions, written outside the port. */
  storeTransitions(rows: Row[]): Promise<void>;
  /** The conversion with this hex id as stored, read outside the port, or null. */
  storedConversion(hexId: string): Promise<Row | null>;
  /** The store's own id for a 24-digit hex text. */
  idOf(hexId: string): unknown;
  /** The update stamp the store writes on a conversion it updates, if it keeps one. */
  updateStampField: string | null;
  /** A port over a store whose every read and write fails. */
  brokenPort(): TasksPort;
}

/** A 24-digit hex id: the text of a row or member id. */
const hex = (n: number): string => `6561a${String(n).padStart(19, '0')}`;

const BOUGHT = new Date('2026-10-20T05:00:00.000Z');

/** A conversion the sweep could pick up: an Involve order the partner paid. */
const conversionRow = (n: number, over: Row = {}, omit: string[] = []): Row => {
  const merged: Row = {
    _id: hex(n),
    conversion_id: 9000 + n,
    source: 'involve',
    provider_account: 'th',
    provider_conversion_id: `p-${9000 + n}`,
    offer_id: 101,
    offer_name: 'Shop Alpha',
    user_id: hex(500 + n),
    conversion_status: 'paid',
    currency: 'THB',
    sale_amount: 250,
    payout: 20,
    datetime_conversion: BOUGHT,
    ...over,
  };
  for (const key of omit) delete merged[key];
  return merged;
};

/** A journalled transition of the conversion at (involve, th, p-9001). */
const transitionRow = (n: number, over: Row = {}, omit: string[] = []): Row => {
  const merged: Row = {
    transition_id: `t-${n}`,
    source: 'involve',
    provider_account: 'th',
    provider_conversion_id: 'p-9001',
    transition_version: n,
    to_status: 'approved',
    quarantined: false,
    occurred_at: BOUGHT,
    ...over,
  };
  for (const key of omit) delete merged[key];
  return merged;
};

const ADDRESS = {
  source: 'involve',
  provider_account: 'th',
  provider_conversion_id: 'p-9001',
};

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  const pending = run();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await pending.catch((caught: unknown) => {
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(TypeError);
    expect((caught as Error).message).not.toContain(UNBUILT_PORT_SENTINEL);
  });
}

/**
 * The port's answer. A rejection fails the test as an assertion that names the
 * error, so the red run against the throwing stub fails on assertions only.
 */
async function answered<T>(pending: Promise<T>): Promise<T> {
  let failure: unknown;
  const value = await pending.catch((caught: unknown) => {
    failure = caught;
    return undefined;
  });
  expect(failure).toBeUndefined();
  return value as T;
}

/** The listed ids as hex text, sorted, from rows that must each hold only `_id`. */
function idsOf(rows: Array<{ _id: unknown }>): string[] {
  expectPlainRow(rows);
  for (const each of rows) expect(Object.keys(each)).toEqual(['_id']);
  return rows.map((each) => String(each._id)).sort();
}

export function describeTasksPortContract(
  name: string,
  harness: () => TasksContractHarness,
): void {
  describe(`TasksPort contract (${name})`, () => {
    let h: TasksContractHarness;

    beforeAll(() => {
      h = harness();
    });

    beforeEach(async () => {
      await h.reset();
    });

    describe('nonCanonicalApprovedConversionIds', () => {
      it('lists every spelling of approved and paid other than the exact approved, and only those', async () => {
        await h.storeConversions([
          // Decoys first: each fails one part of the rule.
          conversionRow(1, { conversion_status: 'approved' }),
          conversionRow(2, { conversion_status: 'pending' }),
          conversionRow(3, { conversion_status: 'rejected' }),
          conversionRow(4, { conversion_status: 'unapproved' }),
          conversionRow(5, { conversion_status: 'prepaid' }),
          conversionRow(6, { conversion_status: 'paid out' }),
          conversionRow(7, { conversion_status: 'approved!' }),
          conversionRow(8, { conversion_status: null }),
          conversionRow(9, {}, ['conversion_status']),
          conversionRow(10, { conversion_status: 1 }),
          // The paid spelling only.
          conversionRow(11, { conversion_status: 'paid' }),
          conversionRow(12, { conversion_status: 'Paid' }),
          conversionRow(13, { conversion_status: '  PAID  ' }),
          conversionRow(14, { conversion_status: '\tpaid' }),
          // The approved spelling only.
          conversionRow(15, { conversion_status: 'Approved' }),
          conversionRow(16, { conversion_status: ' approved ' }),
          conversionRow(17, { conversion_status: 'APPROVED\t' }),
        ]);

        const rows = await answered(
          h.port().nonCanonicalApprovedConversionIds(),
        );

        expect(idsOf(rows)).toEqual(
          [11, 12, 13, 14, 15, 16, 17].map(hex).sort(),
        );
      });

      it('answers an empty list when every status is canonical or another word', async () => {
        await h.storeConversions([
          conversionRow(1, { conversion_status: 'approved' }),
          conversionRow(2, { conversion_status: 'pending' }),
        ]);

        await expect(
          h.port().nonCanonicalApprovedConversionIds(),
        ).resolves.toEqual([]);
      });

      it('throws when the store fails', async () => {
        await expect(
          h.port().nonCanonicalApprovedConversionIds(),
        ).resolves.toEqual([]);
        await expectStoreFailure(() =>
          h.brokenPort().nonCanonicalApprovedConversionIds(),
        );
      });
    });

    describe('nonCanonicalApprovedConversion', () => {
      it('returns the row with this id as stored, every field and value, and no other row', async () => {
        const wanted = conversionRow(2, {
          aff_sub1: `user_id:${hex(502)}`,
          provider_payload: { order: 'A-1', lines: [1, 2] },
          tags: ['first', 'second'],
          partner_status: null,
          createdAt: BOUGHT,
        });
        await h.storeConversions([
          // Another row with the same status, stored first: the id decoy.
          conversionRow(1),
          wanted,
          conversionRow(3),
        ]);

        const found = await answered(
          h.port().nonCanonicalApprovedConversion(h.idOf(hex(2))),
        );

        expectPlainRow(found);
        expect(found).toEqual(await h.storedConversion(hex(2)));
        expect(String(found?._id)).toBe(hex(2));
        expect(String(found?.user_id)).toBe(hex(502));
        expect(found).toMatchObject({
          conversion_id: 9002,
          aff_sub1: `user_id:${hex(502)}`,
          provider_payload: { order: 'A-1', lines: [1, 2] },
          tags: ['first', 'second'],
          partner_status: null,
          datetime_conversion: BOUGHT,
          createdAt: BOUGHT,
        });
      });

      it.each([
        ['paid', 'paid'],
        ['Paid', 'paid'],
        ['  PAID  ', 'paid'],
        ['Approved', 'approved'],
        [' approved ', 'approved'],
      ])(
        'returns a row whose status is %p (the %s spelling)',
        async (status) => {
          await h.storeConversions([
            conversionRow(1, { conversion_status: 'approved' }),
            conversionRow(2, { conversion_status: status }),
          ]);

          const found = await answered(
            h.port().nonCanonicalApprovedConversion(h.idOf(hex(2))),
          );

          expect(String(found?._id)).toBe(hex(2));
          expect(found?.conversion_status).toBe(status);
        },
      );

      it.each([
        ['moved to the exact approved', 'approved'],
        ['moved to rejected', 'rejected'],
        ['moved to pending', 'pending'],
        ['a word that only contains paid', 'prepaid'],
      ])(
        'returns null for a row whose status %s, though another row still qualifies',
        async (_label, status) => {
          await h.storeConversions([
            conversionRow(1),
            conversionRow(2, { conversion_status: status }),
          ]);

          await expect(
            h.port().nonCanonicalApprovedConversion(h.idOf(hex(2))),
          ).resolves.toBeNull();
        },
      );

      it('returns null when no row has the id, though another row qualifies', async () => {
        await h.storeConversions([conversionRow(1)]);

        await expect(
          h.port().nonCanonicalApprovedConversion(h.idOf(hex(9))),
        ).resolves.toBeNull();
      });

      it('throws when the store fails', async () => {
        await expect(
          h.port().nonCanonicalApprovedConversion(h.idOf(hex(9))),
        ).resolves.toBeNull();
        await expectStoreFailure(() =>
          h.brokenPort().nonCanonicalApprovedConversion(h.idOf(hex(9))),
        );
      });
    });

    describe('keepPartnerPaidWord', () => {
      /** The paid word written onto row `n`, while its status is `statusAsRead`. */
      const keep = (n: number, statusAsRead: string): Promise<void> =>
        answered(
          h.port().keepPartnerPaidWord(h.idOf(hex(n)), statusAsRead, {
            partner_status: 'paid',
          }),
        );

      /** The row with the update stamp left out, when the store keeps one. */
      const withoutStamp = (row: Row | null): Row | null => {
        if (!row || !h.updateStampField) return row;
        const copy = { ...row };
        delete copy[h.updateStampField];
        return copy;
      };

      it('writes the word onto the row with this id while its status is the one read, and changes nothing else', async () => {
        await h.storeConversions([
          // The same status under another id, stored first: the id decoy.
          conversionRow(1),
          conversionRow(2, { partner_status: 'approved' }),
          conversionRow(3),
        ]);
        const before = await h.storedConversion(hex(2));
        const decoyBefore = await h.storedConversion(hex(1));
        const laterBefore = await h.storedConversion(hex(3));

        await expect(
          h.port().keepPartnerPaidWord(h.idOf(hex(2)), 'paid', {
            partner_status: 'paid',
          }),
        ).resolves.toBeUndefined();

        expect(withoutStamp(await h.storedConversion(hex(2)))).toEqual(
          withoutStamp({ ...before, partner_status: 'paid' }),
        );
        expect(await h.storedConversion(hex(1))).toEqual(decoyBefore);
        expect(await h.storedConversion(hex(3))).toEqual(laterBefore);
      });

      it('leaves a row whose status changed since the read, and every other row', async () => {
        await h.storeConversions([
          conversionRow(1),
          conversionRow(2, { conversion_status: 'rejected' }),
        ]);
        const before = await h.storedConversion(hex(2));
        const decoyBefore = await h.storedConversion(hex(1));

        await keep(2, 'paid');

        expect(await h.storedConversion(hex(2))).toEqual(before);
        expect(await h.storedConversion(hex(1))).toEqual(decoyBefore);
      });

      it('matches the status exactly as read: a padded spelling is not folded', async () => {
        await h.storeConversions([
          conversionRow(1, { conversion_status: '  PAID  ' }),
          conversionRow(2, { conversion_status: '  PAID  ' }),
        ]);
        const before = await h.storedConversion(hex(1));

        await keep(1, 'paid');
        expect(await h.storedConversion(hex(1))).toEqual(before);

        await keep(2, '  PAID  ');
        expect(await h.storedConversion(hex(2))).toMatchObject({
          conversion_status: '  PAID  ',
          partner_status: 'paid',
        });
      });

      it('two sweeps writing one row at once leave it as one write would', async () => {
        await h.storeConversions([conversionRow(1), conversionRow(2)]);
        const before = await h.storedConversion(hex(2));
        const decoyBefore = await h.storedConversion(hex(1));

        await Promise.all([keep(2, 'paid'), keep(2, 'paid')]);

        expect(withoutStamp(await h.storedConversion(hex(2)))).toEqual(
          withoutStamp({ ...before, partner_status: 'paid' }),
        );
        expect(await h.storedConversion(hex(1))).toEqual(decoyBefore);
      });

      it('throws when the store fails', async () => {
        await expect(
          h.port().keepPartnerPaidWord(h.idOf(hex(9)), 'paid', {
            partner_status: 'paid',
          }),
        ).resolves.toBeUndefined();
        await expectStoreFailure(() =>
          h.brokenPort().keepPartnerPaidWord(h.idOf(hex(9)), 'paid', {
            partner_status: 'paid',
          }),
        );
      });
    });

    describe('conversionTransitions', () => {
      it('returns the transitions at the address, each with only its version, target and quarantine flag', async () => {
        await h.storeTransitions([
          // One decoy per part of the address, each stored first.
          transitionRow(11, { source: 'accesstrade' }),
          transitionRow(12, { provider_account: 'vn' }),
          transitionRow(13, { provider_conversion_id: 'p-9002' }),
          transitionRow(1),
          transitionRow(2, { to_status: 'rejected', quarantined: true }),
          transitionRow(3, { to_status: 'approved' }, ['quarantined']),
        ]);

        const rows = await answered(h.port().conversionTransitions(ADDRESS));

        expectPlainRow(rows);
        const byVersion = [...rows].sort(
          (a, b) => Number(a.transition_version) - Number(b.transition_version),
        );
        expect(byVersion).toEqual([
          { transition_version: 1, to_status: 'approved', quarantined: false },
          { transition_version: 2, to_status: 'rejected', quarantined: true },
          { transition_version: 3, to_status: 'approved' },
        ]);
        for (const each of byVersion) {
          expect(Object.keys(each).sort()).toEqual(
            ['quarantined', 'to_status', 'transition_version'].filter(
              (key) => key in each,
            ),
          );
        }
      });

      it('answers an empty list for an address with no transitions, though its neighbours have some', async () => {
        await h.storeTransitions([
          transitionRow(11, { source: 'accesstrade' }),
          transitionRow(12, { provider_account: 'vn' }),
          transitionRow(13, { provider_conversion_id: 'p-9002' }),
        ]);

        await expect(h.port().conversionTransitions(ADDRESS)).resolves.toEqual(
          [],
        );
      });

      it('throws when the store fails', async () => {
        await expect(h.port().conversionTransitions(ADDRESS)).resolves.toEqual(
          [],
        );
        await expectStoreFailure(() =>
          h.brokenPort().conversionTransitions(ADDRESS),
        );
      });
    });
  });
}
