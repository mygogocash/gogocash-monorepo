import { Types } from 'mongoose';

import { runUnattributedClickMatch } from '../../scripts/match-unattributed-clicks';
import type { ReadOnlyAuditDb } from '../../scripts/read-only-audit-cli';
import { XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';
import {
  parseClickReport,
  XTRA_CLICK_READ_LIMIT,
  xtraClickQuery,
} from './unattributed-click-match';

type Row = Record<string, unknown>;

/** Only the operators the script may send; anything else throws. */
function fieldMatches(value: unknown, condition: unknown): boolean {
  if (condition instanceof Types.ObjectId) {
    return value instanceof Types.ObjectId && value.equals(condition);
  }
  if (condition instanceof Date) {
    throw new Error('fake db: date equality is not used');
  }
  if (condition === null || typeof condition !== 'object') {
    return value === condition;
  }
  return Object.entries(condition as Row).every(([op, operand]) => {
    if (op === '$in') {
      return (operand as unknown[]).some((item) =>
        item === null ? value === undefined || value === null : value === item,
      );
    }
    if (op === '$elemMatch') {
      const range = operand as Row;
      if (Object.keys(range).sort().join(',') !== '$gte,$lte') {
        throw new Error('fake db: $elemMatch takes $gte and $lte only');
      }
      const from = (range.$gte as Date).getTime();
      const to = (range.$lte as Date).getTime();
      return (
        Array.isArray(value) &&
        value.some(
          (item) =>
            item instanceof Date &&
            item.getTime() >= from &&
            item.getTime() <= to,
        )
      );
    }
    throw new Error(`fake db: unsupported operator ${op}`);
  });
}

/** An inclusion projection, dotted one level deep, as MongoDB applies it. */
function project(row: Row, projection: Record<string, 1 | 0>): Row {
  const out: Row = {};
  for (const [path, keep] of Object.entries(projection)) {
    if (keep !== 1) continue;
    const [head, tail] = path.split('.');
    const value = row[head];
    if (tail === undefined) {
      if (value !== undefined) out[head] = value;
    } else if (
      value &&
      typeof value === 'object' &&
      (value as Row)[tail] !== undefined
    ) {
      out[head] = {
        ...((out[head] as Row) ?? {}),
        [tail]: (value as Row)[tail],
      };
    }
  }
  if (projection._id !== 0 && row._id !== undefined) out._id = row._id;
  return out;
}

function fakeDb(collections: Record<string, Row[]>) {
  const reads: { name: string; filter: Row; limit?: number }[] = [];
  const db: ReadOnlyAuditDb = {
    collection: (name) => ({
      find: (filter, projection, options = {}) => {
        reads.push({ name, filter, limit: options.limit });
        const found = (collections[name] ?? [])
          .filter((row) =>
            Object.entries(filter).every(([key, condition]) =>
              fieldMatches(row[key], condition),
            ),
          )
          .slice(0, options.limit ?? Number.MAX_SAFE_INTEGER)
          .map((row) => project(row, projection));
        return {
          toArray: () => Promise.resolve(found),
          [Symbol.asyncIterator]: async function* () {
            yield* found;
          },
        };
      },
      countDocuments: () => Promise.reject(new Error('fake db: no counts')),
    }),
  };
  return { db, reads };
}

const HELD_OFFER = 5031;
const TAG_OFFER = 4445;
const MEMBER_A = 'a'.repeat(24);
const MEMBER_B = 'b'.repeat(24);
const CLICK = new Date('2026-07-28T06:03:12.000Z');
const at = (seconds: number) => new Date(CLICK.getTime() + seconds * 1000);
const hex = (value: number) => value.toString(16).padStart(24, '0');

const held = (conversionId: number, overrides: Row = {}): Row => ({
  conversion_id: conversionId,
  source: 'involve',
  conversion_status: 'quarantined',
  flag_reason: 'unattributed_manual_link',
  offer_id: HELD_OFFER,
  raw: { original_conversion_status: 'approved' },
  adv_sub1: `order-${conversionId}`,
  customer_email: 'buyer@example.com',
  ...overrides,
});

const xtraClick = (member: string, seconds: number[]): Row => ({
  source: XTRA_CLICK_SOURCE,
  user_id: new Types.ObjectId(member),
  offer_id: HELD_OFFER,
  merchant_id: 1,
  deeplink: 'https://invol.co/xtra-shop-link',
  click_date: seconds.map((value) => at(value)),
});

/**
 * Tagged orders whose member's own click record sits `gapSeconds` from the
 * report's click time. With `oneMember`, every order is the same member.
 */
function tagged(count: number, gapSeconds: number, oneMember = false) {
  const conversions: Row[] = [];
  const clicks: Row[] = [];
  const lines: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const member = hex(oneMember ? 256 : 256 + index);
    conversions.push({
      conversion_id: 900 + index,
      source: 'involve',
      conversion_status: 'approved',
      user_id: new Types.ObjectId(member),
      offer_id: TAG_OFFER,
      raw: { original_conversion_status: 'approved' },
    });
    clicks.push({
      source: 'involve',
      user_id: new Types.ObjectId(member),
      offer_id: TAG_OFFER,
      merchant_id: 2,
      click_date: [at(gapSeconds)],
    });
    lines.push(`${900 + index},${CLICK.toISOString()},Android`);
  }
  return { conversions, clicks, lines };
}

