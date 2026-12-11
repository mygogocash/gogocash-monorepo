import { REFERRAL_BONUS_DEFAULT_PERCENT } from 'src/point/referral-bonus';
import { REFERRAL_BONUS_PARTNER_PAID_FROM } from 'src/point/referral-bonus-state';
import { REFERRAL_REWARD_DEFAULTS } from 'src/point/referral-reward-settings';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import { conversionOfferJoin } from 'src/withdraw/conversion-offer-identity.util';
import {
  QUEST_REWARD_OFFER_NAME,
  REFERRAL_BONUS_OFFER_NAME,
} from 'src/withdraw/synthetic-payout-conversion';

import { legacyPurchasePointKey } from './legacy-reward-identity';
import type { TasksPort } from './tasks.port';

/**
 * The contract every `TasksPort` adapter keeps (#6401 Parts 10a and 10b). The
 * MongoDB adapter runs it on a fake in CI and on a real replica set; a
 * Postgres adapter runs the same suite.
 *
 * Every filter predicate has a decoy: a row that meets every other condition
 * and differs in that one alone, stored before the wanted row, so a read with
 * the predicate dropped would find the decoy first. Where a read answers one
 * row (`findOne`), each decoy is also stored alone, so the answer does not
 * hang on the order a store returns rows in. Each branch of a disjunction (the
 * status spellings, the member's id or tag, the window or the hold, the quest
 * kinds and distribution modes) has a row that only it can match, and a branch
 * that joins two conditions (after days, and scheduled by now) has a decoy for
 * each. Each callback or collaborator a method takes from its caller is handed
 * in by a test that asserts its effect, with an effect that leaving it out
 * would not have: the warning `offerMaxCaps` gives when the store is down; the
 * settings reader `referralBonusPercent` takes; the programme's settings
 * `referralBonusHook` takes (a pause, a rate and a ceiling of their own, a
 * per-friend limit, a launch line, and a bonus period with its own ceiling
 * and its own limit) and its notice and analytics callbacks (each called
 * once on a bonus minted approved, and neither on one minted pending); and
 * each collaborator `awardPurchasePoints` hands to the purchase writer (the
 * ledger, with its answer that it already credits the purchase and with its
 * failure; the dollar rate; the inviter hook; the referral rate; and the
 * offer caps).
 * Each write is checked for the row it may change (only its own fields) and
 * for every row it must leave alone, and a write guarded by what was read is
 * checked against a second holder: a later write from a read that another
 * write has since overtaken. A store failure rejects with an error whose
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
  /** Every conversion as stored, read outside the port, in no promised order. */
  storedConversions(): Promise<Row[]>;
  /** Sets these fields on a stored conversion outside the port, as a postback would. */
  changeConversion(hexId: string, fields: Row): Promise<void>;
  /**
   * Quests, written outside the port in this order; `_id` is hex text, stored
   * as the store's own id.
   */
  storeQuests(rows: Row[]): Promise<void>;
  /** The quest with this hex id as stored, read outside the port, or null. */
  storedQuest(hexId: string): Promise<Row | null>;
  /**
   * The quest with this hex id as the store's quest record presents it, with
   * the record's casts and defaults applied (on MongoDB, the hydrated
   * document's `toObject()`), read outside the port, or null.
   */
  questRecord(hexId: string): Promise<Row | null>;
  /**
   * Special-point manifests, written outside the port in this order;
   * `quest_id` and each recipient's `user_id` are hex text, stored as the
   * store's own ids.
   */
  storeManifests(rows: Row[]): Promise<void>;
  /** The manifest stored under this key, read outside the port, or null. */
  storedManifest(manifestKey: string): Promise<Row | null>;
  /** Members (`_id` hex text, stored as the store's id), outside the port. */
  storeMembers(rows: Row[]): Promise<void>;
  /** Partner offers, written outside the port. */
  storeOffers(rows: Row[]): Promise<void>;
  /** Fee rate rows, written outside the port. */
  storeFeeRates(rows: Row[]): Promise<void>;
  /** Every referral payout as stored, read outside the port. */
  storedReferralPayouts(): Promise<Row[]>;
  /** The store's own id for a 24-digit hex text. */
  idOf(hexId: string): unknown;
  /** The update stamp the store writes on a conversion it updates, if it keeps one. */
  updateStampField: string | null;
  /** The update stamp the store writes on a quest it updates, if it keeps one. */
  questUpdateStampField: string | null;
  /** A port over a store whose every read and write fails. */
  brokenPort(): TasksPort;
  /**
   * False when `conversions.conversion_id` enforces a unique index (Postgres `0006` `conversion_id_1`).
   */
  supportsDuplicateConversionId?: boolean;
  /**
   * False when `quest_conversion_transitions.quarantined` enforces `NOT NULL` (Postgres `0007`).
   */
  supportsAbsentTransitionQuarantined?: boolean;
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

