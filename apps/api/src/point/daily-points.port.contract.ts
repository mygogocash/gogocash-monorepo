import { REFERRAL_BONUS_DEFAULT_PERCENT } from 'src/point/referral-bonus';
import { REFERRAL_BONUS_PARTNER_PAID_FROM } from 'src/point/referral-bonus-state';
import { REFERRAL_REWARD_DEFAULTS } from 'src/point/referral-reward-settings';
import { legacyPurchasePointKey } from 'src/tasks/legacy-reward-identity';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import { conversionOfferJoin } from 'src/withdraw/conversion-offer-identity.util';
import {
  QUEST_REWARD_OFFER_NAME,
  REFERRAL_BONUS_OFFER_NAME,
} from 'src/withdraw/synthetic-payout-conversion';

import type {
  DailyPointsPort,
  PurchaseAwardWindow,
  PurchasePointsScan,
} from './daily-points.port';
import { planPurchasePayoutStamp } from './purchase-payout-repair';
import { planReferralBonusSweep } from './referral-bonus-sweep';

/**
 * The contract every `DailyPointsPort` adapter keeps (#6403 Part 2b-1). The
 * MongoDB adapter runs it on a fake in CI and on a real replica set; a
 * Postgres adapter runs the same suite.
 *
 * The four methods it shares with the tasks module's purchase points
 * (`offerMaxCaps`, `referralBonusHook`, `referralBonusPercent` and
 * `awardPurchasePoints`) keep the cases #6401 Part 10b's contract holds after
 * its three reviews (`tasks/tasks.port.contract.ts`): each collaborator and
 * each callback is handed in with an effect leaving it out would not have.
 *
 * Every filter predicate has a decoy: a row that meets every other condition
 * and differs in that one alone, stored before the wanted rows, so a read with
 * the predicate dropped would find the decoy. Each decoy is also stored alone.
 * Each branch of a disjunction (the status spellings, the member's id or tag,
 * the approval date or the purchase date, the window or the hold) has a row
 * that only it can match, and the branch that joins two conditions (no
 * approval date, and bought inside the window) has a decoy for each. Each
 * window bound has a row on each side of it.
 *
 * Each write is checked for the row it may change (only its own fields), for
 * every row it must leave alone, and against a row that changed after it was
 * read. The award is checked against a second holder: a later award from a
 * read another award has since overtaken. A store failure rejects with the
 * store's own error (the harness says what its broken store raises), never an
 * error made around it, and never the unfinished-port sentinel; each failure
 * test first asks the healthy port the same question, so the red run, which
 * points the port at a stub that rejects with the sentinel, fails on an
 * assertion. Data is synthetic.
 */
const UNBUILT_PORT_SENTINEL = 'daily points port is not built';

type Row = Record<string, unknown>;

export interface DailyPointsContractHarness {
  port(): DailyPointsPort;
  /** The port over a store that keeps no partner offers. */
  portWithoutOffers(): DailyPointsPort;
  reset(): Promise<void>;
  /**
   * Conversions, written outside the port in this order. `_id` and `user_id`
   * are 24-digit hex text here, and the harness stores each in the store's own
   * id kind. A key a row lacks is absent, and a key set to null is stored as
   * null.
   */
  storeConversions(rows: Row[]): Promise<void>;
  /** The conversion with this hex id as stored, read outside the port, or null. */
  storedConversion(hexId: string): Promise<Row | null>;
  /** Every conversion as stored, read outside the port, in no promised order. */
  storedConversions(): Promise<Row[]>;
  /** Sets these fields on a stored conversion outside the port, as a postback would. */
  changeConversion(hexId: string, fields: Row): Promise<void>;
  /** Members (`_id` hex text, stored as the store's id), outside the port. */
  storeMembers(rows: Row[]): Promise<void>;
  /** Partner offers, written outside the port. */
  storeOffers(rows: Row[]): Promise<void>;
  /** Fee rate rows, written outside the port. */
  storeFeeRates(rows: Row[]): Promise<void>;
  /** Every referral payout as stored, read outside the port. */
  storedReferralPayouts(): Promise<Row[]>;
  /**
   * Builds the payout records' unique origin index, as the payout record
   * sync's apply step does; until then the dual write runs as off.
   */
  buildPayoutRecordIndex(): Promise<void>;
  /** Every payout record as stored, read outside the port. */
  storedPayoutRecords(): Promise<Row[]>;
  /** The store's own id for a 24-digit hex text. */
  idOf(hexId: string): unknown;
  /** The update stamp the store writes on a conversion it updates, if it keeps one. */
  updateStampField: string | null;
  /** A port over a store whose every read and write fails. */
  brokenPort(): DailyPointsPort;
  /**
   * Whether `error` is the broken store's own failure, as the store raised
   * it, and not an error made around it (the Plan's fifth item: a store
   * failure reaches the caller as the store's own error).
   */
  isStoreFailure(error: unknown): boolean;
  /**
   * The kind (`error.name`) of the broken store's own failure, as the settle
   * step and the clawback log it when they count it rather than throw it.
   */
  storeFailureKind: string;
  /**
   * Referral payout rows (`_id`, `referrer_id` and `referee_id` hex text,
   * stored as the store's ids), written outside the port.
   */
  storeReferralPayouts(rows: Row[]): Promise<void>;
  /** Every wallet line (`walletadjustments`) as stored, read outside the port. */
  storedWalletLines(): Promise<Row[]>;
  /** The port over a store that keeps no wallet lines. */
  portWithoutWalletLines(): DailyPointsPort;
}

/** What a harness can run beyond the rest of the contract. */
export type DailyPointsContractOptions = {
  /**
   * Whether the store runs the clawback's aggregation pipelines (a `$lookup`
   * with `$expr`). A fake of the models that cannot skips the clawback's
   * cases, and says so in their titles; `clawbackWired` runs everywhere.
   */
  clawback: boolean;
};

/** A 24-digit hex id: the text of a row or member id. */
const hex = (n: number): string => `6561d${String(n).padStart(19, '0')}`;

/** The purchase-date window: bought at or after FROM and before UNTIL. */
const FROM = new Date('2026-11-15T05:00:00.000Z');
const UNTIL = new Date('2026-12-15T05:00:00.000Z');
const IN_WINDOW = new Date('2026-12-01T05:00:00.000Z');
/** The repaired window: 90 days of milliseconds before NOW, up to NOW. */
const NOW = UNTIL;
const DAY = 86_400_000;
const CUTOFF = new Date(NOW.getTime() - 90 * DAY);
/** Long before both windows. */
const LONG_AGO = new Date('2026-06-01T05:00:00.000Z');
const ms = (at: Date, offset: number): Date => new Date(at.getTime() + offset);

const PURCHASE_DATE_SCAN: PurchasePointsScan = {
  window: 'purchase_date',
  from: FROM,
  until: UNTIL,
};
const REPAIR_WINDOW: PurchaseAwardWindow = { now: NOW, windowDays: 90 };
const APPROVAL_SCAN: PurchasePointsScan = {
  window: 'approval',
  ...REPAIR_WINDOW,
};

/** A member id the purchases name; `memberHex(n)` is row n's member. */
const memberHex = (n: number): string => hex(600 + n);

/** A conversion's identity: its id and the provider ids its payout key comes from. */
const identityOf = (n: number): Row => ({
  _id: hex(100 + n),
  conversion_id: 8000 + n,
  source: 'involve',
  provider_account: 'th',
  provider_conversion_id: `p-${8000 + n}`,
});

/**
 * An approved purchase as ingested, which the payout repair has not stamped:
 * approved by the network inside both windows and bought inside them.
 */
const unstampedRow = (n: number, over: Row = {}, omit: string[] = []): Row => {
  const merged: Row = {
    ...identityOf(n),
    offer_id: 101,
    offer_name: 'Shop Alpha',
    user_id: memberHex(n),
    aff_sub1: `user_id:${memberHex(n)}`,
    conversion_status: 'approved',
    currency: 'THB',
    sale_amount: 250,
    payout: 20,
    datetime_conversion: IN_WINDOW,
    lifecycle_occurred_at: IN_WINDOW,
    ...over,
  };
  for (const key of omit) delete merged[key];
  return merged;
};

/**
 * A purchase ready for its points: approved, unpaid, reconciled, bought in
 * both windows, with the payout key the purchase writer derives from its
 * identity, and no approval date.
 */
const purchaseRow = (n: number, over: Row = {}, omit: string[] = []): Row => {
  const merged: Row = {
    ...unstampedRow(n, {}, ['lifecycle_occurred_at']),
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
    legacy_point_payout_key: legacyPurchasePointKey(identityOf(n)),
    ...over,
  };
  for (const key of omit) delete merged[key];
  return merged;
};

/** A ledger stand-in that credits each payout key once, and counts every ask. */
function ledger() {
  const credited = new Map<string, number>();
  const asks: unknown[][] = [];
  return {
    credited,
    asks,
    pointService: {
      hasOtherPurchaseCredit: async () => false,
      addPointsToUser: async (...args: unknown[]) => {
        asks.push(args);
        const key = String(args[4]);
        if (!credited.has(key)) credited.set(key, Number(args[1]));
        return {};
      },
    },
  };
}

