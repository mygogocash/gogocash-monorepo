import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  MemberTapWindow,
  NewTrackingTap,
  TapRetentionWrite,
  TrackingTapPort,
} from './tracking-tap.port';

/**
 * The contract every `TrackingTapPort` adapter keeps (#6398 Part 1). The
 * MongoDB adapter runs it now; a Postgres adapter runs the same suite, so the
 * two cannot drift.
 */
export interface TrackingTapContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): TrackingTapPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Every stored row, read outside the port, as stored (ids included). */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** Stores rows outside the port: legacy rows, or rows in a given retention state. */
  seed(rows: Array<Record<string, unknown>>): Promise<void>;
  /** Stores offer rows outside the port, as the offer module stores them. */
  seedOffers(rows: Array<Record<string, unknown>>): Promise<void>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): TrackingTapPort;
}

const SINCE = new Date('2026-11-01T01:00:00.000Z');
const AFTER = (minutes: number) =>
  new Date(SINCE.getTime() + minutes * 60 * 1000);
/** Far enough ahead that a TTL index, if the store has one, never deletes a test row. */
const DEADLINE = new Date('2099-01-01T00:00:00.000Z');
const MEMBER = new Types.ObjectId('64b000000000000000000001');
const OTHER_MEMBER = new Types.ObjectId('64b000000000000000000002');

function newTap(overrides: Partial<NewTrackingTap> = {}): NewTrackingTap {
  return {
    _id: new Types.ObjectId(),
    occurred_at: AFTER(10),
    flow: 'affiliate_tracking_link',
    partner: 'involve',
    result: 'success',
    expires_at: DEADLINE,
    ...overrides,
  };
}

function windowOf(overrides: Partial<MemberTapWindow> = {}): MemberTapWindow {
  return {
    userId: MEMBER,
    offerId: 4242,
    partner: 'involve',
    flow: 'affiliate_tracking_link',
    since: SINCE,
    ...overrides,
  };
}

/** A stored tap of `MEMBER` on offer 4242 that `windowOf()` covers. */
function tapRow(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const row: Record<string, unknown> = {
    _id: new Types.ObjectId(),
    user_id: MEMBER,
    offer_id: 4242,
    partner: 'involve',
    flow: 'affiliate_tracking_link',
    result: 'success',
    occurred_at: AFTER(10),
    expires_at: DEADLINE,
    ...overrides,
  };
  // An override of undefined removes the field: a store keeps undefined as null.
  for (const key of Object.keys(row))
    if (row[key] === undefined) delete row[key];
  return row;
}

function write(overrides: Partial<TapRetentionWrite> = {}): TapRetentionWrite {
  return {
    tapId: new Types.ObjectId(),
    version: undefined,
    orders: [{ key: 'involve:default:1', state: 'open', at: AFTER(20) }],
    hold: false,
    expiresAt: null,
    ...overrides,
  };
}

const CONCURRENT = 20;