/** The purchase points' window: bought at or after FROM and before UNTIL. */
const FROM = new Date('2026-11-15T05:00:00.000Z');
const UNTIL = new Date('2026-12-15T05:00:00.000Z');
const IN_WINDOW = new Date('2026-12-01T05:00:00.000Z');
/** A member id the purchases name; `memberHex(n)` is row n's member. */
const memberHex = (n: number): string => hex(600 + n);

/**
 * A purchase ready for its points: approved, unpaid, reconciled, in the
 * window, with the payout key the purchase writer derives from its identity.
 */
const purchaseRow = (n: number, over: Row = {}, omit: string[] = []): Row => {
  const identity: Row = {
    _id: hex(100 + n),
    conversion_id: 8000 + n,
    source: 'involve',
    provider_account: 'th',
    provider_conversion_id: `p-${8000 + n}`,
  };
  const merged: Row = {
    ...identity,
    offer_id: 101,
    offer_name: 'Shop Alpha',
    user_id: memberHex(n),
    aff_sub1: `user_id:${memberHex(n)}`,
    conversion_status: 'approved',
    currency: 'THB',
    sale_amount: 250,
    payout: 20,
    datetime_conversion: IN_WINDOW,
    legacy_point_reconciliation_status: 'ready',
    legacy_point_reconciliation_version: 1,
    legacy_point_payout_key: legacyPurchasePointKey(identity),
    ...over,
  };
  for (const key of omit) delete merged[key];
  return merged;
};

/** A pending conversion the partner pull asks about. */
const pendingRow = (n: number, over: Row = {}, omit: string[] = []): Row => {
  const merged: Row = {
    _id: hex(300 + n),
    conversion_id: 9300 + n,
    source: 'involve',
    offer_id: 101,
    offer_name: 'Shop Alpha',
    conversion_status: 'pending',
    ...over,
  };
  for (const key of omit) delete merged[key];
  return merged;
};

const NOW = new Date('2026-12-15T05:00:00.000Z');
const CHECKSUM = 'a'.repeat(64);

/** A quest whose special-point round is due at NOW. */
const questRow = (n: number, over: Row = {}, omit: string[] = []): Row => {
  const merged: Row = {
    _id: hex(200 + n),
    campaign_revision: 1,
    config_revision: 1,
    reward_model: 'legacy_v1',
    quest_type: 'ggq',
    timezone: 'Asia/Bangkok',
    audience: { kind: 'all', tier_ids: [] },
    reward_caps: { max_awards_per_user: null, max_referrals_per_user: null },
    tasks: [],
    start_date: new Date('2026-11-01T00:00:00.000Z'),
    end_date: new Date('2026-11-30T23:59:59.000Z'),
    status: 'close',
    reward_status: false,
    reward_distribution_mode: 'campaign_end',
    reward_distribution_delay_days: 0,
    reward_distribution_scheduled_at: null,
    rewards: [],
    facebook_page: '',
    facebook_post: '',
    line: '',
    legacy_payout_reconciliation_status: 'ready',
    legacy_payout_reconciliation_version: 1,
    legacy_payout_config_checksum: CHECKSUM,
    ...over,
  };
  for (const key of omit) delete merged[key];
  return merged;
};