/** Runs `body` with these variables set (undefined unsets), and puts them back after. */
async function withEnv<T>(
  values: Record<string, string | undefined>,
  body: () => Promise<T>,
): Promise<T> {
  const saved = Object.keys(values).map(
    (name) => [name, process.env[name]] as const,
  );
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  try {
    return await body();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/**
 * Runs `body` with the Max cap dates at the wallet's defaults, whatever the
 * shell running this has set, and puts them back after.
 */
const withDefaultMaxCapDates = (body: () => Promise<void>): Promise<void> =>
  withEnv(
    { MAX_CAP_ENFORCE_FROM: undefined, UPSIZE_MAX_CAP_ENFORCE_FROM: undefined },
    body,
  );

/**
 * Runs `body` with only `Date` faked at `at` (see `fakeDateAt`), and puts the
 * real clock back after, whatever `body` does.
 */
async function atDate<T>(at: Date, body: () => Promise<T>): Promise<T> {
  fakeDateAt(at);
  try {
    return await body();
  } finally {
    jest.useRealTimers();
  }
}

/** Only `Date` is faked, at `at`: the driver's timers run as usual. */
function fakeDateAt(at: Date): void {
  jest.useFakeTimers({
    now: at,
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
}

/** The running harness's own failure test (see `isStoreFailure`). */
let isStoreFailure: (error: unknown) => boolean = () => false;

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  const pending = run();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await pending.catch((caught: unknown) => {
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(TypeError);
    expect((caught as Error).message).not.toContain(UNBUILT_PORT_SENTINEL);
    // The store's own error, never one made around it.
    expect({
      storeFailure: isStoreFailure(caught),
      error: `${(caught as Error).name}: ${(caught as Error).message}`,
    }).toEqual({
      storeFailure: true,
      error: `${(caught as Error).name}: ${(caught as Error).message}`,
    });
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

const idOfRow = (row: Row): string => String(row._id);

export function describeDailyPointsPortContract(
  name: string,
  harness: () => DailyPointsContractHarness,
  options: DailyPointsContractOptions = { clawback: true },
): void {
  describe(`DailyPointsPort contract (${name})`, () => {
    let h: DailyPointsContractHarness;

    beforeAll(() => {
      h = harness();
      isStoreFailure = (error) => h.isStoreFailure(error);
    });

    beforeEach(async () => {
      await h.reset();
    });

    describe('purchasesToMakePayable', () => {
      /** Each row differs from a stampable purchase in one condition alone. */
      const decoys: Array<[string, Row]> = [
        ['a pending status', unstampedRow(1, { conversion_status: 'pending' })],
        [
          'a capitalised Approved',
          unstampedRow(2, { conversion_status: 'Approved' }),
        ],
        ['a padded paid', unstampedRow(3, { conversion_status: ' paid' })],
        ['points already added', unstampedRow(4, { add_point: true })],
        ['a payout of 0', unstampedRow(5, { payout: 0 })],
        ['a payout stored as text', unstampedRow(6, { payout: '20' })],
        [
          'a reconciliation already ready',
          unstampedRow(7, { legacy_point_reconciliation_status: 'ready' }),
        ],
        [
          'an approval a millisecond before the window, bought inside it',
          unstampedRow(8, { lifecycle_occurred_at: ms(CUTOFF, -1) }),
        ],
        [
          'an approval at the window end, bought inside it',
          unstampedRow(9, { lifecycle_occurred_at: NOW }),
        ],
        [
          'a null approval date, bought inside the window',
          unstampedRow(10, { lifecycle_occurred_at: null }),
        ],
        [
          'no approval date, bought a millisecond before the window',
          unstampedRow(11, { datetime_conversion: ms(CUTOFF, -1) }, [
            'lifecycle_occurred_at',
          ]),
        ],
        [
          'no approval date, bought at the window end',
          unstampedRow(12, { datetime_conversion: NOW }, [
            'lifecycle_occurred_at',
          ]),
        ],
        [
          'no approval date and no purchase date',
          unstampedRow(13, {}, [
            'lifecycle_occurred_at',
            'datetime_conversion',
          ]),
        ],
      ];
      /** Each row matches through one branch of a disjunction, or a bound. */
      const wanted: Array<[string, Row]> = [
        ['an approved purchase', unstampedRow(31)],
        ['the paid spelling', unstampedRow(32, { conversion_status: 'paid' })],
        ['points marked not added', unstampedRow(33, { add_point: false })],
        [
          'a quarantined reconciliation',
          unstampedRow(34, {
            legacy_point_reconciliation_status: 'quarantined',
          }),
        ],
        [
          'a null reconciliation',
          unstampedRow(35, { legacy_point_reconciliation_status: null }),
        ],
        [
          'an approval at the window start, bought before it',
          unstampedRow(36, {
            lifecycle_occurred_at: CUTOFF,
            datetime_conversion: LONG_AGO,
          }),
        ],
        [
          'an approval a millisecond before the window end, bought before the window',
          unstampedRow(37, {
            lifecycle_occurred_at: ms(NOW, -1),
            datetime_conversion: LONG_AGO,
          }),
        ],
        [
          'no approval date, bought at the window start',
          unstampedRow(38, { datetime_conversion: CUTOFF }, [
            'lifecycle_occurred_at',
          ]),
        ],
        [
          'no approval date, bought a millisecond before the window end',
          unstampedRow(39, { datetime_conversion: ms(NOW, -1) }, [
            'lifecycle_occurred_at',
          ]),
        ],
      ];

      it('lists every purchase the repair may stamp, and only those', async () => {
        await h.storeConversions([
          ...decoys.map(([, row]) => row),
          ...wanted.map(([, row]) => row),
        ]);

        const rows = await answered(
          h.port().purchasesToMakePayable(REPAIR_WINDOW),
        );

        expectPlainRow(rows);
        expect(rows.map(idOfRow).sort()).toEqual(
          wanted.map(([, row]) => idOfRow(row)).sort(),
        );
      });

      it.each(decoys)('leaves out %s', async (_label, row) => {
        await h.storeConversions([row]);

        await expect(
          h.port().purchasesToMakePayable(REPAIR_WINDOW),
        ).resolves.toEqual([]);
      });

      it.each(wanted)('lists %s', async (_label, row) => {
        await h.storeConversions([row]);

        const rows = await answered(
          h.port().purchasesToMakePayable(REPAIR_WINDOW),
        );

        expect(rows.map(idOfRow)).toEqual([idOfRow(row)]);
      });

      it.each([
        ['1.9 days as one whole day', 1.9],
        ['0 days as one day', 0],
      ])('counts %s', async (_label, windowDays) => {
        await h.storeConversions([
          unstampedRow(40, { lifecycle_occurred_at: ms(NOW, -DAY) }),
          unstampedRow(41, { lifecycle_occurred_at: ms(NOW, -DAY - 1) }),
        ]);

        const rows = await answered(
          h.port().purchasesToMakePayable({ now: NOW, windowDays }),
        );

        expect(rows.map(idOfRow)).toEqual([hex(140)]);
      });

      it('returns each purchase as stored: every field and value, and no field it lacks', async () => {
        await h.storeConversions([
          unstampedRow(1, { conversion_status: 'pending' }),
          unstampedRow(31, {
            provider_payload: { order: 'A-1', lines: [1, 2] },
            tags: ['first', 'second'],
            partner_status: null,
            createdAt: IN_WINDOW,
          }),
        ]);

        const rows = await answered(
          h.port().purchasesToMakePayable(REPAIR_WINDOW),
        );

        expect(rows).toHaveLength(1);
        expectPlainRow(rows[0]);
        expect(rows[0]).toEqual(await h.storedConversion(hex(131)));
        expect(rows[0]._id).toEqual(h.idOf(hex(131)));
        expect('add_point' in rows[0]).toBe(false);
        expect('legacy_point_reconciliation_status' in rows[0]).toBe(false);
        expect(String(rows[0].user_id)).toBe(memberHex(31));
      });

      it('throws when the store fails', async () => {
        await expect(
          h.port().purchasesToMakePayable(REPAIR_WINDOW),
        ).resolves.toEqual([]);
        await expectStoreFailure(() =>
          h.brokenPort().purchasesToMakePayable(REPAIR_WINDOW),
        );
      });
    });

    describe('makePurchasePayable', () => {
      /** The stamp the repair plans for row n, at NOW. */
      const stampOf = (row: Row) => {
        const plan = planPurchasePayoutStamp(row, NOW);
        if (plan.ok === false) throw new Error(`no stamp: ${plan.reason}`);
        return plan.update;
      };
      /** A stored row without its update stamp, where the store keeps one. */
      const unstamped = (row: Row | null): Row => {
        const copy = { ...(row ?? {}) };
        if (h.updateStampField) delete copy[h.updateStampField];
        return copy;
      };

      it('writes the stamp onto the row with this id, its fields only, and leaves every other row', async () => {
        // The other row first, so a stamp that named no id would hit it.
        await h.storeConversions([unstampedRow(32), unstampedRow(31)]);
        const before = await h.storedConversion(hex(131));
        const other = await h.storedConversion(hex(132));
        const stamp = stampOf(unstampedRow(31));

        await expect(
          answered(h.port().makePurchasePayable(h.idOf(hex(131)), stamp)),
        ).resolves.toBeUndefined();

        expect(stamp).toEqual({
          legacy_point_reconciliation_status: 'ready',
          legacy_point_reconciliation_version: 1,
          legacy_point_payout_key: legacyPurchasePointKey(identityOf(31)),
          legacy_point_reconciled_at: NOW,
          legacy_point_balance_only: true,
        });
        expect(unstamped(await h.storedConversion(hex(131)))).toEqual({
          ...unstamped(before),
          ...stamp,
        });
        expect(await h.storedConversion(hex(132))).toEqual(other);
      });

      it.each([
        ['points marked not added', { add_point: false }],
        [
          'a pending reconciliation',
          { legacy_point_reconciliation_status: 'pending' },
        ],
        ['a null reconciliation', { legacy_point_reconciliation_status: null }],
      ])('stamps a row with %s', async (_label, over) => {
        await h.storeConversions([unstampedRow(31, over)]);
        const stamp = stampOf(unstampedRow(31));

        await answered(h.port().makePurchasePayable(h.idOf(hex(131)), stamp));

        expect(await h.storedConversion(hex(131))).toMatchObject(stamp);
      });

      it.each([
        ['paid since it was read', { add_point: true }],
        [
          'quarantined since it was read',
          { legacy_point_reconciliation_status: 'quarantined' },
        ],
      ])('leaves a row %s', async (_label, since) => {
        await h.storeConversions([unstampedRow(31)]);
        const stamp = stampOf(unstampedRow(31));
        await h.changeConversion(hex(131), since);
        const changed = await h.storedConversion(hex(131));

        await answered(h.port().makePurchasePayable(h.idOf(hex(131)), stamp));

        expect(await h.storedConversion(hex(131))).toEqual(changed);
      });

      it('creates no row for an id no row has', async () => {
        await h.storeConversions([unstampedRow(32)]);
        const before = await h.storedConversions();

        await answered(
          h
            .port()
            .makePurchasePayable(h.idOf(hex(131)), stampOf(unstampedRow(31))),
        );

        expect(await h.storedConversions()).toEqual(before);
      });

      it('throws when the store fails', async () => {
        await h.storeConversions([unstampedRow(31)]);
        const stamp = stampOf(unstampedRow(31));
        await expect(
          h.port().makePurchasePayable(h.idOf(hex(131)), stamp),
        ).resolves.toBeUndefined();
        await expectStoreFailure(() =>
          h.brokenPort().makePurchasePayable(h.idOf(hex(131)), stamp),
        );
      });
    });

    describe.each([
      [
        'purchase_date',
        PURCHASE_DATE_SCAN,
        // Window decoys of the purchase-date scan.
        [
          [
            'a purchase just before the window, never held',
            purchaseRow(17, { datetime_conversion: ms(FROM, -1) }),
          ],
          [
            'a purchase at the window end',
            purchaseRow(18, { datetime_conversion: UNTIL }),
          ],
          [
            'no purchase date, never held',
            purchaseRow(19, {}, ['datetime_conversion']),
          ],
          [
            'an approval inside the window, bought before it',
            purchaseRow(21, {
              datetime_conversion: ms(FROM, -1),
              lifecycle_occurred_at: IN_WINDOW,
            }),
          ],
        ],
        // Window rows of the purchase-date scan.
        [
          [
            'a purchase at the window start',
            purchaseRow(35, { datetime_conversion: FROM }),
          ],
          [
            'a purchase a millisecond before the window end',
            purchaseRow(40, { datetime_conversion: ms(UNTIL, -1) }),
          ],
          [
            'a purchase bought inside the window whose approval date is null',
            purchaseRow(41, { lifecycle_occurred_at: null }),
          ],
        ],
      ],
      [
        'approval',
        APPROVAL_SCAN,
        [
          [
            'an approval a millisecond before the window, bought inside it',
            purchaseRow(17, { lifecycle_occurred_at: ms(CUTOFF, -1) }),
          ],
          [
            'an approval at the window end, bought inside it',
            purchaseRow(18, { lifecycle_occurred_at: NOW }),
          ],
          [
            'a null approval date, bought inside the window',
            purchaseRow(19, { lifecycle_occurred_at: null }),
          ],
          [
            'no approval date, bought a millisecond before the window, never held',
            purchaseRow(21, { datetime_conversion: ms(CUTOFF, -1) }),
          ],
          [
            'no approval date, bought at the window end',
            purchaseRow(22, { datetime_conversion: NOW }),
          ],
          [
            'no approval date and no purchase date, never held',
            purchaseRow(23, {}, ['datetime_conversion']),
          ],
        ],
        [
          [
            'an approval at the window start, bought before it',
            purchaseRow(35, {
              lifecycle_occurred_at: CUTOFF,
              datetime_conversion: LONG_AGO,
            }),
          ],
          [
            'an approval a millisecond before the window end, bought before it',
            purchaseRow(40, {
              lifecycle_occurred_at: ms(NOW, -1),
              datetime_conversion: LONG_AGO,
            }),
          ],
          [
            'no approval date, bought at the window start',
            purchaseRow(41, { datetime_conversion: CUTOFF }),
          ],
          [
            'no approval date, bought a millisecond before the window end',
            purchaseRow(42, { datetime_conversion: ms(NOW, -1) }),
          ],
        ],
      ],
    ] as Array<
      [string, PurchasePointsScan, Array<[string, Row]>, Array<[string, Row]>]
    >)(
      'purchasesDueForPoints, by the %s window',
      (_window, scan, windowDecoys, windowRows) => {
        /** Each row differs from a ready purchase in one condition alone. */
        const decoys: Array<[string, Row]> = [
          [
            'a pending status',
            purchaseRow(1, { conversion_status: 'pending' }),
          ],
          [
            'a capitalised Approved',
            purchaseRow(2, { conversion_status: 'Approved' }),
          ],
          ['a padded paid', purchaseRow(3, { conversion_status: ' paid' })],
          ['points already added', purchaseRow(4, { add_point: true })],
          ['a payout of 0', purchaseRow(5, { payout: 0 })],
          ['a payout stored as text', purchaseRow(6, { payout: '20' })],
          [
            'a reconciliation already completed',
            purchaseRow(7, { legacy_point_reconciliation_status: 'completed' }),
          ],
          [
            'reconciliation version 2',
            purchaseRow(8, { legacy_point_reconciliation_version: 2 }),
          ],
          [
            'an empty payout key',
            purchaseRow(9, { legacy_point_payout_key: '' }),
          ],
          ['no payout key', purchaseRow(10, {}, ['legacy_point_payout_key'])],
          [
            'a payout key that is not text',
            purchaseRow(11, { legacy_point_payout_key: 7 }),
          ],
          [
            'a quest reward flag',
            purchaseRow(12, { quest_synthetic_reward: true }),
          ],
          [
            'a quest reward name',
            purchaseRow(13, { offer_name: QUEST_REWARD_OFFER_NAME }),
          ],
          [
            'a referral bonus name',
            purchaseRow(14, { offer_name: REFERRAL_BONUS_OFFER_NAME }),
          ],
          [
            'no member id and a tag that names none',
            purchaseRow(15, { aff_sub1: 'campaign:summer' }, ['user_id']),
          ],
          [
            'no member id and a tag that names a member after a prefix, not at its start',
            purchaseRow(20, { aff_sub1: `ref:user_id:${memberHex(20)}` }, [
              'user_id',
            ]),
          ],
          [
            'a null member id and no tag',
            purchaseRow(16, { user_id: null }, ['aff_sub1']),
          ],
          ...windowDecoys,
        ];
        /** Each row matches through one branch of a disjunction, or a bound. */
        const wanted: Array<[string, Row]> = [
          ['an approved purchase', purchaseRow(31)],
          ['the paid spelling', purchaseRow(32, { conversion_status: 'paid' })],
          ['a member named by the tag alone', purchaseRow(33, {}, ['user_id'])],
          ['a member named by the id alone', purchaseRow(34, {}, ['aff_sub1'])],
          [
            'a hold long before the window',
            purchaseRow(36, {
              datetime_conversion: LONG_AGO,
              lifecycle_occurred_at: LONG_AGO,
              purchase_points_held_at: ms(LONG_AGO, DAY),
            }),
          ],
          [
            'a hold with no purchase date',
            purchaseRow(37, { purchase_points_held_at: ms(LONG_AGO, DAY) }, [
              'datetime_conversion',
            ]),
          ],
          ['points marked not added', purchaseRow(38, { add_point: false })],
          [
            'a quest reward flag of false',
            purchaseRow(39, { quest_synthetic_reward: false }),
          ],
          ...windowRows,
        ];

        it('lists every purchase ready for its points, and only those', async () => {
          await h.storeConversions([
            ...decoys.map(([, row]) => row),
            ...wanted.map(([, row]) => row),
          ]);

          const rows = await answered(h.port().purchasesDueForPoints(scan));

          expectPlainRow(rows);
          expect(rows.map(idOfRow).sort()).toEqual(
            wanted.map(([, row]) => idOfRow(row)).sort(),
          );
        });

        it.each(decoys)('leaves out %s', async (_label, row) => {
          await h.storeConversions([row]);

          await expect(h.port().purchasesDueForPoints(scan)).resolves.toEqual(
            [],
          );
        });

        it.each(wanted)('lists %s', async (_label, row) => {
          await h.storeConversions([row]);

          const rows = await answered(h.port().purchasesDueForPoints(scan));

          expect(rows.map(idOfRow)).toEqual([idOfRow(row)]);
        });

        it('returns each purchase as stored: every field and value, and no field it lacks', async () => {
          await h.storeConversions([
            purchaseRow(1, { conversion_status: 'pending' }),
            purchaseRow(31, {
              provider_payload: { order: 'A-1', lines: [1, 2] },
              tags: ['first', 'second'],
              partner_status: null,
              legacy_point_amount: 120,
              createdAt: IN_WINDOW,
            }),
          ]);

          const rows = await answered(h.port().purchasesDueForPoints(scan));

          expect(rows).toHaveLength(1);
          expectPlainRow(rows[0]);
          expect(rows[0]).toEqual(await h.storedConversion(hex(131)));
          expect(rows[0]._id).toEqual(h.idOf(hex(131)));
          expect('add_point' in rows[0]).toBe(false);
          expect('lifecycle_occurred_at' in rows[0]).toBe(false);
          expect(String(rows[0].user_id)).toBe(memberHex(31));
        });

        it('throws when the store fails', async () => {
          await expect(h.port().purchasesDueForPoints(scan)).resolves.toEqual(
            [],
          );
          await expectStoreFailure(() =>
            h.brokenPort().purchasesDueForPoints(scan),
          );
        });
      },
    );

    describe('purchasesDueForPoints, by the approval window, in whole days', () => {
      it.each([
        ['1.9 days as one whole day', 1.9],
        ['0 days as one day', 0],
      ])('counts %s', async (_label, windowDays) => {
        await h.storeConversions([
          purchaseRow(43, {
            lifecycle_occurred_at: ms(NOW, -DAY),
            datetime_conversion: LONG_AGO,
          }),
          purchaseRow(44, {
            lifecycle_occurred_at: ms(NOW, -DAY - 1),
            datetime_conversion: LONG_AGO,
          }),
        ]);

        const rows = await answered(
          h.port().purchasesDueForPoints({
            window: 'approval',
            now: NOW,
            windowDays,
          }),
        );

        expect(rows.map(idOfRow)).toEqual([hex(143)]);
      });
    });

    describe('awardPurchasePoints', () => {
      const T1 = new Date('2026-12-15T05:00:00.000Z');
      const T2 = new Date('2026-12-15T06:00:00.000Z');
      const openMember = (n: number, over: Row = {}): Row => ({
        _id: memberHex(n),
        wallet_frozen: false,
        disabled: false,
        ...over,
      });

      /** The purchase with this row number, as the scan hands it over. */
      async function scanned(n: number): Promise<Row & { _id: unknown }> {
        const rows = await answered(
          h.port().purchasesDueForPoints(PURCHASE_DATE_SCAN),
        );
        const row = rows.find((each) => idOfRow(each) === hex(100 + n));
        expect(row).toBeDefined();
        return row!;
      }

      it("pays an open member's ready purchase once through the caller's ledger, and completes it in this store, and no other purchase", async () => {
        await h.storeMembers([openMember(31), openMember(1)]);
        await h.storeConversions([purchaseRow(1), purchaseRow(31)]);
        const other = await h.storedConversion(hex(101));
        const book = ledger();

        const outcome = await answered(
          h.port().awardPurchasePoints(await scanned(31), {
            pointService: book.pointService as never,
            thbPerUsd: 35,
          }),
        );

        const key = String(purchaseRow(31).legacy_point_payout_key);
        expect(outcome).toEqual({ payout_key: key, amount: 250 });
        expect([...book.credited]).toEqual([[key, 250]]);
        expect(book.asks).toEqual([[memberHex(31), 250, 8031, undefined, key]]);
        expect(await h.storedConversion(hex(131))).toMatchObject({
          add_point: true,
          legacy_point_reconciliation_status: 'completed',
          legacy_point_amount: 250,
        });
        expect(
          (await h.storedConversion(hex(131)))?.legacy_point_completed_at,
        ).toBeInstanceOf(Date);
        expect(await h.storedConversion(hex(101))).toEqual(other);
      });

      it.each([
        ['frozen', { wallet_frozen: true }, 'frozen'],
        ['disabled', { disabled: true }, 'disabled'],
        [
          'closed (anonymized)',
          { anonymized_at: new Date('2026-11-01T05:00:00.000Z') },
          'closed',
        ],
        [
          'closed (deletion scheduled)',
          { deletion_scheduled_for: new Date('2026-12-30T05:00:00.000Z') },
          'closed',
        ],
      ])(
        "holds a %s member's purchase in this store, and credits nothing",
        async (_label, state, reason) => {
          await h.storeMembers([openMember(31, state)]);
          await h.storeConversions([purchaseRow(31)]);
          const book = ledger();

          const outcome = await answered(
            h.port().awardPurchasePoints(await scanned(31), {
              pointService: book.pointService as never,
              thbPerUsd: 35,
            }),
          );

          expect(outcome).toMatchObject({
            skipped: 'member_on_hold',
            hold_reason: reason,
            hold_recorded: true,
            member_id: memberHex(31),
          });
          expect(book.asks).toEqual([]);
          const row = await h.storedConversion(hex(131));
          expect(row?.purchase_points_held_at).toBeInstanceOf(Date);
          expect(row?.purchase_points_hold_reason).toBe(reason);
          expect(row?.add_point).toBeUndefined();
          expect(row?.legacy_point_reconciliation_status).toBe('ready');
        },
      );

      it("freezes a dollar purchase's amount at the caller's rate before it pays", async () => {
        await h.storeMembers([openMember(31)]);
        await h.storeConversions([
          purchaseRow(31, { currency: 'USD', sale_amount: 10 }),
        ]);
        const book = ledger();

        const outcome = await answered(
          h.port().awardPurchasePoints(await scanned(31), {
            pointService: book.pointService as never,
            thbPerUsd: 35,
          }),
        );

        expect(outcome).toMatchObject({ amount: 350 });
        expect(await h.storedConversion(hex(131))).toMatchObject({
          legacy_point_amount: 350,
          add_point: true,
        });
      });

      // #6800 review, Low 1 (#6799 row G6): every other call hands in 35, so
      // an adapter that wrote 35 itself would pass them all.
      it("freezes a dollar purchase's amount at a second rate the caller hands in, not at one it knows", async () => {
        await h.storeMembers([openMember(31)]);
        await h.storeConversions([
          purchaseRow(31, { currency: 'USD', sale_amount: 10 }),
        ]);
        const book = ledger();

        const outcome = await answered(
          h.port().awardPurchasePoints(await scanned(31), {
            pointService: book.pointService as never,
            thbPerUsd: 36,
          }),
        );

        expect(outcome).toMatchObject({ amount: 360 });
        expect([...book.credited.values()]).toEqual([360]);
        expect(await h.storedConversion(hex(131))).toMatchObject({
          legacy_point_amount: 360,
          add_point: true,
        });
      });

      it('keeps the first completion when a second holder awards a purchase it read before the first completed', async () => {
        await h.storeMembers([openMember(31)]);
        await h.storeConversions([
          purchaseRow(31, { legacy_point_amount: 250 }),
        ]);
        // Both holders read the purchase before either awards it.
        const firstRead = await scanned(31);
        const secondRead = await scanned(31);
        const book = ledger();
        const key = String(purchaseRow(31).legacy_point_payout_key);

        fakeDateAt(T1);
        try {
          await expect(
            h.port().awardPurchasePoints(firstRead, {
              pointService: book.pointService as never,
              thbPerUsd: 35,
            }),
          ).resolves.toEqual({ payout_key: key, amount: 250 });
          jest.setSystemTime(T2);
          await expect(
            h.port().awardPurchasePoints(secondRead, {
              pointService: book.pointService as never,
              thbPerUsd: 35,
            }),
          ).resolves.toEqual({ payout_key: key, amount: 250 });
        } finally {
          jest.useRealTimers();
        }

        expect(book.asks).toHaveLength(2);
        expect([...book.credited]).toEqual([[key, 250]]);
        expect(await h.storedConversion(hex(131))).toMatchObject({
          add_point: true,
          legacy_point_reconciliation_status: 'completed',
          legacy_point_completed_at: T1,
        });
      });

      it("runs the caller's inviter bonus after the completion, and records its answer on this store's row", async () => {
        await h.storeMembers([openMember(31)]);
        await h.storeConversions([purchaseRow(31)]);
        const book = ledger();
        const bonus = jest.fn(async () => ({ status: 'no_referrer' }));

        await answered(
          h.port().awardPurchasePoints(await scanned(31), {
            pointService: book.pointService as never,
            thbPerUsd: 35,
            referralBonus: bonus,
          }),
        );

        expect(bonus).toHaveBeenCalledTimes(1);
        expect(bonus.mock.calls[0]).toEqual([
          expect.objectContaining({
            refereeUserId: memberHex(31),
            sourceConversionId: 8031,
          }),
        ]);
        expect(await h.storedConversion(hex(131))).toMatchObject({
          add_point: true,
          referral_bonus_dispatch_status: 'settled',
          referral_bonus_dispatch_outcome: 'no_referrer',
        });
      });

      it("pins the caller's referral rate on the completed purchase, and pays the inviter that rate of the friend's cashback under the caller's offer caps", () =>
        withDefaultMaxCapDates(async () => {
          const INVITER = hex(702);
          // The store's own rate (15) and Max cap (500) are not the caller's.
          await h.storeFeeRates([
            { system: 30, max_cap: 500, referral_bonus_percent: 15 },
          ]);
          await h.storeMembers([
            { _id: INVITER, username: 'inviter' },
            openMember(31, {
              username: 'friend',
              referred_by: INVITER,
              referral_bonus_eligible: true,
            }),
          ]);
          // A raw payout of 200 is 140 after the 30% fee; the caller's offer
          // cap of 100 is what the friend receives. No offer is stored.
          await h.storeConversions([purchaseRow(31, { payout: 200 })]);
          const rate = jest.fn(async () => 12);
          const offerMaxCaps = new Map([
            [
              conversionOfferJoin({ source: 'involve', offer_id: 101 })!.key,
              { max_cap: 100 },
            ],
          ]);
          const book = ledger();

          const outcome = await answered(
            h.port().awardPurchasePoints(await scanned(31), {
              pointService: book.pointService as never,
              thbPerUsd: 35,
              referralBonus: h.port().referralBonusHook({
                rewardSettings: undefined,
                notify: undefined,
                onAttributed: undefined,
              }),
              referralBonusPercent: rate,
              offerMaxCaps,
            }),
          );

          const key = String(purchaseRow(31).legacy_point_payout_key);
          expect(outcome).toEqual({ payout_key: key, amount: 250 });
          expect([...book.credited]).toEqual([[key, 250]]);
          expect(await h.storedConversion(hex(131))).toMatchObject({
            add_point: true,
            legacy_point_reconciliation_status: 'completed',
            referral_bonus_dispatch_percent: 12,
            referral_bonus_dispatch_status: 'settled',
            referral_bonus_dispatch_outcome: 'paid',
          });
          const payouts = await h.storedReferralPayouts();
          expect(payouts).toHaveLength(1);
          expect(payouts[0]).toMatchObject({
            source_conversion_id: 8031,
            source_payout_key: key,
            source_amount: 200,
            source_net_cashback: 100,
            percent: 12,
            bonus_amount: 12,
          });
          expect(String(payouts[0].referrer_id)).toBe(INVITER);
          expect(String(payouts[0].referee_id)).toBe(memberHex(31));
          const credits = (await h.storedConversions()).filter(
            (row) => row.offer_name === REFERRAL_BONUS_OFFER_NAME,
          );
          expect(credits).toHaveLength(1);
          expect(String(credits[0].user_id)).toBe(INVITER);
          expect(credits[0].payout).toBe(12);
          // One rate per purchase, read before the completion.
          expect(rate).toHaveBeenCalledTimes(1);
        }));

      /*
       * #9116: after a failed offers read the caller hands over no offer
       * caps, and asking for a partner shop's cap then throws, to fail
       * closed. A purchase paid on its saved terms never needs that cap, so
       * its inviter is paid at once. One without saved terms needs it, so its
       * bonus waits for the sweep.
       */
      it('after a failed offers read, pays the inviter at once on a purchase with saved terms, and leaves one without for the sweep', () =>
        withDefaultMaxCapDates(async () => {
          const INVITER = hex(702);
          await h.storeFeeRates([
            { system: 30, max_cap: 500, referral_bonus_percent: 15 },
          ]);
          const friend = {
            username: 'friend',
            referred_by: INVITER,
            referral_bonus_eligible: true,
          };
          await h.storeMembers([
            { _id: INVITER, username: 'inviter' },
            openMember(31, friend),
            openMember(32, friend),
          ]);
          // Two partner purchases with a raw payout of 200. Purchase 31 saved
          // its terms, a 30% fee and a Max cap of 100, so it pays the friend
          // 100. Purchase 32 saved none, so it needs its shop's live cap.
          await h.storeConversions([
            purchaseRow(31, {
              payout: 200,
              terms_fee_percent: 30,
              terms_max_cap: 100,
            }),
            purchaseRow(32, { payout: 200 }),
          ]);
          const hook = h.port().referralBonusHook({
            rewardSettings: undefined,
            notify: undefined,
            onAttributed: undefined,
          });
          const book = ledger();

          for (const n of [31, 32]) {
            await answered(
              h.port().awardPurchasePoints(await scanned(n), {
                pointService: book.pointService as never,
                thbPerUsd: 35,
                referralBonus: hook,
                offerMaxCaps: undefined,
              }),
            );
          }

          expect(await h.storedConversion(hex(131))).toMatchObject({
            add_point: true,
            referral_bonus_dispatch_status: 'settled',
            referral_bonus_dispatch_outcome: 'paid',
          });
          const payouts = await h.storedReferralPayouts();
          expect(payouts).toHaveLength(1);
          expect(payouts[0]).toMatchObject({
            source_conversion_id: 8031,
            source_net_cashback: 100,
            percent: 15,
            bonus_amount: 15,
          });
          const waiting = await h.storedConversion(hex(132));
          expect(waiting).toMatchObject({
            add_point: true,
            referral_bonus_dispatch_status: 'failed',
            referral_bonus_dispatch_last_error: 'OfferMaxCapIndexMissingError',
            referral_bonus_dispatch_attempts: 1,
          });
          expect(
            waiting?.referral_bonus_dispatch_next_attempt_at,
          ).toBeInstanceOf(Date);
        }));

      it("skips a purchase the caller's ledger already credits under another key, and credits, completes and pays the inviter nothing", async () => {
        await h.storeMembers([openMember(31)]);
        await h.storeConversions([purchaseRow(31)]);
        const before = await h.storedConversion(hex(131));
        const book = ledger();
        // The caller's ledger holds a credit for this purchase from the
        // retired job, which paid it with no payout key (#3100).
        const otherCredit = jest.fn(async () => true);
        const bonus = jest.fn(async () => ({ status: 'no_referrer' }));

        const outcome = await answered(
          h.port().awardPurchasePoints(await scanned(31), {
            pointService: {
              ...book.pointService,
              hasOtherPurchaseCredit: otherCredit,
            } as never,
            thbPerUsd: 35,
            referralBonus: bonus,
          }),
        );

        const key = String(purchaseRow(31).legacy_point_payout_key);
        expect(outcome).toEqual({
          payout_key: key,
          amount: null,
          skipped: 'legacy_point_exists',
        });
        expect(otherCredit.mock.calls).toEqual([[memberHex(31), 8031, key]]);
        expect(book.asks).toEqual([]);
        expect(bonus).not.toHaveBeenCalled();
        expect(await h.storedConversion(hex(131))).toEqual(before);
      });

      it("rejects with the caller's ledger failure and leaves the purchase owed, then the next run pays it once", async () => {
        await h.storeMembers([openMember(31)]);
        await h.storeConversions([purchaseRow(31)]);
        const before = await h.storedConversion(hex(131));
        const failure = new Error('ledger unavailable');
        const bonus = jest.fn(async () => ({ status: 'no_referrer' }));

        await expect(
          h.port().awardPurchasePoints(await scanned(31), {
            pointService: {
              hasOtherPurchaseCredit: async () => false,
              addPointsToUser: async () => {
                throw failure;
              },
            } as never,
            thbPerUsd: 35,
            referralBonus: bonus,
          }),
        ).rejects.toBe(failure);

        expect(bonus).not.toHaveBeenCalled();
        // The amount frozen before the credit is the one field written, with
        // the row's update stamp where the store keeps one: the purchase is
        // still ready, not completed, and owes the inviter nothing yet.
        const unstamped = (row: Row | null): Row => {
          const copy = { ...(row ?? {}) };
          if (h.updateStampField) delete copy[h.updateStampField];
          return copy;
        };
        expect(unstamped(await h.storedConversion(hex(131)))).toEqual({
          ...unstamped(before),
          legacy_point_amount: 250,
        });

        const book = ledger();
        await answered(
          h.port().awardPurchasePoints(await scanned(31), {
            pointService: book.pointService as never,
            thbPerUsd: 35,
          }),
        );
        const key = String(purchaseRow(31).legacy_point_payout_key);
        expect([...book.credited]).toEqual([[key, 250]]);
        expect(await h.storedConversion(hex(131))).toMatchObject({
          add_point: true,
          legacy_point_reconciliation_status: 'completed',
        });
      });

      it('throws when the store fails', async () => {
        await h.storeMembers([openMember(31)]);
        await h.storeConversions([purchaseRow(31)]);
        const row = await scanned(31);
        await expect(
          h.port().awardPurchasePoints(row, {
            pointService: ledger().pointService as never,
            thbPerUsd: 35,
          }),
        ).resolves.toMatchObject({ amount: 250 });
        await expectStoreFailure(() =>
          h.brokenPort().awardPurchasePoints(row, {
            pointService: ledger().pointService as never,
            thbPerUsd: 35,
          }),
        );
      });
    });

    describe('offerMaxCaps', () => {
      const partner = (offerId: number): Row => ({
        source: 'involve',
        offer_id: offerId,
      });
      const manual: Row = { catalog_offer_source: 'manual', offer_id: 999 };
      const keyOf = (offerId: number): string =>
        conversionOfferJoin(partner(offerId))!.key;

      it('reads the cap fields of each partner offer the batch joins, keyed by its join key, and only those', async () => {
        await h.storeOffers([
          // Stored first: an offer only the manual row names.
          { offer_id: 999, source: 'involve', offer_name: 'Omega', max_cap: 5 },
          {
            offer_id: 101,
            source: 'involve',
            offer_name: 'Alpha',
            max_cap: 500,
            upsize_max_cap: 900,
          },
          {
            offer_id: 202,
            source: 'involve',
            offer_name: 'Beta',
            max_cap: 300,
          },
        ]);
        const warn = jest.fn();

        const index = await answered(
          h.port().offerMaxCaps([partner(101), partner(202), manual], warn),
        );

        expect(warn).not.toHaveBeenCalled();
        expect([...(index ?? new Map()).keys()].sort()).toEqual(
          [keyOf(101), keyOf(202)].sort(),
        );
        expect(index?.get(keyOf(101))).toEqual({
          max_cap: 500,
          upsize_max_cap: 900,
        });
        expect(index?.get(keyOf(202))).toEqual({ max_cap: 300 });
      });

      it('answers an empty index for a batch with no partner offer, reading nothing', async () => {
        const warn = jest.fn();

        const index = await answered(
          h.brokenPort().offerMaxCaps([manual], warn),
        );

        expect(index).toBeInstanceOf(Map);
        expect(index?.size).toBe(0);
        expect(warn).not.toHaveBeenCalled();
      });

      it('answers undefined, and warns nothing, over a store that keeps no offers', async () => {
        await h.storeOffers([
          {
            offer_id: 101,
            source: 'involve',
            offer_name: 'Alpha',
            max_cap: 500,
          },
        ]);
        const warn = jest.fn();

        const index = await answered(
          h.portWithoutOffers().offerMaxCaps([partner(101)], warn),
        );

        expect(index).toBeUndefined();
        expect(warn).not.toHaveBeenCalled();
      });

      it('never throws: when the store fails it warns once, naming the error class, and answers undefined', async () => {
        const healthyWarn = jest.fn();
        await expect(
          h.port().offerMaxCaps([partner(101)], healthyWarn),
        ).resolves.toBeInstanceOf(Map);
        expect(healthyWarn).not.toHaveBeenCalled();
        const warn = jest.fn();

        await expect(
          h.brokenPort().offerMaxCaps([partner(101)], warn),
        ).resolves.toBeUndefined();

        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toMatch(
          /^Offer Max cap lookup failed; partner referral bonuses wait for the sweep: [A-Za-z]+$/,
        );
        expect(warn.mock.calls[0][0]).not.toContain(UNBUILT_PORT_SENTINEL);
      });
    });

    describe('referralBonusPercent', () => {
      it("answers the settings reader's inviter percent when there is one, reading no store", async () => {
        const percent = h
          .brokenPort()
          .referralBonusPercent(async () => ({ inviter_reward_percent: 12 }));

        await expect(answered(percent())).resolves.toBe(12);
      });

      it("answers the stored fee rate's referral percent with no settings reader, read each time", async () => {
        const percent = h.port().referralBonusPercent(undefined);
        await h.storeFeeRates([
          { system: 30, max_cap: 500, referral_bonus_percent: 17 },
        ]);
        await expect(answered(percent())).resolves.toBe(17);

        await h.reset();
        await h.storeFeeRates([
          { system: 30, max_cap: 500, referral_bonus_percent: 19 },
        ]);
        await expect(answered(percent())).resolves.toBe(19);
      });

      it('throws when the store fails', async () => {
        await expect(
          answered(h.port().referralBonusPercent(undefined)()),
        ).resolves.toBe(REFERRAL_BONUS_DEFAULT_PERCENT);
        await expectStoreFailure(() =>
          h.brokenPort().referralBonusPercent(undefined)(),
        );
      });
    });

    describe('referralBonusHook', () => {
      const FRIEND = hex(701);
      const INVITER = hex(702);
      const KEY = 'legacy:purchase:conversion:involve:th:p-8131';
      const input = () =>
        ({
          refereeUserId: FRIEND,
          refereeSameAs: [FRIEND],
          sourceRawPayout: 20,
          sourceMaxCap: () => 500,
          sourceDatetimeConversion: IN_WINDOW,
          sourceFirstStoredAt: IN_WINDOW,
          sourcePurchaseTerms: null,
          sourceCurrency: 'THB',
          sourceConversionId: 8131,
          sourcePayoutKey: KEY,
          sourceApprovedAt: IN_WINDOW,
        }) as never;
      const noCallbacks = {
        rewardSettings: undefined,
        notify: undefined,
        onAttributed: undefined,
      };

      /**
       * The inviter and a referred friend, eligible at sign-up, with `friend`
       * on the friend's row. With no settings, the store's own rate (15)
       * pays the inviter 2.1 of the friend's 14 (a payout of 20 after the 30%
       * fee), with no ceiling.
       */
      async function storeInvitedFriend(friend: Row = {}): Promise<void> {
        await h.storeFeeRates([
          { system: 30, max_cap: 500, referral_bonus_percent: 15 },
        ]);
        await h.storeMembers([
          { _id: INVITER, username: 'inviter' },
          {
            _id: FRIEND,
            username: 'friend',
            referred_by: INVITER,
            referral_bonus_eligible: true,
            ...friend,
          },
        ]);
      }

      /** The same friend's next purchase, with its own id and payout key. */
      const nextPurchase = () =>
        ({
          ...(input() as Row),
          sourceConversionId: 8132,
          sourcePayoutKey: 'legacy:purchase:conversion:involve:th:p-8132',
        }) as never;

      /** The inviter's cash credits in this store. */
      const inviterCredits = async (): Promise<Row[]> =>
        (await h.storedConversions()).filter(
          (row) => row.offer_name === REFERRAL_BONUS_OFFER_NAME,
        );

      it("pays the inviter of a referred, eligible friend over this store's members, fee rates, payouts and conversions", async () => {
        await h.storeFeeRates([
          { system: 30, max_cap: 500, referral_bonus_percent: 15 },
        ]);
        await h.storeMembers([
          { _id: INVITER, username: 'inviter' },
          {
            _id: FRIEND,
            username: 'friend',
            referred_by: INVITER,
            referral_bonus_eligible: true,
          },
        ]);

        const result = (await answered(
          h.port().referralBonusHook(noCallbacks)(input()),
        )) as Row;

        expect(result).toMatchObject({ status: 'paid' });
        const payouts = await h.storedReferralPayouts();
        expect(payouts).toHaveLength(1);
        expect(payouts[0]).toMatchObject({
          source_conversion_id: 8131,
          source_payout_key: KEY,
          idempotency_key: result.idempotency_key,
        });
        expect(String(payouts[0].referrer_id)).toBe(INVITER);
        expect(String(payouts[0].referee_id)).toBe(FRIEND);
        const credits = (await h.storedConversions()).filter(
          (row) => row.offer_name === REFERRAL_BONUS_OFFER_NAME,
        );
        expect(credits).toHaveLength(1);
        expect(String(credits[0].user_id)).toBe(INVITER);
        expect(credits[0].referral_bonus_payout_key).toBe(
          result.idempotency_key,
        );
      });

      it.each([
        ['no_referrer', 'a friend nobody invited', {}],
        [
          'ineligible',
          'a friend stamped not eligible',
          { referred_by: INVITER, referral_bonus_eligible: false },
        ],
      ])(
        'answers %s for %s in this store, and writes nothing',
        async (status, _label, friend) => {
          await h.storeFeeRates([
            { system: 30, max_cap: 500, referral_bonus_percent: 15 },
          ]);
          await h.storeMembers([
            { _id: INVITER, username: 'inviter' },
            { _id: FRIEND, username: 'friend', ...friend },
          ]);

          await expect(
            answered(h.port().referralBonusHook(noCallbacks)(input())),
          ).resolves.toEqual({ status });
          expect(await h.storedReferralPayouts()).toEqual([]);
          expect(await h.storedConversions()).toEqual([]);
        },
      );

      it("holds the inviter's bonus while the caller's settings pause the programme, writing nothing, and pays it once they release the hold", async () => {
        await storeInvitedFriend();
        let paused = true;
        const hook = h.port().referralBonusHook({
          rewardSettings: async () => ({
            ...REFERRAL_REWARD_DEFAULTS,
            referral_bonus_paused: paused,
          }),
          notify: undefined,
          onAttributed: undefined,
        });

        expect(await answered(hook(input()))).toEqual({ status: 'disabled' });
        expect(await h.storedReferralPayouts()).toEqual([]);
        expect(await h.storedConversions()).toEqual([]);

        // The hold settles nothing: the same purchase pays once it is lifted.
        paused = false;
        expect(await answered(hook(input()))).toMatchObject({
          status: 'paid',
          bonus: 2.1,
        });
        expect(await h.storedReferralPayouts()).toHaveLength(1);
        expect(await inviterCredits()).toHaveLength(1);
      });

      it("pays the inviter the caller's rate of the friend's cashback, cut to the caller's ceiling on one payout", async () => {
        await storeInvitedFriend();

        // 20% of the friend's 14 is 2.8, and the ceiling of 1 cuts it.
        const result = (await answered(
          h.port().referralBonusHook({
            rewardSettings: async () => ({
              ...REFERRAL_REWARD_DEFAULTS,
              inviter_reward_percent: 20,
              inviter_max_cap: 1,
            }),
            notify: undefined,
            onAttributed: undefined,
          })(input()),
        )) as Row;

        expect(result).toMatchObject({ status: 'paid', bonus: 1, percent: 20 });
        const payouts = await h.storedReferralPayouts();
        expect(payouts).toHaveLength(1);
        expect(payouts[0]).toMatchObject({
          source_amount: 20,
          source_net_cashback: 14,
          percent: 20,
          bonus_amount: 1,
          idempotency_key: result.idempotency_key,
        });
        const credits = await inviterCredits();
        expect(credits).toHaveLength(1);
        expect(String(credits[0].user_id)).toBe(INVITER);
        expect(credits[0].payout).toBe(1);
      });

      it("answers friend_limit_reached once the friend's purchases have used the caller's limit, writing nothing more", async () => {
        await storeInvitedFriend();
        const hook = h.port().referralBonusHook({
          rewardSettings: async () => ({
            ...REFERRAL_REWARD_DEFAULTS,
            inviter_max_conversions: 1,
          }),
          notify: undefined,
          onAttributed: undefined,
        });

        expect(await answered(hook(input()))).toMatchObject({
          status: 'paid',
          bonus: 2.1,
        });
        // The friend's next purchase finds the limit of one used.
        expect(await answered(hook(nextPurchase()))).toEqual({
          status: 'friend_limit_reached',
        });
        expect(await h.storedReferralPayouts()).toHaveLength(1);
        expect(await inviterCredits()).toHaveLength(1);
      });

      it("answers before_launch for a purchase approved before the caller's programme started, writing nothing", async () => {
        await storeInvitedFriend();

        // The purchase was approved one day before the programme started.
        const result = await answered(
          h.port().referralBonusHook({
            rewardSettings: async () => ({
              ...REFERRAL_REWARD_DEFAULTS,
              inviter_bonus_started_at: new Date(IN_WINDOW.getTime() + DAY),
            }),
            notify: undefined,
            onAttributed: undefined,
          })(input()),
        );

        expect(result).toEqual({ status: 'before_launch' });
        expect(await h.storedReferralPayouts()).toEqual([]);
        expect(await h.storedConversions()).toEqual([]);
      });

      it("pays a friend who joined inside the caller's bonus period under the period's own ceiling", async () => {
        // The friend joined, and the purchase was approved, inside the period.
        await storeInvitedFriend({
          createdAt: new Date(IN_WINDOW.getTime() - 10 * DAY),
        });

        const result = (await answered(
          h.port().referralBonusHook({
            rewardSettings: async () => ({
              ...REFERRAL_REWARD_DEFAULTS,
              bonus_period_starts_at: new Date(IN_WINDOW.getTime() - 30 * DAY),
              bonus_period_ends_at: new Date(IN_WINDOW.getTime() + DAY),
              bonus_period_max_cap: 0.5,
            }),
            notify: undefined,
            onAttributed: undefined,
          })(input()),
        )) as Row;

        expect(result).toMatchObject({
          status: 'paid',
          bonus: 0.5,
          percent: 15,
        });
        const payouts = await h.storedReferralPayouts();
        expect(payouts).toHaveLength(1);
        expect(payouts[0]).toMatchObject({
          source_net_cashback: 14,
          percent: 15,
          bonus_amount: 0.5,
        });
        const credits = await inviterCredits();
        expect(credits).toHaveLength(1);
        expect(credits[0].payout).toBe(0.5);
      });

      it("answers friend_limit_reached once the friend's purchases have used the caller's bonus period's own limit", async () => {
        // The friend joined, and both purchases were approved, inside the period.
        await storeInvitedFriend({
          createdAt: new Date(IN_WINDOW.getTime() - 10 * DAY),
        });
        const hook = h.port().referralBonusHook({
          rewardSettings: async () => ({
            ...REFERRAL_REWARD_DEFAULTS,
            bonus_period_starts_at: new Date(IN_WINDOW.getTime() - 30 * DAY),
            bonus_period_ends_at: new Date(IN_WINDOW.getTime() + DAY),
            bonus_period_max_conversions: 1,
          }),
          notify: undefined,
          onAttributed: undefined,
        });

        expect(await answered(hook(input()))).toMatchObject({
          status: 'paid',
          bonus: 2.1,
        });
        // The period's limit of one is used; the everyday limit of ten is not.
        expect(await answered(hook(nextPurchase()))).toEqual({
          status: 'friend_limit_reached',
        });
        expect(await h.storedReferralPayouts()).toHaveLength(1);
        expect(await inviterCredits()).toHaveLength(1);
      });

      it("tells the inviter, and the caller's analytics, once each of a bonus minted approved", async () => {
        await storeInvitedFriend();
        const notify = jest.fn(async () => undefined);
        const onAttributed = jest.fn(async () => undefined);
        const hook = h.port().referralBonusHook({
          rewardSettings: undefined,
          notify,
          onAttributed,
        });

        // A bonus minted before the partner-paid cut-over is approved at once,
        // and only such a bonus is announced when it is minted.
        const result = (await atDate(
          new Date(REFERRAL_BONUS_PARTNER_PAID_FROM.getTime() - DAY),
          () => answered(hook(input())),
        )) as Row;

        expect(result).toMatchObject({
          status: 'paid',
          bonus: 2.1,
          fresh: true,
        });
        const credits = await inviterCredits();
        expect(credits).toHaveLength(1);
        expect(credits[0].conversion_status).toBe('approved');
        expect(notify.mock.calls).toEqual([
          [
            {
              userId: INVITER,
              amount: 2.1,
              currency: 'THB',
              idempotencyKey: result.idempotency_key,
            },
          ],
        ]);
        expect(onAttributed.mock.calls).toEqual([
          [
            {
              referrerId: INVITER,
              bonus: 2.1,
              currency: 'THB',
              idempotencyKey: result.idempotency_key,
            },
          ],
        ]);
      });

      it("calls neither the caller's notice nor its analytics for a bonus minted pending", async () => {
        await storeInvitedFriend();
        const notify = jest.fn(async () => undefined);
        const onAttributed = jest.fn(async () => undefined);
        const hook = h.port().referralBonusHook({
          rewardSettings: undefined,
          notify,
          onAttributed,
        });

        // On or after the partner-paid cut-over, a bonus is minted pending.
        const result = (await atDate(
          new Date(REFERRAL_BONUS_PARTNER_PAID_FROM.getTime() + DAY),
          () => answered(hook(input())),
        )) as Row;

        expect(result).toMatchObject({
          status: 'paid',
          bonus: 2.1,
          fresh: true,
        });
        const credits = await inviterCredits();
        expect(credits).toHaveLength(1);
        expect(credits[0].conversion_status).toBe('pending');
        expect(notify).not.toHaveBeenCalled();
        expect(onAttributed).not.toHaveBeenCalled();
      });

      /*
       * #9115: the friend's cashback comes from the fee row as this store
       * keeps it, read field by field as MongoDB's lean read hands it to the
       * shared formula. A Max cap the row never stored is no cap, a stored
       * null Max cap is a cap of 0, and a fee share stored as text is its
       * number. The purchase is after the cap cutoff, at a shop with no cap
       * of its own, so the fee row's cap is the one that applies.
       */
      describe("the friend's cashback, from the fee row as this store keeps it", () => {
        const atUncappedShop = () =>
          ({ ...(input() as Row), sourceMaxCap: () => null }) as never;

        async function storeFriendUnder(feeRate: Row): Promise<void> {
          await h.storeFeeRates([feeRate]);
          await h.storeMembers([
            { _id: INVITER, username: 'inviter' },
            {
              _id: FRIEND,
              username: 'friend',
              referred_by: INVITER,
              referral_bonus_eligible: true,
            },
          ]);
        }

        it('reads a Max cap the row never stored as no cap: the inviter gets 15% of the whole 14', () =>
          withDefaultMaxCapDates(async () => {
            await storeFriendUnder({ system: 30, referral_bonus_percent: 15 });

            await expect(
              answered(
                h.port().referralBonusHook(noCallbacks)(atUncappedShop()),
              ),
            ).resolves.toMatchObject({ status: 'paid' });
            const payouts = await h.storedReferralPayouts();
            expect(payouts).toHaveLength(1);
            expect(payouts[0]).toMatchObject({
              source_net_cashback: 14,
              percent: 15,
              bonus_amount: 2.1,
            });
          }));

        it('reads a stored null Max cap as a cap of 0: the friend keeps nothing, so the inviter is owed nothing', () =>
          withDefaultMaxCapDates(async () => {
            await storeFriendUnder({
              system: 30,
              max_cap: null,
              referral_bonus_percent: 15,
            });

            await expect(
              answered(
                h.port().referralBonusHook(noCallbacks)(atUncappedShop()),
              ),
            ).resolves.toEqual({ status: 'zero_bonus' });
            expect(await h.storedReferralPayouts()).toEqual([]);
          }));

        it('reads a fee share stored as text as its number: 30% off a payout of 20 leaves the friend 14', () =>
          withDefaultMaxCapDates(async () => {
            await storeFriendUnder({
              system: '30',
              max_cap: 500,
              referral_bonus_percent: 15,
            });

            await expect(
              answered(
                h.port().referralBonusHook(noCallbacks)(atUncappedShop()),
              ),
            ).resolves.toMatchObject({ status: 'paid' });
            const payouts = await h.storedReferralPayouts();
            expect(payouts).toHaveLength(1);
            expect(payouts[0]).toMatchObject({
              source_net_cashback: 14,
              percent: 15,
              bonus_amount: 2.1,
            });
          }));
      });

      it('throws when the store fails', async () => {
        await expect(
          answered(h.port().referralBonusHook(noCallbacks)(input())),
        ).resolves.toEqual({ status: 'no_referrer' });
        await expectStoreFailure(() =>
          h.brokenPort().referralBonusHook(noCallbacks)(input()),
        );
      });
    });

    describe('awardPurchasePoints: the ledger check, the payout record and a second holder', () => {
      const INVITER = hex(702);
      const T1 = new Date('2026-12-15T05:00:00.000Z');
      const T2 = new Date('2026-12-15T06:00:00.000Z');
      const noCallbacks = {
        rewardSettings: undefined,
        notify: undefined,
        onAttributed: undefined,
      };
      /** The batch's caps: the shop's live Max cap of 500. */
      const offerMaxCaps = () =>
        new Map([
          [
            conversionOfferJoin({ source: 'involve', offer_id: 101 })!.key,
            { max_cap: 500 },
          ],
        ]);

      /** The purchase with this row number, as the scan hands it over. */
      async function scanned(n: number): Promise<Row & { _id: unknown }> {
        const rows = await answered(
          h.port().purchasesDueForPoints(PURCHASE_DATE_SCAN),
        );
        const row = rows.find((each) => idOfRow(each) === hex(100 + n));
        expect(row).toBeDefined();
        return row!;
      }

      /**
       * The inviter and a referred friend (member 31), eligible at sign-up,
       * and the store's own rate (15): the friend's 14 after the 30% fee pays
       * the inviter 2.1.
       */
      async function storeInvitedFriend(): Promise<void> {
        await h.storeFeeRates([
          { system: 30, max_cap: 500, referral_bonus_percent: 15 },
        ]);
        await h.storeMembers([
          { _id: INVITER, username: 'inviter' },
          {
            _id: memberHex(31),
            username: 'friend',
            wallet_frozen: false,
            disabled: false,
            referred_by: INVITER,
            referral_bonus_eligible: true,
          },
        ]);
      }

      /** The inviter's cash credits in this store. */
      const inviterCredits = async (): Promise<Row[]> =>
        (await h.storedConversions()).filter(
          (row) => row.offer_name === REFERRAL_BONUS_OFFER_NAME,
        );

      it("rejects with the caller's ledger failure when its credit check throws, asks for no credit, and leaves the purchase ready", async () => {
        await storeInvitedFriend();
        await h.storeConversions([purchaseRow(31)]);
        const before = await h.storedConversion(hex(131));
        const failure = new Error('the credit check is unavailable');
        const credit = jest.fn(async () => ({}));
        const bonus = jest.fn(async () => ({ status: 'no_referrer' }));

        await expect(
          h.port().awardPurchasePoints(await scanned(31), {
            pointService: {
              hasOtherPurchaseCredit: async () => {
                throw failure;
              },
              addPointsToUser: credit,
            } as never,
            thbPerUsd: 35,
            referralBonus: bonus,
          }),
        ).rejects.toBe(failure);

        expect(credit).not.toHaveBeenCalled();
        expect(bonus).not.toHaveBeenCalled();
        expect(await h.storedConversion(hex(131))).toEqual(before);
      });

      it("records the inviter's bonus as a payout record over this store's conversions, with the dual write on and its index built", () =>
        withDefaultMaxCapDates(() =>
          withEnv({ PAYOUT_RECORD_DUAL_WRITE_ENABLED: '1' }, async () => {
            await h.buildPayoutRecordIndex();
            await storeInvitedFriend();
            await h.storeConversions([purchaseRow(31)]);
            const book = ledger();

            await atDate(T1, async () =>
              answered(
                h.port().awardPurchasePoints(await scanned(31), {
                  pointService: book.pointService as never,
                  thbPerUsd: 35,
                  referralBonus: h.port().referralBonusHook(noCallbacks),
                  offerMaxCaps: offerMaxCaps(),
                }),
              ),
            );

            const credits = await inviterCredits();
            expect(credits).toHaveLength(1);
            const records = await h.storedPayoutRecords();
            expect(records).toHaveLength(1);
            expect(records[0]).toMatchObject({
              origin_collection: 'conversions',
              record_type: 'referral_bonus',
              kind: 'referral_bonus',
              status: 'pending',
              currency: 'THB',
              source_conversion_id: 8031,
              origin_key: credits[0].referral_bonus_payout_key,
            });
            expect(String(records[0].origin_id)).toBe(String(credits[0]._id));
            expect(String(records[0].user_id)).toBe(INVITER);
            expect(String(records[0].amount)).toBe('2.1');
          }),
        ));

      it('writes no payout record while the dual write is off, though the index is built', () =>
        withDefaultMaxCapDates(() =>
          withEnv({ PAYOUT_RECORD_DUAL_WRITE_ENABLED: undefined }, async () => {
            await h.buildPayoutRecordIndex();
            await storeInvitedFriend();
            await h.storeConversions([purchaseRow(31)]);

            await answered(
              h.port().awardPurchasePoints(await scanned(31), {
                pointService: ledger().pointService as never,
                thbPerUsd: 35,
                referralBonus: h.port().referralBonusHook(noCallbacks),
                offerMaxCaps: offerMaxCaps(),
              }),
            );

            expect(await inviterCredits()).toHaveLength(1);
            expect(await h.storedPayoutRecords()).toEqual([]);
          }),
        ));

      it("pays the member and keeps the inviter's bonus owed while the caller's settings pause the programme", () =>
        withDefaultMaxCapDates(() =>
          withEnv({ PAYOUT_RECORD_DUAL_WRITE_ENABLED: '1' }, async () => {
            await h.buildPayoutRecordIndex();
            await storeInvitedFriend();
            await h.storeConversions([purchaseRow(31)]);
            const book = ledger();

            const outcome = await answered(
              h.port().awardPurchasePoints(await scanned(31), {
                pointService: book.pointService as never,
                thbPerUsd: 35,
                referralBonus: h.port().referralBonusHook({
                  rewardSettings: async () => ({
                    ...REFERRAL_REWARD_DEFAULTS,
                    referral_bonus_paused: true,
                  }),
                  notify: undefined,
                  onAttributed: undefined,
                }),
                offerMaxCaps: offerMaxCaps(),
              }),
            );

            const key = String(purchaseRow(31).legacy_point_payout_key);
            expect(outcome).toEqual({ payout_key: key, amount: 250 });
            expect([...book.credited]).toEqual([[key, 250]]);
            const row = await h.storedConversion(hex(131));
            expect(row).toMatchObject({
              add_point: true,
              legacy_point_reconciliation_status: 'completed',
              referral_bonus_dispatch_status: 'pending',
              referral_bonus_dispatch_attempts: 0,
            });
            expect(row?.referral_bonus_dispatch_outcome).toBeUndefined();
            expect(await inviterCredits()).toEqual([]);
            expect(await h.storedReferralPayouts()).toEqual([]);
            expect(await h.storedPayoutRecords()).toEqual([]);
          }),
        ));

      it('pays once when a second holder awards a purchase it read before the first completed: one credit, one bonus row, one payout and one payout record, and the first completion kept', () =>
        withDefaultMaxCapDates(() =>
          withEnv({ PAYOUT_RECORD_DUAL_WRITE_ENABLED: '1' }, async () => {
            await h.buildPayoutRecordIndex();
            await storeInvitedFriend();
            // Frozen already, so the second holder meets the completion
            // fence, not the freeze: a holder that reads the purchase before
            // its amount is frozen, and freezes after the first completed it,
            // is refused there instead.
            await h.storeConversions([
              purchaseRow(31, { legacy_point_amount: 250 }),
            ]);
            // Both holders read the purchase before either awards it.
            const firstRead = await scanned(31);
            const secondRead = await scanned(31);
            const book = ledger();
            const key = String(purchaseRow(31).legacy_point_payout_key);
            const collaborators = () => ({
              pointService: book.pointService as never,
              thbPerUsd: 35,
              referralBonus: h.port().referralBonusHook(noCallbacks),
              offerMaxCaps: offerMaxCaps(),
            });

            fakeDateAt(T1);
            try {
              await expect(
                h.port().awardPurchasePoints(firstRead, collaborators()),
              ).resolves.toEqual({ payout_key: key, amount: 250 });
              jest.setSystemTime(T2);
              await expect(
                h.port().awardPurchasePoints(secondRead, collaborators()),
              ).resolves.toEqual({ payout_key: key, amount: 250 });
            } finally {
              jest.useRealTimers();
            }

            // Both asked the ledger, which credited the key once.
            expect(book.asks).toHaveLength(2);
            expect([...book.credited]).toEqual([[key, 250]]);
            expect(await h.storedConversion(hex(131))).toMatchObject({
              add_point: true,
              legacy_point_reconciliation_status: 'completed',
              legacy_point_completed_at: T1,
            });
            expect(await inviterCredits()).toHaveLength(1);
            expect(await h.storedReferralPayouts()).toHaveLength(1);
            expect(await h.storedPayoutRecords()).toHaveLength(1);
          }),
        ));
    });

    // #6403 Part 2b-2: the cash half of the run.

    /** Owed purchase n: paid and completed, its inviter bonus pending and due. */
    const owedRow = (n: number, over: Row = {}, omit: string[] = []): Row => {
      const merged: Row = {
        ...purchaseRow(n),
        add_point: true,
        legacy_point_reconciliation_status: 'completed',
        legacy_point_amount: 250,
        legacy_point_completed_at: ms(NOW, -DAY),
        referral_bonus_dispatch_status: 'pending',
        referral_bonus_dispatch_attempts: 0,
        ...over,
      };
      for (const key of omit) delete merged[key];
      return merged;
    };

    describe('owedReferralBonuses', () => {
      const NOTHING_TRIED: ReadonlySet<string> = new Set();
      /** Each row differs from a due, owed purchase in one condition alone. */
      const decoys: Array<[string, Row]> = [
        ['a pending status', owedRow(1, { conversion_status: 'pending' })],
        [
          'a capitalised Approved',
          owedRow(2, { conversion_status: 'Approved' }),
        ],
        ['a padded paid', owedRow(3, { conversion_status: ' paid' })],
        ['points not added', owedRow(4, { add_point: false })],
        ['no points flag', owedRow(5, {}, ['add_point'])],
        ['a points flag stored as text', owedRow(6, { add_point: 'true' })],
        [
          'a reconciliation still ready',
          owedRow(7, { legacy_point_reconciliation_status: 'ready' }),
        ],
        [
          'a quarantined reconciliation',
          owedRow(8, { legacy_point_reconciliation_status: 'quarantined' }),
        ],
        [
          'a padded completed',
          owedRow(9, { legacy_point_reconciliation_status: 'completed ' }),
        ],
        [
          'a settled bonus',
          owedRow(10, { referral_bonus_dispatch_status: 'settled' }),
        ],
        [
          'an exhausted bonus',
          owedRow(11, { referral_bonus_dispatch_status: 'exhausted' }),
        ],
        [
          'no dispatch status',
          owedRow(12, {}, ['referral_bonus_dispatch_status']),
        ],
        [
          'eight attempts spent',
          owedRow(13, { referral_bonus_dispatch_attempts: 8 }),
        ],
        [
          'an attempt count stored as text',
          owedRow(14, { referral_bonus_dispatch_attempts: '3' }),
        ],
        [
          'a null attempt count',
          owedRow(15, { referral_bonus_dispatch_attempts: null }),
        ],
        [
          'a next attempt a millisecond after now',
          owedRow(16, { referral_bonus_dispatch_next_attempt_at: ms(NOW, 1) }),
        ],
        [
          'a null next attempt',
          owedRow(17, { referral_bonus_dispatch_next_attempt_at: null }),
        ],
      ];
      /**
       * Each due row. Each branch of the two disjunctions has a row that only
       * it matches: fewer than eight attempts (31, 34) or no count (35); a
       * next attempt at or before now (33, 34) or none (31, 32, 35); and each
       * status spelling and dispatch state.
       */
      const due: Array<[string, Row]> = [
        ['pending, with no attempt spent and no next attempt', owedRow(31)],
        ['a paid status', owedRow(32, { conversion_status: 'paid' })],
        [
          'a failed attempt, due at now itself',
          owedRow(33, {
            referral_bonus_dispatch_status: 'failed',
            referral_bonus_dispatch_attempts: 2,
            referral_bonus_dispatch_next_attempt_at: NOW,
          }),
        ],
        [
          'seven attempts spent, due a millisecond before now',
          owedRow(34, {
            referral_bonus_dispatch_attempts: 7,
            referral_bonus_dispatch_next_attempt_at: ms(NOW, -1),
          }),
        ],
        [
          'no attempt count at all',
          owedRow(35, {}, ['referral_bonus_dispatch_attempts']),
        ],
      ];

      it('lists every owed purchase that is due, and only those', async () => {
        await h.storeConversions([
          ...decoys.map(([, row]) => row),
          ...due.map(([, row]) => row),
        ]);

        const rows = await answered(
          h.port().owedReferralBonuses(NOW, NOTHING_TRIED),
        );

        expect(rows.map(idOfRow).sort()).toEqual(
          due.map(([, row]) => String(row._id)).sort(),
        );
      });

      it.each(decoys)('leaves out %s, stored alone', async (_label, row) => {
        await h.storeConversions([row]);

        await expect(
          h.port().owedReferralBonuses(NOW, NOTHING_TRIED),
        ).resolves.toEqual([]);
      });

      it.each(due)('finds %s, stored alone', async (_label, row) => {
        await h.storeConversions([row]);

        const rows = await answered(
          h.port().owedReferralBonuses(NOW, NOTHING_TRIED),
        );

        expect(rows.map(idOfRow)).toEqual([String(row._id)]);
      });

      it('leaves out the purchases tried in this pass, named by their ids as text, and only those', async () => {
        await h.storeConversions([owedRow(31), owedRow(32), owedRow(33)]);

        const rows = await answered(
          h.port().owedReferralBonuses(NOW, new Set([hex(131), hex(199)])),
        );

        expect(rows.map(idOfRow).sort()).toEqual([hex(132), hex(133)]);
      });

      it('reads the moment it is given: a next attempt after it waits, and one at it is due', async () => {
        await h.storeConversions([
          owedRow(33, { referral_bonus_dispatch_next_attempt_at: NOW }),
        ]);

        await expect(
          h.port().owedReferralBonuses(ms(NOW, -1), NOTHING_TRIED),
        ).resolves.toEqual([]);
        const rows = await answered(
          h.port().owedReferralBonuses(NOW, NOTHING_TRIED),
        );
        expect(rows.map(idOfRow)).toEqual([hex(133)]);
      });

      it('reads at most 200, however many are owed', async () => {
        await h.storeConversions(
          Array.from({ length: 201 }, (_, i) => owedRow(1000 + i)),
        );

        const rows = await answered(
          h.port().owedReferralBonuses(NOW, NOTHING_TRIED),
        );

        expect(rows).toHaveLength(200);
        expect(new Set(rows.map(idOfRow)).size).toBe(200);
      });

      it('returns each owed purchase as stored: every field and value, and no field it lacks', async () => {
        await h.storeConversions([
          owedRow(1, { conversion_status: 'pending' }),
          owedRow(
            31,
            {
              provider_payload: { order: 'A-1', lines: [1, 2] },
              referral_bonus_dispatch_percent: 20,
            },
            ['legacy_point_completed_at'],
          ),
        ]);

        const rows = await answered(
          h.port().owedReferralBonuses(NOW, NOTHING_TRIED),
        );

        expect(rows).toHaveLength(1);
        expectPlainRow(rows[0]);
        expect(rows[0]).toEqual(await h.storedConversion(hex(131)));
        expect(rows[0]._id).toEqual(h.idOf(hex(131)));
        expect('legacy_point_completed_at' in rows[0]).toBe(false);
        expect('referral_bonus_dispatch_next_attempt_at' in rows[0]).toBe(
          false,
        );
        expect(String(rows[0].user_id)).toBe(memberHex(31));
      });

      it('throws when the store fails', async () => {
        await expect(
          h.port().owedReferralBonuses(NOW, NOTHING_TRIED),
        ).resolves.toEqual([]);
        await expectStoreFailure(() =>
          h.brokenPort().owedReferralBonuses(NOW, NOTHING_TRIED),
        );
      });
    });

    describe('recordReferralBonusAttempt', () => {
      /** A stored row without its update stamp, where the store keeps one. */
      const unstamped = (row: Row | null): Row => {
        const copy = { ...(row ?? {}) };
        if (h.updateStampField) delete copy[h.updateStampField];
        return copy;
      };
      // The sweep's own plans: an attempt that settled, and one that failed.
      const settled = planReferralBonusSweep({
        outcome: 'paid',
        attempts: 0,
        now: NOW,
      });
      const failure = planReferralBonusSweep({
        failed: true,
        errorKind: 'MongoServerError',
        attempts: 2,
        now: NOW,
      });

      it('writes an outcome onto the row with this id, its fields only, and leaves every other row', async () => {
        // The other row first, so a write that lost its id would reach it.
        await h.storeConversions([owedRow(32), owedRow(31)]);
        const other = await h.storedConversion(hex(132));
        const before = await h.storedConversion(hex(131));

        await answered(
          h.port().recordReferralBonusAttempt(h.idOf(hex(131)), settled),
        );

        expect(unstamped(await h.storedConversion(hex(131)))).toEqual({
          ...before,
          ...settled.$set,
        });
        expect(await h.storedConversion(hex(132))).toEqual(other);
      });

      it('raises the attempt count by the failure plan, from 0 where the row has none', async () => {
        await h.storeConversions([
          owedRow(31, { referral_bonus_dispatch_attempts: 2 }),
          owedRow(32, {}, ['referral_bonus_dispatch_attempts']),
        ]);

        await answered(
          h.port().recordReferralBonusAttempt(h.idOf(hex(131)), failure),
        );
        await answered(
          h.port().recordReferralBonusAttempt(h.idOf(hex(132)), failure),
        );

        expect(await h.storedConversion(hex(131))).toMatchObject({
          ...failure.$set,
          referral_bonus_dispatch_attempts: 3,
        });
        expect(await h.storedConversion(hex(132))).toMatchObject({
          ...failure.$set,
          referral_bonus_dispatch_attempts: 1,
        });
      });

      it('writes onto the row whatever its state: no condition rides in the write', async () => {
        await h.storeConversions([
          owedRow(31, {
            conversion_status: 'rejected',
            referral_bonus_dispatch_status: 'settled',
          }),
        ]);
        const waiting = {
          $set: {
            referral_bonus_dispatch_status: 'pending',
            referral_bonus_dispatch_next_attempt_at: ms(NOW, 3_600_000),
          },
        };

        await answered(
          h.port().recordReferralBonusAttempt(h.idOf(hex(131)), waiting),
        );

        expect(await h.storedConversion(hex(131))).toMatchObject(waiting.$set);
      });

      it('creates no row for an id no row has', async () => {
        await h.storeConversions([owedRow(32)]);
        const before = await h.storedConversions();

        await answered(
          h.port().recordReferralBonusAttempt(h.idOf(hex(131)), settled),
        );

        expect(await h.storedConversions()).toEqual(before);
      });

      it('throws when the store fails', async () => {
        await h.storeConversions([owedRow(31)]);
        await expect(
          h.port().recordReferralBonusAttempt(h.idOf(hex(131)), settled),
        ).resolves.toBeUndefined();
        await expectStoreFailure(() =>
          h.brokenPort().recordReferralBonusAttempt(h.idOf(hex(131)), settled),
        );
      });
    });

    /** The inviter and the friend of the settle step and the clawback. */
    const INVITER = hex(801);
    const FRIEND = hex(802);
    /** The friend's order n, which bonus n names: approved, not paid yet. */
    const friendOrderRow = (n: number, over: Row = {}): Row => {
      const base: Row = {
        _id: hex(300 + n),
        conversion_id: 9000 + n,
        source: 'involve',
        provider_account: 'th',
        provider_conversion_id: `f-${9000 + n}`,
        offer_id: 101,
        offer_name: 'Shop Alpha',
        user_id: FRIEND,
        aff_sub1: `user_id:${FRIEND}`,
        conversion_status: 'approved',
        partner_status: 'approved',
        currency: 'THB',
        sale_amount: 700,
        payout: 100,
        datetime_conversion: LONG_AGO,
      };
      return {
        ...base,
        legacy_point_payout_key: legacyPurchasePointKey(base),
        ...over,
      };
    };
    const PARTNER_PAID: Row = {
      partner_status: 'paid',
      partner_paid_at: ms(LONG_AGO, DAY),
    };
    const REJECTED: Row = {
      conversion_status: 'rejected',
      partner_status: 'rejected',
    };
    const bonusKeyOf = (n: number): string =>
      `referral:bonus:v1:source:${String(friendOrderRow(n).legacy_point_payout_key)}`;
    /** The inviter's bonus n, minted pending for order n; older for a lower n. */
    const bonusRow = (n: number, over: Row = {}): Row => ({
      _id: hex(400 + n),
      conversion_id: -(9000 + n),
      source: 'involve',
      offer_name: REFERRAL_BONUS_OFFER_NAME,
      user_id: INVITER,
      aff_sub1: `user_id:${INVITER}`,
      conversion_status: 'pending',
      payout: 10.5,
      currency: 'THB',
      datetime_conversion: ms(LONG_AGO, n * 60_000),
      referral_bonus_payout_key: bonusKeyOf(n),
      referral_bonus_source_conversion_id: 9000 + n,
      ...over,
    });
    /** Bonus n's payout row: one slot in the friend's ten. */
    const payoutRowOf = (n: number, over: Row = {}): Row => ({
      _id: hex(500 + n),
      referrer_id: INVITER,
      referee_id: FRIEND,
      source_conversion_id: 9000 + n,
      source_payout_key: String(friendOrderRow(n).legacy_point_payout_key),
      source_amount: 100,
      percent: 15,
      bonus_amount: 10.5,
      idempotency_key: bonusKeyOf(n),
      createdAt: LONG_AGO,
      ...over,
    });
    /** The caller's callbacks, each a recorder. */
    const callbacks = () => ({
      notify: jest.fn(async () => undefined),
      analytics: jest.fn(async () => undefined),
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
    });
    /** The referral payout rows by their hex id. */
    const payoutsById = async (): Promise<Map<string, Row>> =>
      new Map(
        (await h.storedReferralPayouts()).map((row) => [String(row._id), row]),
      );

    describe('settleReferralBonuses', () => {
      const EMPTY_REPORT = {
        scanned: 0,
        promoted: 0,
        voided: 0,
        waiting: 0,
        unmatched: 0,
        lost: 0,
        failed: 0,
        repaired: 0,
        capped: false,
        wouldPromote: 0,
        wouldVoid: 0,
      };

      /** Bonus 1 promotes, 2 voids, 3 waits and 4 has no order. */
      async function storeFourBonuses(): Promise<void> {
        await h.storeConversions([
          friendOrderRow(1, PARTNER_PAID),
          friendOrderRow(2, REJECTED),
          friendOrderRow(3),
          bonusRow(1),
          bonusRow(2),
          bonusRow(3),
          bonusRow(4),
        ]);
        await h.storeReferralPayouts([
          payoutRowOf(1),
          payoutRowOf(2),
          payoutRowOf(3),
        ]);
      }

      it('promotes, voids, waits and finds no order in one apply step over this store, and tells the caller of the promotion once', async () => {
        await storeFourBonuses();
        const before = {
          waiting: await h.storedConversion(hex(403)),
          unmatched: await h.storedConversion(hex(404)),
          order: await h.storedConversion(hex(301)),
        };
        const caller = callbacks();

        const report = await answered(
          h.port().settleReferralBonuses(caller, { mode: 'apply', now: NOW }),
        );

        expect(report).toEqual({
          ...EMPTY_REPORT,
          scanned: 4,
          promoted: 1,
          voided: 1,
          waiting: 1,
          unmatched: 1,
        });
        expect(await h.storedConversion(hex(401))).toMatchObject({
          conversion_status: 'approved',
          referral_bonus_settled_at: NOW,
        });
        expect(await h.storedConversion(hex(402))).toMatchObject({
          conversion_status: 'rejected',
          referral_bonus_void_reason: 'source_rejected',
          referral_bonus_slot_freed_at: NOW,
        });
        expect(await h.storedConversion(hex(403))).toEqual(before.waiting);
        expect(await h.storedConversion(hex(404))).toEqual(before.unmatched);
        expect(await h.storedConversion(hex(301))).toEqual(before.order);
        const payouts = await payoutsById();
        expect(payouts.get(hex(501))).toMatchObject({ paid_at: NOW });
        expect(payouts.get(hex(502))).toMatchObject({ voided_at: NOW });
        expect(payouts.get(hex(503))?.paid_at ?? null).toBeNull();
        expect(payouts.get(hex(503))?.voided_at ?? null).toBeNull();
        expect(caller.notify.mock.calls).toEqual([
          [
            {
              userId: INVITER,
              amount: 10.5,
              currency: 'THB',
              idempotencyKey: bonusKeyOf(1),
            },
          ],
        ]);
        expect(caller.analytics.mock.calls).toEqual([
          [
            {
              referrerId: INVITER,
              bonus: 10.5,
              currency: 'THB',
              idempotencyKey: bonusKeyOf(1),
            },
          ],
        ]);
        expect(caller.logger.error).not.toHaveBeenCalled();
      });

      it('frees the slot of a void a crash left counted, and marks the bonus', async () => {
        await h.storeConversions([
          bonusRow(5, {
            conversion_status: 'rejected',
            referral_bonus_void_reason: 'source_rejected',
          }),
        ]);
        await h.storeReferralPayouts([payoutRowOf(5, { voided_at: null })]);

        const report = await answered(
          h
            .port()
            .settleReferralBonuses(callbacks(), { mode: 'apply', now: NOW }),
        );

        expect(report).toEqual({ ...EMPTY_REPORT, repaired: 1 });
        expect((await payoutsById()).get(hex(505))).toMatchObject({
          voided_at: NOW,
        });
        expect(await h.storedConversion(hex(405))).toMatchObject({
          referral_bonus_slot_freed_at: NOW,
        });
      });

      it("reports through the caller's logger what a dry run would do, and writes nothing and tells no one", async () => {
        await storeFourBonuses();
        const conversions = await h.storedConversions();
        const payouts = await h.storedReferralPayouts();
        const caller = callbacks();

        const report = await answered(
          h.port().settleReferralBonuses(caller, { mode: 'dry-run', now: NOW }),
        );

        expect(report).toEqual({
          ...EMPTY_REPORT,
          scanned: 4,
          waiting: 1,
          unmatched: 1,
          wouldPromote: 1,
          wouldVoid: 1,
        });
        expect(caller.logger.log.mock.calls).toEqual([
          [`Referral bonus settle (dry-run) would promote ${hex(401)}.`],
          [`Referral bonus settle (dry-run) would void ${hex(402)}.`],
        ]);
        expect(await h.storedConversions()).toEqual(conversions);
        expect(await h.storedReferralPayouts()).toEqual(payouts);
        expect(caller.notify).not.toHaveBeenCalled();
        expect(caller.analytics).not.toHaveBeenCalled();
      });

      it('reads and writes nothing when off, even over a store that is down', async () => {
        await storeFourBonuses();
        const conversions = await h.storedConversions();
        const caller = callbacks();

        await expect(
          h.port().settleReferralBonuses(caller, { mode: 'off', now: NOW }),
        ).resolves.toEqual(EMPTY_REPORT);
        await expect(
          h
            .brokenPort()
            .settleReferralBonuses(caller, { mode: 'off', now: NOW }),
        ).resolves.toEqual(EMPTY_REPORT);

        expect(await h.storedConversions()).toEqual(conversions);
        expect(caller.logger.error).not.toHaveBeenCalled();
      });

      it('promotes a bonus once: a second step finds nothing left to settle and tells no one again', async () => {
        await storeFourBonuses();
        const caller = callbacks();
        await answered(
          h.port().settleReferralBonuses(caller, { mode: 'apply', now: NOW }),
        );
        const conversions = await h.storedConversions();
        const payouts = await h.storedReferralPayouts();

        const report = await answered(
          h.port().settleReferralBonuses(caller, {
            mode: 'apply',
            now: ms(NOW, DAY),
          }),
        );

        expect(report).toEqual({
          ...EMPTY_REPORT,
          scanned: 2,
          waiting: 1,
          unmatched: 1,
        });
        expect(await h.storedConversions()).toEqual(conversions);
        expect(await h.storedReferralPayouts()).toEqual(payouts);
        expect(caller.notify).toHaveBeenCalledTimes(1);
        expect(caller.analytics).toHaveBeenCalledTimes(1);
      });

      it("records each settled bonus as a payout record over this store's conversions, with the dual write on and its index built", () =>
        withEnv({ PAYOUT_RECORD_DUAL_WRITE_ENABLED: '1' }, async () => {
          await h.buildPayoutRecordIndex();
          await storeFourBonuses();

          await answered(
            h
              .port()
              .settleReferralBonuses(callbacks(), { mode: 'apply', now: NOW }),
          );

          expect(
            (await h.storedPayoutRecords())
              .map(
                (row) =>
                  `${String(row.origin_collection)}:${String(row.origin_id)}`,
              )
              .sort(),
          ).toEqual([`conversions:${hex(401)}`, `conversions:${hex(402)}`]);
        }));

      it("counts a store failure and logs it by its kind through the caller's logger, and does not throw", async () => {
        const caller = callbacks();
        await expect(
          h.port().settleReferralBonuses(caller, { mode: 'apply', now: NOW }),
        ).resolves.toEqual(EMPTY_REPORT);

        const report = await answered(
          h
            .brokenPort()
            .settleReferralBonuses(caller, { mode: 'apply', now: NOW }),
        );

        expect(report).toEqual({ ...EMPTY_REPORT, failed: 2 });
        expect(caller.logger.error.mock.calls).toEqual([
          [
            `Referral bonus settle could not repair the freed slots: ${h.storeFailureKind}.`,
          ],
          [
            `Referral bonus settle could not read a page of pending bonuses: ${h.storeFailureKind}.`,
          ],
        ]);
      });
    });

    describe('clawbackWired', () => {
      it("answers whether the store keeps the inviters' wallet lines", () => {
        expect({
          withLines: h.port().clawbackWired(),
          withoutLines: h.portWithoutWalletLines().clawbackWired(),
        }).toEqual({ withLines: true, withoutLines: false });
      });
    });

    (options.clawback ? describe : describe.skip)(
      options.clawback
        ? 'clawBackReferralBonuses'
        : 'clawBackReferralBonuses (not on this store: it cannot run the aggregation pipelines; see the MongoDB run)',
      () => {
        const takeBackKey = (n: number) =>
          `referral-bonus-reversal:${hex(400 + n)}:1:take_back`;
        const restoreKey = (n: number) =>
          `referral-bonus-reversal:${hex(400 + n)}:1:restore`;

        /** Bonus 6's order ended rejected; bonus 7's is still approved. */
        async function storePaidBonuses(): Promise<void> {
          await h.storeConversions([
            friendOrderRow(6, REJECTED),
            friendOrderRow(7),
            bonusRow(6, { conversion_status: 'approved' }),
            bonusRow(7, { conversion_status: 'approved' }),
          ]);
          await h.storeReferralPayouts([payoutRowOf(6), payoutRowOf(7)]);
        }

        it('takes back a paid bonus whose friend order ended rejected: one debit line for the inviter, the slot freed, the bonus marked, and the caller told once', async () => {
          await storePaidBonuses();
          const kept = await h.storedConversion(hex(407));
          const caller = callbacks();

          const report = await answered(
            h
              .port()
              .clawBackReferralBonuses(caller, { mode: 'apply', now: NOW }),
          );

          expect(report).toMatchObject({
            scanned: 1,
            tookBack: 1,
            slotsFreed: 1,
            restored: 0,
            lost: 0,
            failed: 0,
            notifyFailed: 0,
          });
          const lines = await h.storedWalletLines();
          expect(lines).toHaveLength(1);
          expect(lines[0]).toMatchObject({
            type: 'debit',
            amount: 10.5,
            idempotency_key: takeBackKey(6),
          });
          expect(String(lines[0].user_id)).toBe(INVITER);
          expect(await h.storedConversion(hex(406))).toMatchObject({
            referral_bonus_reversal_count: 1,
            referral_bonus_reversal_open_at: NOW,
            referral_bonus_reversal_final_at: NOW,
          });
          expect(await h.storedConversion(hex(407))).toEqual(kept);
          const payouts = await payoutsById();
          expect(payouts.get(hex(506))).toMatchObject({ voided_at: NOW });
          expect(payouts.get(hex(507))?.voided_at ?? null).toBeNull();
          expect(caller.notify.mock.calls).toEqual([
            [
              expect.objectContaining({
                kind: 'take_back',
                userId: INVITER,
                amount: 10.5,
                currency: 'THB',
                reference: '9006',
                idempotencyKey: takeBackKey(6),
              }),
            ],
          ]);
          expect(caller.logger.error).not.toHaveBeenCalled();
        });

        it('takes a bonus back once: a second apply run writes no second line', async () => {
          await storePaidBonuses();
          await answered(
            h.port().clawBackReferralBonuses(callbacks(), {
              mode: 'apply',
              now: NOW,
            }),
          );
          const lines = await h.storedWalletLines();
          const conversions = await h.storedConversions();

          const report = await answered(
            h.port().clawBackReferralBonuses(callbacks(), {
              mode: 'apply',
              now: ms(NOW, DAY),
            }),
          );

          expect(report).toMatchObject({ tookBack: 0, restored: 0, failed: 0 });
          expect(await h.storedWalletLines()).toEqual(lines);
          expect(await h.storedConversions()).toEqual(conversions);
        });

        it('gives back, with one credit line, a bonus whose partner reversal was undone, in restores-only, and takes nothing back there', async () => {
          await h.storeConversions([
            friendOrderRow(8, { partner_reversal_open_at: LONG_AGO }),
            bonusRow(8, { conversion_status: 'approved' }),
          ]);
          await h.storeReferralPayouts([payoutRowOf(8)]);
          await answered(
            h.port().clawBackReferralBonuses(callbacks(), {
              mode: 'apply',
              now: ms(NOW, -DAY),
            }),
          );
          await h.changeConversion(hex(308), {
            partner_reversal_open_at: null,
          });
          // Rejected, but restores-only never starts a take-back.
          await h.storeConversions([
            friendOrderRow(9, REJECTED),
            bonusRow(9, { conversion_status: 'approved' }),
          ]);
          const untouched = await h.storedConversion(hex(409));
          const caller = callbacks();

          const report = await answered(
            h.port().clawBackReferralBonuses(caller, {
              mode: 'restores-only',
              now: NOW,
            }),
          );

          expect(report).toMatchObject({
            restored: 1,
            tookBack: 0,
            failed: 0,
          });
          const lines = await h.storedWalletLines();
          expect(
            lines.map((line) => [line.idempotency_key, line.type]).sort(),
          ).toEqual([
            [restoreKey(8), 'credit'],
            [takeBackKey(8), 'debit'],
          ]);
          expect(
            (await h.storedConversion(hex(408)))
              ?.referral_bonus_reversal_open_at ?? null,
          ).toBeNull();
          expect(await h.storedConversion(hex(409))).toEqual(untouched);
          expect(caller.notify.mock.calls).toEqual([
            [
              expect.objectContaining({
                kind: 'restore',
                userId: INVITER,
                idempotencyKey: restoreKey(8),
              }),
            ],
          ]);
        });

        it("reports through the caller's logger in dry-run what it would take back, and writes nothing", async () => {
          await storePaidBonuses();
          const conversions = await h.storedConversions();
          const caller = callbacks();

          const report = await answered(
            h
              .port()
              .clawBackReferralBonuses(caller, { mode: 'dry-run', now: NOW }),
          );

          expect(report).toMatchObject({
            wouldTakeBack: 1,
            tookBack: 0,
            failed: 0,
          });
          expect(caller.logger.log.mock.calls).toEqual([
            [
              `Referral bonus clawback (dry-run) would take back ${hex(406)} (source_rejected).`,
            ],
          ]);
          expect(await h.storedWalletLines()).toEqual([]);
          expect(await h.storedConversions()).toEqual(conversions);
          expect(caller.notify).not.toHaveBeenCalled();
        });

        it("counts a store failure and logs it by its kind through the caller's logger, and does not throw", async () => {
          const caller = callbacks();
          await expect(
            h
              .port()
              .clawBackReferralBonuses(caller, { mode: 'apply', now: NOW }),
          ).resolves.toMatchObject({ failed: 0 });

          const report = await answered(
            h
              .brokenPort()
              .clawBackReferralBonuses(caller, { mode: 'apply', now: NOW }),
          );

          expect(report).toMatchObject({ failed: 3, scanned: 0 });
          expect(caller.logger.error.mock.calls).toEqual([
            [
              `Referral bonus clawback could not read a page of taken-back bonuses: ${h.storeFailureKind}.`,
            ],
            [
              `Referral bonus clawback could not read a page of take-back lines: ${h.storeFailureKind}.`,
            ],
            [
              `Referral bonus clawback could not read a page of paid bonuses: ${h.storeFailureKind}.`,
            ],
          ]);
        });
      },
    );
  });
}