/** A member who taps every 10 seconds, from 14 hours before the click to 14 after. */
const HALF_SPAN_MS = (14 * 3600 + 10) * 1000;
const TAPS = Array.from(
  { length: (2 * HALF_SPAN_MS) / 10_000 + 1 },
  (_, index) => new Date(CLICK.getTime() - HALF_SPAN_MS + index * 10_000),
);

async function run(lines: string[], conversions: Row[], deeplinks: Row[]) {
  const { db, reads } = fakeDb({ conversions, deeplinks });
  const output = await runUnattributedClickMatch(
    db,
    parseClickReport(['conversion_id,click_time,device', ...lines].join('\n')),
  );
  const results = output.results as Row[];
  return {
    output,
    text: JSON.stringify(output),
    reads,
    result: (conversionId: string) =>
      results.find((row) => row.conversion_id === conversionId),
  };
}

const HELD_LINE = `101,${CLICK.toISOString()},iOS`;
const EVIDENCE_101 = {
  conversion_id: '101',
  offer_id: HELD_OFFER,
  partner_status: 'approved',
  order_refs: ['order-101'],
  click_time: '2026-07-28T06:03:12.000Z',
  partner_device: 'iOS',
};

describe('runUnattributedClickMatch (#3108 review)', () => {
  it('given fewer than five tagged orders agree with our clock > then every held order is uncalibrated and no member id is printed', async () => {
    const calibration = tagged(4, -2);
    const { output, text, reads, result } = await run(
      [HELD_LINE, ...calibration.lines],
      [held(101), ...calibration.conversions],
      [xtraClick(MEMBER_A, [30]), ...calibration.clicks],
    );

    expect(result('101')).toEqual({ ...EVIDENCE_101, outcome: 'uncalibrated' });
    expect(output.calibration).toMatchObject({
      gap: 'our click record minus the partner click time, in seconds',
      tagged_orders: 4,
      with_click_record: 4,
      within_10_seconds: 4,
      median_gap_seconds: -2,
      calibrated: false,
    });
    expect((output.calibration as Row).rule).toContain(
      'at least 5 tagged orders',
    );
    expect((output.calibration as Row).reason).toBe('members_below_minimum');
    expect((output.calibration as Row).detail).toContain(
      'This report has 4 members within 10 seconds (4 of 4 tagged orders) and a median gap of -2 seconds.',
    );
    expect(output.summary).toEqual({
      uncalibrated: 1,
      'not_eligible:not_held_untagged': 4,
    });
    expect(text).not.toContain(MEMBER_A);
    expect(
      reads.filter((read) => read.filter.source === XTRA_CLICK_SOURCE),
    ).toEqual([]);
  });

  it('given five tagged orders agree with our clock > then the one member who clicked the programme is printed with the evidence and the PostHog step', async () => {
    const calibration = tagged(5, -2);
    const { output, text, reads, result } = await run(
      [HELD_LINE, ...calibration.lines],
      [held(101), ...calibration.conversions],
      [
        xtraClick(MEMBER_A, [-40, -3600]),
        xtraClick(MEMBER_B, [600]),
        ...calibration.clicks,
      ],
    );

    expect(Object.keys(output)[0]).toBe('before_any_attach');
    expect(output.before_any_attach).toContain('PostHog');
    expect(output.same_programme).toContain('programme');
    expect((output.calibration as Row).calibrated).toBe(true);
    expect(result('101')).toEqual({
      ...EVIDENCE_101,
      outcome: 'matched',
      user_id: MEMBER_A,
      seconds_apart: 40,
      signed_seconds: -40,
      other_members_within_15m: 1,
      other_clicks_within_15m: 1,
    });
    expect(output.summary).toEqual({
      matched: 1,
      'not_eligible:not_held_untagged': 5,
    });
    const query = xtraClickQuery(HELD_OFFER, [CLICK]);
    expect(
      reads.filter((read) => read.filter.source === XTRA_CLICK_SOURCE),
    ).toEqual([
      { name: 'deeplinks', filter: query.filter, limit: query.limit },
    ]);
    expect(text).not.toContain(MEMBER_B);
    expect(text).not.toContain(hex(256));
    expect(text).not.toContain('invol.co');
    expect(text).not.toContain('buyer@example.com');
  });

  it('given a second member clicked just before the earliest order > then the read covers that click and no member is picked', async () => {
    const calibration = tagged(5, -2);
    const { result } = await run(
      [HELD_LINE, `102,${at(3600).toISOString()},iOS`, ...calibration.lines],
      [held(101), held(102), ...calibration.conversions],
      [
        xtraClick(MEMBER_A, [10]),
        xtraClick(MEMBER_B, [-100]),
        ...calibration.clicks,
      ],
    );

    expect(result('101')).toEqual({
      ...EVIDENCE_101,
      outcome: 'ambiguous',
      members: 2,
    });
    expect(result('102')).toMatchObject({
      conversion_id: '102',
      outcome: 'no_click',
    });
  });

  it('given a conversion id stored twice > then that order is not matched', async () => {
    const calibration = tagged(5, -2);
    const { result } = await run(
      [HELD_LINE, ...calibration.lines],
      [
        held(101),
        held(101, { source: 'optimise' }),
        ...calibration.conversions,
      ],
      [xtraClick(MEMBER_A, [30]), ...calibration.clicks],
    );

    expect(result('101')).toEqual({
      conversion_id: '101',
      outcome: 'not_eligible',
      reason: 'ambiguous_conversion_id',
    });
  });

  it('given more Xtra click records than the read takes > then every order on that programme is refused, never matched', async () => {
    const calibration = tagged(5, -2);
    const crowd = Array.from(
      { length: XTRA_CLICK_READ_LIMIT + 1 },
      (_, index) => xtraClick(hex(4096 + index), [600]),
    );
    const { result } = await run(
      [HELD_LINE, ...calibration.lines],
      [held(101), ...calibration.conversions],
      [xtraClick(MEMBER_A, [30]), ...crowd, ...calibration.clicks],
    );

    expect(result('101')).toEqual({
      ...EVIDENCE_101,
      outcome: 'refused',
      reason: 'too_many_click_records',
    });
  });

  it('given five tagged orders all from one member agree with our clock > then the report is uncalibrated, and no member id is printed', async () => {
    const calibration = tagged(5, -2, true);
    const { output, text, result } = await run(
      [HELD_LINE, ...calibration.lines],
      [held(101), ...calibration.conversions],
      [xtraClick(MEMBER_A, [30]), ...calibration.clicks],
    );

    expect(result('101')).toEqual({ ...EVIDENCE_101, outcome: 'uncalibrated' });
    expect(output.calibration).toMatchObject({
      calibrated: false,
      reason: 'members_below_minimum',
      within_10_seconds: 5,
      members_within_10_seconds: 1,
    });
    expect(text).not.toContain(hex(256));
  });

  it('given five members who each tap every 10 seconds, so every whole-hour shift agrees as well as no shift > then the report is uncalibrated as hour_shift_ambiguous, and no member id is printed', async () => {
    // A wrong +1 hour offset looks the same as the right one to a member who
    // taps all the time, so the shifted times agree as well as the report's.
    const calibration = tagged(5, -2);
    const crowd = calibration.clicks.map((click) => ({
      ...click,
      click_date: TAPS,
    }));
    const { output, text, result } = await run(
      [HELD_LINE, ...calibration.lines],
      [held(101), ...calibration.conversions],
      [xtraClick(MEMBER_A, [30]), ...crowd],
    );

    expect(result('101')).toEqual({ ...EVIDENCE_101, outcome: 'uncalibrated' });
    expect(output.calibration).toMatchObject({
      calibrated: false,
      reason: 'hour_shift_ambiguous',
      members_within_10_seconds: 5,
    });
    for (let index = 0; index < 5; index += 1) {
      expect(text).not.toContain(hex(256 + index));
    }
  });

  it('given the PostHog check before an attach > then it names an event the click window has, and no field that shipped after the clicks', async () => {
    const { output } = await run([HELD_LINE], [held(101)], []);

    expect(output.before_any_attach).toContain('cashback_activation_started');
    expect(output.before_any_attach).toContain('shop_detail_xtra');
    expect(output.before_any_attach).not.toContain('affiliate_link_opened');
    expect(output.before_any_attach).not.toContain('inventory_kind');
  });
});