const manifestKey = (n: number): string =>
  `legacy:quest:${hex(200 + n)}:manifest:special-next-round`;

/** A special-point manifest for quest n, ready to pay. */
const manifestRow = (n: number, over: Row = {}): Row => ({
  manifest_key: manifestKey(n),
  quest_id: hex(200 + n),
  reward_type: 'special-next-round',
  reconciliation_version: 1,
  status: 'ready',
  recipients: [
    {
      user_id: memberHex(n),
      payout_key: `legacy:quest:${hex(200 + n)}:special-next-round:user:${memberHex(n)}`,
      amount: 150,
    },
  ],
  manifest_hash: 'b'.repeat(64),
  quest_config_checksum: CHECKSUM,
  ...over,
});

/** The fence a round that read manifest n holds. */
const fenceOf = (n: number, over: Partial<Record<string, string>> = {}) => ({
  manifest_key: manifestKey(n),
  manifest_hash: 'b'.repeat(64),
  quest_config_checksum: CHECKSUM,
  ...over,
});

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

/**
 * Runs `body` with the Max cap dates at the wallet's defaults, whatever the
 * shell running this has set, and puts them back after.
 */
async function withDefaultMaxCapDates(
  body: () => Promise<void>,
): Promise<void> {
  const names = ['MAX_CAP_ENFORCE_FROM', 'UPSIZE_MAX_CAP_ENFORCE_FROM'];
  const saved = names.map((name) => [name, process.env[name]] as const);
  for (const name of names) delete process.env[name];
  try {
    await body();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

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

      // #6776 review F1: two identical writes to an unchanged row cannot show
      // the guard, since either order leaves the same row. This test shows only
      // that the write is idempotent; the race below shows the guard.
      it('writing the same word twice at once leaves the row as one write would (the write is idempotent)', async () => {
        await h.storeConversions([conversionRow(1), conversionRow(2)]);
        const before = await h.storedConversion(hex(2));
        const decoyBefore = await h.storedConversion(hex(1));

        await Promise.all([keep(2, 'paid'), keep(2, 'paid')]);

        expect(withoutStamp(await h.storedConversion(hex(2)))).toEqual(
          withoutStamp({ ...before, partner_status: 'paid' }),
        );
        expect(await h.storedConversion(hex(1))).toEqual(decoyBefore);
      });

      it('two sweeps that both read a row as paid write nothing once a postback has moved it, though both write at once', async () => {
        await h.storeConversions([conversionRow(1), conversionRow(2)]);
        // Both reads are in before either sweep writes.
        const reads = await Promise.all([
          answered(h.port().nonCanonicalApprovedConversion(h.idOf(hex(2)))),
          answered(h.port().nonCanonicalApprovedConversion(h.idOf(hex(2)))),
        ]);
        expect(reads.map((row) => row?.conversion_status)).toEqual([
          'paid',
          'paid',
        ]);
        await h.changeConversion(hex(2), { conversion_status: 'rejected' });
        const before = await h.storedConversion(hex(2));
        const decoyBefore = await h.storedConversion(hex(1));

        await Promise.all([keep(2, 'paid'), keep(2, 'paid')]);

        expect(await h.storedConversion(hex(2))).toEqual(before);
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
          transitionRow(
            3,
            h.supportsAbsentTransitionQuarantined === false
              ? { to_status: 'approved', quarantined: false }
              : { to_status: 'approved' },
            h.supportsAbsentTransitionQuarantined === false
              ? []
              : ['quarantined'],
          ),
        ]);

        const rows = await answered(h.port().conversionTransitions(ADDRESS));

        expectPlainRow(rows);
        const byVersion = [...rows].sort(
          (a, b) => Number(a.transition_version) - Number(b.transition_version),
        );
        expect(byVersion).toEqual([
          { transition_version: 1, to_status: 'approved', quarantined: false },
          { transition_version: 2, to_status: 'rejected', quarantined: true },
          h.supportsAbsentTransitionQuarantined === false
            ? {
                transition_version: 3,
                to_status: 'approved',
                quarantined: false,
              }
            : { transition_version: 3, to_status: 'approved' },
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

    describe('purchasesDueForPoints', () => {
      /** Each row differs from a ready purchase in one condition alone. */
      const decoys: Array<[string, Row]> = [
        ['a pending status', purchaseRow(1, { conversion_status: 'pending' })],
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
        [
          'a purchase just before the window, never held',
          purchaseRow(17, {
            datetime_conversion: new Date(FROM.getTime() - 1),
          }),
        ],
        [
          'a purchase at the window end',
          purchaseRow(18, { datetime_conversion: UNTIL }),
        ],
        [
          'no purchase date, never held',
          purchaseRow(19, {}, ['datetime_conversion']),
        ],
      ];
      /** Each row matches through one branch of a disjunction, or a bound. */
      const wanted: Array<[string, Row]> = [
        ['an approved purchase', purchaseRow(31)],
        ['the paid spelling', purchaseRow(32, { conversion_status: 'paid' })],
        ['a member named by the tag alone', purchaseRow(33, {}, ['user_id'])],
        ['a member named by the id alone', purchaseRow(34, {}, ['aff_sub1'])],
        [
          'a purchase at the window start',
          purchaseRow(35, { datetime_conversion: FROM }),
        ],
        [
          'a hold long before the window',
          purchaseRow(36, {
            datetime_conversion: new Date('2026-08-01T05:00:00.000Z'),
            purchase_points_held_at: new Date('2026-08-02T05:00:00.000Z'),
          }),
        ],
        [
          'a hold with no purchase date',
          purchaseRow(
            37,
            { purchase_points_held_at: new Date('2026-08-02T05:00:00.000Z') },
            ['datetime_conversion'],
          ),
        ],
        ['points marked not added', purchaseRow(38, { add_point: false })],
        [
          'a quest reward flag of false',
          purchaseRow(39, { quest_synthetic_reward: false }),
        ],
      ];
      const idOfRow = (row: Row): string => String(row._id);

      it('lists every purchase ready for its points, and only those', async () => {
        await h.storeConversions([
          ...decoys.map(([, row]) => row),
          ...wanted.map(([, row]) => row),
        ]);

        const rows = await answered(
          h.port().purchasesDueForPoints(FROM, UNTIL),
        );

        expectPlainRow(rows);
        expect(rows.map(idOfRow).sort()).toEqual(
          wanted.map(([, row]) => idOfRow(row)).sort(),
        );
      });

      it.each(decoys)('leaves out %s', async (_label, row) => {
        await h.storeConversions([row]);

        await expect(
          h.port().purchasesDueForPoints(FROM, UNTIL),
        ).resolves.toEqual([]);
      });

      it.each(wanted)('lists %s', async (_label, row) => {
        await h.storeConversions([row]);

        const rows = await answered(
          h.port().purchasesDueForPoints(FROM, UNTIL),
        );

        expect(rows.map(idOfRow)).toEqual([idOfRow(row)]);
      });

      it('returns each purchase as stored: every field and value', async () => {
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

        const rows = await answered(
          h.port().purchasesDueForPoints(FROM, UNTIL),
        );

        expect(rows).toHaveLength(1);
        expectPlainRow(rows[0]);
        expect(rows[0]).toEqual(await h.storedConversion(hex(131)));
        expect(String(rows[0].user_id)).toBe(memberHex(31));
      });

      it('throws when the store fails', async () => {
        await expect(
          h.port().purchasesDueForPoints(FROM, UNTIL),
        ).resolves.toEqual([]);
        await expectStoreFailure(() =>
          h.brokenPort().purchasesDueForPoints(FROM, UNTIL),
        );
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
          h.port().purchasesDueForPoints(FROM, UNTIL),
        );
        const row = rows.find((each) => idOfRow(each) === hex(100 + n));
        expect(row).toBeDefined();
        return row!;
      }
      const idOfRow = (row: Row): string => String(row._id);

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

      it("holds a frozen member's purchase in this store, and credits nothing", async () => {
        await h.storeMembers([openMember(31, { wallet_frozen: true })]);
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
          hold_reason: 'frozen',
          hold_recorded: true,
          member_id: memberHex(31),
        });
        expect(book.asks).toEqual([]);
        const row = await h.storedConversion(hex(131));
        expect(row?.purchase_points_held_at).toBeInstanceOf(Date);
        expect(row?.purchase_points_hold_reason).toBe('frozen');
        expect(row?.add_point).toBeUndefined();
        expect(row?.legacy_point_reconciliation_status).toBe('ready');
      });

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

      const DAY = 86_400_000;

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

      it('throws when the store fails', async () => {
        await expect(
          answered(h.port().referralBonusHook(noCallbacks)(input())),
        ).resolves.toEqual({ status: 'no_referrer' });
        await expectStoreFailure(() =>
          h.brokenPort().referralBonusHook(noCallbacks)(input()),
        );
      });
    });

    describe('pendingPartnerConversionIds', () => {
      const decoys: Array<[string, Row]> = [
        [
          'an approved status',
          pendingRow(1, { conversion_status: 'approved' }),
        ],
        [
          'a capitalised Pending',
          pendingRow(2, { conversion_status: 'Pending' }),
        ],
        ['another partner', pendingRow(3, { source: 'shopee' })],
        ['an empty source', pendingRow(4, { source: '' })],
        ['a partner id of 0', pendingRow(5, { conversion_id: 0 })],
        ['a negative partner id', pendingRow(6, { conversion_id: -1 })],
        [
          'a partner id stored as text',
          pendingRow(7, { conversion_id: '9307' }),
        ],
        ['no partner id', pendingRow(8, {}, ['conversion_id'])],
      ];
      const wanted: Array<[string, Row]> = [
        ['an Involve row', pendingRow(11)],
        ['a null source', pendingRow(12, { source: null })],
        ['no source', pendingRow(13, {}, ['source'])],
      ];
      const idsOfRows = (rows: Array<{ conversion_id: unknown }>) => {
        expectPlainRow(rows);
        for (const each of rows) {
          expect(Object.keys(each)).toEqual(['conversion_id']);
        }
        return rows.map((each) => each.conversion_id);
      };

      it('lists the partner id of every pending Involve row, and only those, one entry per row', async () => {
        await h.storeConversions([
          ...decoys.map(([, row]) => row),
          ...wanted.map(([, row]) => row),
          // Another row with row 11's partner id: it comes twice when unique conversion_id is not enforced.
          ...(h.supportsDuplicateConversionId === false
            ? []
            : [pendingRow(21, { conversion_id: 9311 })]),
        ]);

        const rows = await answered(h.port().pendingPartnerConversionIds());

        expect(idsOfRows(rows).sort((a, b) => Number(a) - Number(b))).toEqual(
          h.supportsDuplicateConversionId === false
            ? [9311, 9312, 9313]
            : [9311, 9311, 9312, 9313],
        );
      });

      it.each(decoys)('leaves out a row with %s', async (_label, row) => {
        await h.storeConversions([row]);

        await expect(h.port().pendingPartnerConversionIds()).resolves.toEqual(
          [],
        );
      });

      it.each(wanted)('lists %s', async (_label, row) => {
        await h.storeConversions([row]);

        const rows = await answered(h.port().pendingPartnerConversionIds());

        expect(idsOfRows(rows)).toEqual([row.conversion_id]);
      });

      it('throws when the store fails', async () => {
        await expect(h.port().pendingPartnerConversionIds()).resolves.toEqual(
          [],
        );
        await expectStoreFailure(() =>
          h.brokenPort().pendingPartnerConversionIds(),
        );
      });
    });

    describe('dueSpecialPointQuest', () => {
      /** Each quest differs from a due one in one condition alone. */
      const decoys: Array<[string, Row]> = [
        ['an open status', questRow(1, { status: 'open' })],
        [
          'a quarantined reconciliation',
          questRow(2, { legacy_payout_reconciliation_status: 'quarantined' }),
        ],
        [
          'no reconciliation status',
          questRow(3, {}, ['legacy_payout_reconciliation_status']),
        ],
        [
          'reconciliation version 2',
          questRow(4, { legacy_payout_reconciliation_version: 2 }),
        ],
        [
          'special points already paid',
          questRow(5, {
            legacy_special_point_completed_at: new Date(
              '2026-12-01T00:00:00.000Z',
            ),
          }),
        ],
        [
          'a paid stamp stored as null',
          questRow(6, { legacy_special_point_completed_at: null }),
        ],
        ['a sponsor quest', questRow(7, { quest_type: 'sponsor' })],
        ['the task reward model', questRow(8, { reward_model: 'task_v2' })],
        [
          'a manual distribution',
          questRow(9, { reward_distribution_mode: 'manual' }),
        ],
        [
          'a distribution due just after now',
          questRow(10, {
            reward_distribution_mode: 'after_days',
            reward_distribution_scheduled_at: new Date(NOW.getTime() + 1),
          }),
        ],
        [
          'a distribution after days with no scheduled time',
          questRow(11, { reward_distribution_mode: 'after_days' }),
        ],
        [
          // Differs from 'a distribution due before now' below in the mode alone.
          'a manual distribution with a scheduled time before now',
          questRow(12, {
            reward_distribution_mode: 'manual',
            reward_distribution_scheduled_at: new Date(
              '2026-12-01T00:00:00.000Z',
            ),
          }),
        ],
      ];
      /** Each quest is due through one branch of a disjunction, or a bound. */
      const wanted: Array<[string, Row]> = [
        ['a monthly quest by its type', questRow(21)],
        ['a null quest type', questRow(22, { quest_type: null })],
        ['no quest type', questRow(23, {}, ['quest_type'])],
        ['no reward model', questRow(24, {}, ['reward_model'])],
        [
          'no distribution mode',
          questRow(25, {}, ['reward_distribution_mode']),
        ],
        [
          'a distribution due exactly now',
          questRow(26, {
            reward_distribution_mode: 'after_days',
            reward_distribution_scheduled_at: NOW,
          }),
        ],
        [
          'a distribution due before now',
          questRow(27, {
            reward_distribution_mode: 'after_days',
            reward_distribution_scheduled_at: new Date(
              '2026-12-01T00:00:00.000Z',
            ),
          }),
        ],
      ];

      it.each(decoys)(
        'answers null for a quest with %s, stored alone',
        async (_label, row) => {
          await h.storeQuests([row]);

          await expect(h.port().dueSpecialPointQuest(NOW)).resolves.toBeNull();
        },
      );

      it.each(wanted)(
        'finds a quest due through %s, stored alone',
        async (_label, row) => {
          await h.storeQuests([row]);

          const found = await answered(h.port().dueSpecialPointQuest(NOW));

          expect(String(found?._id)).toBe(row._id);
        },
      );

      it('passes over every decoy stored before the due quest', async () => {
        await h.storeQuests([...decoys.map(([, row]) => row), questRow(21)]);

        const found = await answered(h.port().dueSpecialPointQuest(NOW));

        expect(String(found?._id)).toBe(hex(221));
      });

      it("returns the quest as the store's quest record presents it, a plain object", async () => {
        await h.storeQuests([
          questRow(1, { status: 'open' }),
          questRow(21, {
            tasks: [
              {
                task_key: 'buy-alpha',
                task_type: 'brand_purchase',
                offer_id: 101,
                points: 50,
              },
            ],
            rewards: [{ rank: 1, reward: 1200, currency: 'THB' }],
          }),
        ]);

        const found = await answered(h.port().dueSpecialPointQuest(NOW));

        expectPlainRow(found);
        expect(found).toEqual(await h.questRecord(hex(221)));
        expect(found?.legacy_payout_config_checksum).toBe(CHECKSUM);
        expect(found?.legacy_payout_reconciliation_version).toBe(1);
      });

      it('throws when the store fails', async () => {
        await expect(h.port().dueSpecialPointQuest(NOW)).resolves.toBeNull();
        await expectStoreFailure(() =>
          h.brokenPort().dueSpecialPointQuest(NOW),
        );
      });
    });

    describe('specialPointManifest', () => {
      it('returns the manifest stored under this key as stored, and no other', async () => {
        await h.storeManifests([
          manifestRow(1),
          manifestRow(2, {
            status: 'completed',
            completed_at: new Date('2026-12-01T00:00:00.000Z'),
          }),
        ]);

        const found = await answered(
          h.port().specialPointManifest(manifestKey(2)),
        );

        expectPlainRow(found);
        expect(found).toEqual(await h.storedManifest(manifestKey(2)));
        expect(found?.manifest_key).toBe(manifestKey(2));
      });

      it('answers null when no manifest has the key, though another has one', async () => {
        await h.storeManifests([manifestRow(1)]);

        await expect(
          h.port().specialPointManifest(manifestKey(2)),
        ).resolves.toBeNull();
      });

      it('throws when the store fails', async () => {
        await expect(
          h.port().specialPointManifest(manifestKey(2)),
        ).resolves.toBeNull();
        await expectStoreFailure(() =>
          h.brokenPort().specialPointManifest(manifestKey(2)),
        );
      });
    });

    describe('completeSpecialPointManifest', () => {
      const AT = new Date('2026-12-15T05:00:00.000Z');
      const EARLIER = new Date('2026-12-01T00:00:00.000Z');

      it('completes the manifest that still matches the fence, writing its status and completion time only, and no other manifest', async () => {
        await h.storeManifests([manifestRow(1), manifestRow(2)]);
        const before = await h.storedManifest(manifestKey(2));
        const otherBefore = await h.storedManifest(manifestKey(1));

        await expect(
          h.port().completeSpecialPointManifest(fenceOf(2), AT),
        ).resolves.toBe('completed');

        expect(await h.storedManifest(manifestKey(2))).toEqual({
          ...before,
          status: 'completed',
          completed_at: AT,
        });
        expect(await h.storedManifest(manifestKey(1))).toEqual(otherBefore);
      });

      it('completes again a manifest a round completed before, and moves its completion time', async () => {
        await h.storeManifests([
          manifestRow(2, { status: 'completed', completed_at: EARLIER }),
        ]);

        await expect(
          h.port().completeSpecialPointManifest(fenceOf(2), AT),
        ).resolves.toBe('completed');

        expect(await h.storedManifest(manifestKey(2))).toMatchObject({
          status: 'completed',
          completed_at: AT,
        });
      });

      it.each([
        ['another hash', { manifest_hash: 'c'.repeat(64) }],
        ['another quest checksum', { quest_config_checksum: 'd'.repeat(64) }],
        ['a quarantined status', { status: 'quarantined' }],
      ])(
        'answers fence_lost, and changes nothing, for the manifest under the key with %s',
        async (_label, over) => {
          await h.storeManifests([manifestRow(2, over)]);
          const before = await h.storedManifest(manifestKey(2));

          await expect(
            h.port().completeSpecialPointManifest(fenceOf(2), AT),
          ).resolves.toBe('fence_lost');

          expect(await h.storedManifest(manifestKey(2))).toEqual(before);
        },
      );

      it('answers fence_lost when no manifest has the key, and leaves the others', async () => {
        await h.storeManifests([manifestRow(1)]);
        const otherBefore = await h.storedManifest(manifestKey(1));

        await expect(
          h.port().completeSpecialPointManifest(fenceOf(2), AT),
        ).resolves.toBe('fence_lost');

        expect(await h.storedManifest(manifestKey(1))).toEqual(otherBefore);
      });

      it("refuses a second holder: a round still holding the hash another holder has replaced completes nothing, and the new holder's fence still completes it", async () => {
        // The first round read the manifest with the hash in fenceOf(2). A
        // second holder (a re-resolution) then replaced it under the same key.
        const replaced = manifestRow(2, {
          recipients: [
            {
              user_id: memberHex(9),
              payout_key: `legacy:quest:${hex(202)}:special-next-round:user:${memberHex(9)}`,
              amount: 60,
            },
          ],
          manifest_hash: 'e'.repeat(64),
        });
        await h.storeManifests([replaced]);
        const before = await h.storedManifest(manifestKey(2));

        await expect(
          h.port().completeSpecialPointManifest(fenceOf(2), AT),
        ).resolves.toBe('fence_lost');
        expect(await h.storedManifest(manifestKey(2))).toEqual(before);

        await expect(
          h
            .port()
            .completeSpecialPointManifest(
              fenceOf(2, { manifest_hash: 'e'.repeat(64) }),
              AT,
            ),
        ).resolves.toBe('completed');
        expect(await h.storedManifest(manifestKey(2))).toMatchObject({
          status: 'completed',
          completed_at: AT,
          manifest_hash: 'e'.repeat(64),
        });
      });

      it('throws when the store fails', async () => {
        await expect(
          h.port().completeSpecialPointManifest(fenceOf(2), AT),
        ).resolves.toBe('fence_lost');
        await expectStoreFailure(() =>
          h.brokenPort().completeSpecialPointManifest(fenceOf(2), AT),
        );
      });
    });

    describe('markSpecialPointsPaid', () => {
      const PAID_AT = new Date('2026-12-15T05:00:00.000Z');
      const LATER = new Date('2026-12-15T06:00:00.000Z');
      const EARLIER = new Date('2026-12-01T00:00:00.000Z');

      /** The quest with the update stamp left out, when the store keeps one. */
      const withoutStamp = (row: Row | null): Row | null => {
        if (!row || !h.questUpdateStampField) return row;
        const copy = { ...row };
        delete copy[h.questUpdateStampField];
        return copy;
      };
      const mark = (n: number, at: Date, checksum = CHECKSUM) =>
        answered(
          h.port().markSpecialPointsPaid(h.idOf(hex(200 + n)), checksum, at),
        );

      it('stamps the quest with this id while it is ready at version 1 with this checksum and no stamp, and changes nothing else', async () => {
        // The same quest under another id, stored first: the id decoy.
        await h.storeQuests([questRow(1), questRow(2)]);
        const before = await h.storedQuest(hex(202));
        const otherBefore = await h.storedQuest(hex(201));

        await expect(
          h.port().markSpecialPointsPaid(h.idOf(hex(202)), CHECKSUM, PAID_AT),
        ).resolves.toBeUndefined();

        expect(withoutStamp(await h.storedQuest(hex(202)))).toEqual(
          withoutStamp({
            ...before,
            legacy_special_point_completed_at: PAID_AT,
          }),
        );
        expect(await h.storedQuest(hex(201))).toEqual(otherBefore);
      });

      it.each([
        [
          'a quarantined reconciliation',
          { legacy_payout_reconciliation_status: 'quarantined' },
        ],
        [
          'reconciliation version 2',
          { legacy_payout_reconciliation_version: 2 },
        ],
        [
          'another config checksum',
          { legacy_payout_config_checksum: 'f'.repeat(64) },
        ],
        [
          'a stamp already there',
          { legacy_special_point_completed_at: EARLIER },
        ],
        ['a stamp stored as null', { legacy_special_point_completed_at: null }],
      ])('leaves a quest with %s as it is', async (_label, over) => {
        await h.storeQuests([questRow(2, over)]);
        const before = await h.storedQuest(hex(202));

        await mark(2, PAID_AT);

        expect(await h.storedQuest(hex(202))).toEqual(before);
      });

      it('keeps the first stamp when a second holder stamps the same quest later', async () => {
        await h.storeQuests([questRow(2)]);

        await mark(2, PAID_AT);
        const first = await h.storedQuest(hex(202));
        await mark(2, LATER);

        expect(await h.storedQuest(hex(202))).toEqual(first);
        expect(first?.legacy_special_point_completed_at).toEqual(PAID_AT);
      });

      it('throws when the store fails', async () => {
        await expect(
          h.port().markSpecialPointsPaid(h.idOf(hex(202)), CHECKSUM, PAID_AT),
        ).resolves.toBeUndefined();
        await expectStoreFailure(() =>
          h
            .brokenPort()
            .markSpecialPointsPaid(h.idOf(hex(202)), CHECKSUM, PAID_AT),
        );
      });
    });
  });
}