export function describeTrackingTapPortContract(
  name: string,
  harness: () => TrackingTapContractHarness,
): void {
  describe(`TrackingTapPort contract: ${name}`, () => {
    let h: TrackingTapContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('recordTap', () => {
      it('stores every field of the row as given', async () => {
        const row = newTap({
          user_id: MEMBER,
          offer_id: 4242,
          merchant_id: 7,
          shop_id: 'shop-1',
          countries: ['TH', 'SG'],
          latency_ms: 25,
          client_platform: 'android',
          client_version: '1.0.10',
          result: 'failure',
          failure_code: 'OFFER_NOT_AVAILABLE',
          http_status: 502,
          upstream_status: 503,
        });
        await h.port().recordTap(row);
        expect(await h.stored()).toEqual([{ ...row }]);
      });

      it('stores a minimal row with no other key', async () => {
        const row = newTap();
        await h.port().recordTap(row);
        const [only] = await h.stored();
        expect(Object.keys(only).sort()).toEqual(
          [
            '_id',
            'expires_at',
            'flow',
            'occurred_at',
            'partner',
            'result',
          ].sort(),
        );
        expect(only).toEqual({ ...row });
      });

      it('appends: two rows for one member make two rows', async () => {
        const port = h.port();
        await port.recordTap(newTap({ user_id: MEMBER }));
        await port.recordTap(newTap({ user_id: MEMBER }));
        expect(await h.stored()).toHaveLength(2);
      });

      it('refuses a second row with the same id, keeps the first, and throws', async () => {
        const first = newTap({ partner: 'involve' });
        await h.port().recordTap(first);
        await expect(
          h.port().recordTap({ ...first, partner: 'other' }),
        ).rejects.toBeDefined();
        expect(await h.stored()).toEqual([{ ...first }]);
      });

      it('throws when the store fails', async () => {
        await expect(h.brokenPort().recordTap(newTap())).rejects.toBeDefined();
      });

      it(`makes ${CONCURRENT} rows from ${CONCURRENT} concurrent calls`, async () => {
        const port = h.port();
        await Promise.all(
          Array.from({ length: CONCURRENT }, () =>
            port.recordTap(newTap({ user_id: MEMBER })),
          ),
        );
        expect(await h.stored()).toHaveLength(CONCURRENT);
      });
    });

    describe('latestSuccessfulTapId', () => {
      it("answers the newest successful tap's id inside the window", async () => {
        const older = tapRow({ occurred_at: AFTER(5) });
        const newest = tapRow({ occurred_at: AFTER(30) });
        await h.seed([
          older,
          newest,
          // A newer failure does not count.
          tapRow({ occurred_at: AFTER(40), result: 'failure' }),
        ]);
        const id = await h.port().latestSuccessfulTapId(windowOf());
        expect(id).toEqual(newest._id);
      });

      it('answers null when no tap matches', async () => {
        await h.seed([tapRow()]);
        const port = h.port();
        const misses: Array<Partial<MemberTapWindow>> = [
          { userId: OTHER_MEMBER },
          { offerId: 1 },
          { partner: 'accesstrade' },
          { flow: 'sponsor_go' },
          { since: AFTER(11) },
        ];
        for (const miss of misses) {
          expect(await port.latestSuccessfulTapId(windowOf(miss))).toBeNull();
        }
        await h.reset();
        expect(await port.latestSuccessfulTapId(windowOf())).toBeNull();
      });

      it('counts a tap exactly at the start of the window', async () => {
        const edge = tapRow({ occurred_at: SINCE });
        await h.seed([edge]);
        expect(await h.port().latestSuccessfulTapId(windowOf())).toEqual(
          edge._id,
        );
      });

      it('skips another member, offer, partner and flow', async () => {
        const mine = tapRow({ occurred_at: AFTER(1) });
        await h.seed([
          mine,
          tapRow({ user_id: OTHER_MEMBER, occurred_at: AFTER(50) }),
          tapRow({ offer_id: 1, occurred_at: AFTER(51) }),
          tapRow({ partner: 'accesstrade', occurred_at: AFTER(52) }),
          tapRow({ flow: 'sponsor_go', occurred_at: AFTER(53) }),
        ]);
        expect(await h.port().latestSuccessfulTapId(windowOf())).toEqual(
          mine._id,
        );
      });

      it('throws when the store fails', async () => {
        await expect(
          h.brokenPort().latestSuccessfulTapId(windowOf()),
        ).rejects.toBeDefined();
      });
    });

    describe('latestTapResult', () => {
      it("answers the newest tap's result, whatever it is", async () => {
        await h.seed([
          tapRow({ occurred_at: AFTER(5), result: 'success' }),
          tapRow({ occurred_at: AFTER(30), result: 'failure' }),
        ]);
        expect(await h.port().latestTapResult(windowOf())).toBe('failure');
        await h.seed([tapRow({ occurred_at: AFTER(60), result: 'success' })]);
        expect(await h.port().latestTapResult(windowOf())).toBe('success');
      });

      it('answers null when no tap matches', async () => {
        await h.seed([tapRow()]);
        const port = h.port();
        const misses: Array<Partial<MemberTapWindow>> = [
          { userId: OTHER_MEMBER },
          { offerId: 1 },
          { partner: 'accesstrade' },
          { flow: 'sponsor_go' },
          { since: AFTER(11) },
        ];
        for (const miss of misses) {
          expect(await port.latestTapResult(windowOf(miss))).toBeNull();
        }
      });

      it('throws when the store fails', async () => {
        await expect(
          h.brokenPort().latestTapResult(windowOf()),
        ).rejects.toBeDefined();
      });
    });

    describe('findTapForLink', () => {
      it('answers the fields an order link reads, and no other field', async () => {
        const tap = tapRow({
          client_platform: 'android',
          client_version: '1.0.10',
          merchant_id: 7,
          countries: ['TH'],
        });
        await h.seed([tap]);
        const row = await h.port().findTapForLink(String(tap._id));
        expectPlainRow(row);
        expect(row).toEqual({
          _id: tap._id,
          occurred_at: tap.occurred_at,
          partner: 'involve',
          flow: 'affiliate_tracking_link',
          result: 'success',
          user_id: MEMBER,
          client_platform: 'android',
          client_version: '1.0.10',
        });
      });

      it('answers null for an id no row has', async () => {
        await h.seed([tapRow()]);
        expect(
          await h.port().findTapForLink(new Types.ObjectId().toHexString()),
        ).toBeNull();
      });

      it('throws when the store fails', async () => {
        await expect(
          h.brokenPort().findTapForLink(new Types.ObjectId().toHexString()),
        ).rejects.toBeDefined();
      });
    });

    describe('findRetentionState', () => {
      it('answers the stored fields, and undefined for a row that has none', async () => {
        const bare = tapRow();
        const kept = tapRow({
          retention_orders: [{ key: 'k', state: 'open', at: AFTER(20) }],
          retention_hold: true,
          retention_version: 3,
        });
        await h.seed([bare, kept]);
        const port = h.port();
        expect(
          await port.findRetentionState(bare._id as Types.ObjectId),
        ).toEqual({ orders: undefined, hold: undefined, version: undefined });
        expect(
          await port.findRetentionState(kept._id as Types.ObjectId),
        ).toEqual({
          orders: [{ key: 'k', state: 'open', at: AFTER(20) }],
          hold: true,
          version: 3,
        });
      });

      it('answers null when the row is gone', async () => {
        expect(
          await h.port().findRetentionState(new Types.ObjectId()),
        ).toBeNull();
      });

      it('throws when the store fails', async () => {
        await expect(
          h.brokenPort().findRetentionState(new Types.ObjectId()),
        ).rejects.toBeDefined();
      });
    });

    describe('replaceRetention', () => {
      it('writes the orders and version 1 to a row with no version, and removes the deadline when told', async () => {
        const tap = tapRow();
        await h.seed([tap]);
        const orders = [{ key: 'k', state: 'open' as const, at: AFTER(20) }];
        const answer = await h.port().replaceRetention(
          write({
            tapId: tap._id as Types.ObjectId,
            orders,
            expiresAt: null,
          }),
        );
        expect(answer).toBe('written');
        const { expires_at: _removed, ...rest } = tap;
        expect(await h.stored()).toEqual([
          { ...rest, retention_orders: orders, retention_version: 1 },
        ]);
      });

      it("writes only the row it names, not another member's row with the same version state", async () => {
        const other = tapRow({ user_id: OTHER_MEMBER });
        const tap = tapRow();
        await h.seed([other, tap]);
        await h
          .port()
          .replaceRetention(write({ tapId: tap._id as Types.ObjectId }));
        const rows = await h.stored();
        expect(rows).toContainEqual(other);
        const written = rows.find((row) => String(row._id) === String(tap._id));
        expect(written).toMatchObject({ retention_version: 1 });
      });

      it('sets the deadline and the hold flag when given', async () => {
        const tap = tapRow({ expires_at: undefined });
        await h.seed([tap]);
        const expiresAt = new Date('2027-03-01T00:00:00.000Z');
        await h.port().replaceRetention(
          write({
            tapId: tap._id as Types.ObjectId,
            hold: true,
            expiresAt,
          }),
        );
        const [row] = await h.stored();
        expect(row).toMatchObject({
          expires_at: expiresAt,
          retention_hold: true,
          retention_version: 1,
        });
      });

      it('answers stale and leaves a held row and its absent deadline untouched (#6698)', async () => {
        const tap = tapRow({ retention_hold: true, expires_at: undefined });
        await h.seed([tap]);
        const answer = await h.port().replaceRetention(
          write({
            tapId: tap._id as Types.ObjectId,
            hold: false,
            expiresAt: AFTER(60),
          }),
        );
        expect(answer).toBe('stale');
        expect(await h.stored()).toEqual([tap]);
      });

      it('writes again with the version it read, and counts up', async () => {
        const tap = tapRow();
        await h.seed([tap]);
        const port = h.port();
        const tapId = tap._id as Types.ObjectId;
        expect(await port.replaceRetention(write({ tapId }))).toBe('written');
        expect(await port.replaceRetention(write({ tapId, version: 1 }))).toBe(
          'written',
        );
        const [row] = await h.stored();
        expect(row.retention_version).toBe(2);
      });

      it('answers stale and changes nothing for a version that moved', async () => {
        const tap = tapRow({ retention_version: 5 });
        await h.seed([tap]);
        const tapId = tap._id as Types.ObjectId;
        const port = h.port();
        expect(await port.replaceRetention(write({ tapId, version: 4 }))).toBe(
          'stale',
        );
        // No version in the call, a version on the row.
        expect(await port.replaceRetention(write({ tapId }))).toBe('stale');
        expect(await h.stored()).toEqual([tap]);
      });

      it('answers stale for a row that is gone', async () => {
        expect(await h.port().replaceRetention(write())).toBe('stale');
        expect(await h.stored()).toEqual([]);
      });

      it(`lets exactly one of ${CONCURRENT} concurrent writes of one version through`, async () => {
        const tap = tapRow();
        await h.seed([tap]);
        const tapId = tap._id as Types.ObjectId;
        const port = h.port();
        const answers = await Promise.all(
          Array.from({ length: CONCURRENT }, () =>
            port.replaceRetention(write({ tapId })),
          ),
        );
        expect(answers.filter((a) => a === 'written')).toHaveLength(1);
        expect(answers.filter((a) => a === 'stale')).toHaveLength(
          CONCURRENT - 1,
        );
        const [row] = await h.stored();
        expect(row.retention_version).toBe(1);
      });

      it('throws when the store fails', async () => {
        await expect(
          h.brokenPort().replaceRetention(write()),
        ).rejects.toBeDefined();
      });
    });

    describe('holdTap', () => {
      it('sets the hold flag and removes the deadline, and changes no other field', async () => {
        const tap = tapRow({ retention_version: 2 });
        const other = tapRow();
        // The other row comes first, so a write that lost its id filter hits it.
        await h.seed([other, tap]);
        await h.port().holdTap(tap._id as Types.ObjectId);
        const { expires_at: _removed, ...rest } = tap;
        const rows = await h.stored();
        expect(rows).toContainEqual({ ...rest, retention_hold: true });
        expect(rows).toContainEqual(other);
      });

      it('succeeds and removes the deadline even when retention_version is stored as null (#6698)', async () => {
        const tap = tapRow({ retention_version: null });
        await h.seed([tap]);
        await h.port().holdTap(tap._id as Types.ObjectId);
        const [row] = await h.stored();
        expect(row.retention_hold).toBe(true);
        expect(row.expires_at).toBeUndefined();
        expect(row.retention_version == null).toBe(true);
      });

      it('rejects a stale retention write with a deadline once holdTap runs (#6698)', async () => {
        const tap = tapRow({ retention_version: 1 });
        await h.seed([tap]);
        const port = h.port();
        const tapId = tap._id as Types.ObjectId;
        await port.holdTap(tapId);
        const answer = await port.replaceRetention(
          write({ tapId, version: 1, hold: false, expiresAt: AFTER(60) }),
        );
        expect(answer).toBe('stale');
        const [row] = await h.stored();
        expect(row.retention_hold).toBe(true);
        expect(row.retention_version).toBe(1);
        expect(row.expires_at).toBeUndefined();
      });

      it('never leaves a held tap with an expires_at deadline when holdTap races replaceRetention across 20 rounds (#6698)', async () => {
        const port = h.port();
        for (let round = 0; round < 20; round += 1) {
          await h.reset();
          const tap = tapRow({ retention_version: 1 });
          await h.seed([tap]);
          const tapId = tap._id as Types.ObjectId;
          await Promise.all([
            port.holdTap(tapId),
            port.replaceRetention(
              write({ tapId, version: 1, hold: false, expiresAt: AFTER(60) }),
            ),
          ]);
          const [row] = await h.stored();
          expect(row.retention_hold).toBe(true);
          expect(row.expires_at).toBeUndefined();
        }
      });

      it('does nothing for a row that is gone, and creates none', async () => {
        await h.port().holdTap(new Types.ObjectId());
        expect(await h.stored()).toEqual([]);
      });

      it('throws when the store fails', async () => {
        await expect(
          h.brokenPort().holdTap(new Types.ObjectId()),
        ).rejects.toBeDefined();
      });
    });

    describe('listForMember', () => {
      it("answers only the member's rows, oldest first, as stored", async () => {
        const late = tapRow({ occurred_at: AFTER(30), shop_id: 'late' });
        const early = tapRow({ occurred_at: AFTER(5), countries: ['TH'] });
        const mid = tapRow({ occurred_at: AFTER(15), result: 'failure' });
        await h.seed([
          late,
          early,
          tapRow({ user_id: OTHER_MEMBER, occurred_at: AFTER(1) }),
          mid,
        ]);
        const rows = await h.port().listForMember(MEMBER);
        expectPlainRow(rows);
        expect(rows).toEqual([early, mid, late]);
      });

      it('answers an empty list for a member with no taps', async () => {
        await h.seed([tapRow({ user_id: OTHER_MEMBER })]);
        expect(await h.port().listForMember(MEMBER)).toEqual([]);
      });

      it('throws when the store fails', async () => {
        await expect(
          h.brokenPort().listForMember(MEMBER),
        ).rejects.toBeDefined();
      });
    });

    describe('readOfferCountries', () => {
      it("answers the offer's countries as stored, unchecked", async () => {
        await h.seedOffers([
          { offer_id: 4242, source: 'involve', countries_iso: ['TH', 'vn', 7] },
        ]);
        expect(await h.port().readOfferCountries('involve', 4242)).toEqual([
          'TH',
          'vn',
          7,
        ]);
      });

      it('answers null for an offer that is not stored', async () => {
        await h.seedOffers([{ offer_id: 1, countries_iso: ['TH'] }]);
        expect(await h.port().readOfferCountries('involve', 4242)).toBeNull();
      });

      it('answers undefined for an offer stored without countries', async () => {
        await h.seedOffers([{ offer_id: 4242, source: 'involve' }]);
        expect(
          await h.port().readOfferCountries('involve', 4242),
        ).toBeUndefined();
      });

      it("ignores another source's offer with the same id", async () => {
        await h.seedOffers([
          { offer_id: 4242, source: 'sponsor', countries_iso: ['VN'] },
          { offer_id: 4242, source: 'involve', countries_iso: ['TH'] },
        ]);
        expect(await h.port().readOfferCountries('involve', 4242)).toEqual([
          'TH',
        ]);
        expect(await h.port().readOfferCountries('sponsor', 4242)).toEqual([
          'VN',
        ]);
        expect(await h.port().readOfferCountries('gototrack', 4242)).toBeNull();
      });

      it('reads an offer stored without a source as an Involve offer only', async () => {
        await h.seedOffers([{ offer_id: 4343, countries_iso: ['VN'] }]);
        expect(await h.port().readOfferCountries('involve', 4343)).toEqual([
          'VN',
        ]);
        expect(await h.port().readOfferCountries('sponsor', 4343)).toBeNull();
      });

      it('throws when the store fails', async () => {
        await expect(
          h.brokenPort().readOfferCountries('involve', 4242),
        ).rejects.toBeDefined();
      });
    });

    describe('deleteAllForMember', () => {
      it("deletes every row of the member, whatever its retention, and none of another member's", async () => {
        const keep = tapRow({ user_id: OTHER_MEMBER });
        await h.seed([
          tapRow(),
          tapRow({ retention_hold: true, expires_at: undefined }),
          tapRow({
            retention_orders: [{ key: 'k', state: 'open', at: AFTER(20) }],
            expires_at: undefined,
          }),
          keep,
        ]);
        expect(await h.port().deleteAllForMember(MEMBER)).toBe(3);
        expect(await h.stored()).toEqual([keep]);
      });

      it('answers 0 for a member with no rows', async () => {
        await h.seed([tapRow({ user_id: OTHER_MEMBER })]);
        expect(await h.port().deleteAllForMember(MEMBER)).toBe(0);
        expect(await h.stored()).toHaveLength(1);
      });

      it('throws when the store fails', async () => {
        await expect(
          h.brokenPort().deleteAllForMember(MEMBER),
        ).rejects.toBeDefined();
      });
    });
  });
}
