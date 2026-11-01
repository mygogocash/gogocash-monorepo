import {
  LEGACY_PARTNER_HIDDEN_FILTER,
  classifyLegacyHiddenReason,
  formatLegacyPartnerHiddenReport,
  isLegacyPartnerHiddenReason,
  runLegacyPartnerHiddenAudit,
  summariseLegacyPartnerHidden,
} from '../../scripts/audit-legacy-partner-hidden';
import type { ReadOnlyAuditDb } from '../../scripts/read-only-audit-cli';
import { PARTNER_HIDDEN_REASONS } from './schemas/offer.schema';

/*
 * #3112 follow-up (from #3837): the read-only report of programmes that are
 * partner-unavailable with no usable saved hide reason. Those rows never
 * auto-return; Tracking liveness Unhide is the manual path.
 */

const ROW_LEGACY = '68bf99fed9667685c163aaaa';
const ROW_SAVED = '68bf99fed9667685c163bbbb';
const ROW_UNKNOWN = '68bf99fed9667685c163cccc';
const ROW_DISABLED = '68bf99fed9667685c163dddd';

const legacyInvolve = {
  _id: ROW_LEGACY,
  source: 'involve',
  offer_id: 1201,
  offer_name: 'Shopee CPS',
  offer_name_display: 'Shopee',
  partner_availability: 'unavailable',
  partner_hidden_reason: null,
  status: 'approved',
  disabled: false,
  cashback_allowed: true,
};

const savedOptimise = {
  _id: ROW_SAVED,
  source: 'optimise',
  offer_id: 88,
  offer_name: 'Saved Hide',
  partner_availability: 'unavailable',
  partner_hidden_reason: 'partner_dropped',
  partner_hidden_at: new Date('2026-10-28T05:00:00.000Z'),
  partner_hidden_was_live: true,
  status: 'approved',
  disabled: false,
  cashback_allowed: true,
};

const unknownReason = {
  _id: ROW_UNKNOWN,
  source: 'involve',
  offer_id: 1202,
  offer_name: 'Odd Reason',
  partner_availability: 'unavailable',
  partner_hidden_reason: 'admin_manual',
  status: 'approved',
  disabled: false,
  cashback_allowed: null,
};

const disabledLegacy = {
  _id: ROW_DISABLED,
  // legacy Involve: no source field
  offer_id: 1203,
  offer_name: 'Off Brand',
  partner_availability: 'unavailable',
  // missing partner_hidden_reason
  status: 'approved',
  disabled: true,
  cashback_allowed: false,
};

function mongoLikeOffers(rows: readonly Record<string, unknown>[]) {
  const calls: { name: string; filter: Record<string, unknown> }[] = [];
  const matches = (
    row: Record<string, unknown>,
    filter: Record<string, unknown>,
  ): boolean =>
    Object.entries(filter).every(([key, expected]) => {
      if (key === 'partner_availability' && expected === 'unavailable') {
        return row.partner_availability === 'unavailable';
      }
      throw new Error(`mongoLikeOffers: unsupported filter on "${key}"`);
    });
  const db: ReadOnlyAuditDb = {
    collection: (name) => ({
      find: (filter, projection) => {
        calls.push({ name, filter });
        const found = rows
          .filter((row) => matches(row, filter))
          .map((row) =>
            Object.fromEntries(
              Object.entries(row).filter(
                ([key]) => key === '_id' || projection[key] === 1,
              ),
            ),
          );
        return Object.assign(
          (async function* () {
            yield* found;
          })(),
          { toArray: async () => found },
        );
      },
      countDocuments: async () => 0,
    }),
  };
  return { db, calls };
}

describe('isLegacyPartnerHiddenReason (#3112)', () => {
  it.each([
    [undefined, true],
    [null, true],
    ['', true],
    ['   ', true],
    ['partner_dropped', false],
    ['link_paused', false],
    ['mint_failures', false],
    ['admin_manual', true],
    [42, true],
  ])('%j -> %s', (reason, expected) => {
    expect(isLegacyPartnerHiddenReason(reason)).toBe(expected);
  });

  it('treats every PARTNER_HIDDEN_REASONS value as saved', () => {
    for (const reason of PARTNER_HIDDEN_REASONS) {
      expect(isLegacyPartnerHiddenReason(reason)).toBe(false);
    }
  });
});

describe('classifyLegacyHiddenReason (#3112)', () => {
  it('maps missing / null / blank to no_reason', () => {
    expect(classifyLegacyHiddenReason(null)).toEqual({
      kind: 'no_reason',
      stored_reason: null,
    });
    expect(classifyLegacyHiddenReason('')).toEqual({
      kind: 'no_reason',
      stored_reason: null,
    });
    expect(classifyLegacyHiddenReason('  ')).toEqual({
      kind: 'no_reason',
      stored_reason: null,
    });
  });

  it('maps an unexpected string to unknown_reason with the stored text', () => {
    expect(classifyLegacyHiddenReason('admin_manual')).toEqual({
      kind: 'unknown_reason',
      stored_reason: 'admin_manual',
    });
  });
});

describe('summariseLegacyPartnerHidden (#3112)', () => {
  it('lists no-reason and unknown-reason rows, and counts saved-reason hides', () => {
    const summary = summariseLegacyPartnerHidden({
      unavailable: [
        legacyInvolve,
        savedOptimise,
        unknownReason,
        disabledLegacy,
        { offer_id: 1, partner_availability: 'available' },
      ],
    });

    expect(summary.unavailable_total).toBe(4);
    expect(summary.with_saved_reason).toBe(1);
    expect(summary.by_source).toEqual({ involve: 3, optimise: 1 });
    expect(summary.legacy).toEqual([
      {
        row: '...63cccc',
        source: 'involve',
        offer_id: '1202',
        name: 'Odd Reason',
        kind: 'unknown_reason',
        stored_reason: 'admin_manual',
        otherwise_live: true,
        cashback_allowed: 'unanswered',
        was_live_mark: 'absent',
        hidden_at: null,
      },
      {
        row: '...63dddd',
        source: 'involve',
        offer_id: '1203',
        name: 'Off Brand',
        kind: 'no_reason',
        stored_reason: null,
        otherwise_live: false,
        cashback_allowed: 'no',
        was_live_mark: 'absent',
        hidden_at: null,
      },
      {
        row: '...63aaaa',
        source: 'involve',
        offer_id: '1201',
        name: 'Shopee',
        kind: 'no_reason',
        stored_reason: null,
        otherwise_live: true,
        cashback_allowed: 'yes',
        was_live_mark: 'absent',
        hidden_at: null,
      },
    ]);
  });

  it('treats pending_review and rejected as not otherwise live', () => {
    const summary = summariseLegacyPartnerHidden({
      unavailable: [
        {
          ...legacyInvolve,
          _id: '68bf99fed9667685c163eeee',
          status: 'pending_review',
        },
        {
          ...legacyInvolve,
          _id: '68bf99fed9667685c163ffff',
          offer_id: 1209,
          status: 'rejected',
        },
      ],
    });
    expect(summary.legacy.every((row) => row.otherwise_live === false)).toBe(
      true,
    );
  });

  it('masks Mongo ids in the text report and keeps catalogue offer ids', () => {
    const summary = summariseLegacyPartnerHidden({
      unavailable: [legacyInvolve],
    });
    const report = formatLegacyPartnerHiddenReport(summary);
    expect(report).toContain('involve:1201 Shopee');
    expect(report).toContain('...63aaaa');
    expect(report).toContain('otherwise_live=yes');
    expect(report).toContain('Tracking liveness');
    expect(report).not.toContain(ROW_LEGACY);
    expect(report).toContain('Legacy / no usable reason (listed below): 1');
  });

  it('prints a clean empty report when every hide has a saved reason', () => {
    const summary = summariseLegacyPartnerHidden({
      unavailable: [savedOptimise],
    });
    const report = formatLegacyPartnerHiddenReport(summary);
    expect(summary.legacy).toEqual([]);
    expect(report).toContain(
      'None. Every unavailable programme has a saved reason.',
    );
    expect(report).toContain(
      'With a saved hide reason (auto-return can see them): 1',
    );
  });
});

describe('LEGACY_PARTNER_HIDDEN_FILTER (#3112)', () => {
  it('selects unavailable rows and refuses every saved reason via $nin', () => {
    expect(LEGACY_PARTNER_HIDDEN_FILTER.partner_availability).toBe(
      'unavailable',
    );
    const nin = (
      LEGACY_PARTNER_HIDDEN_FILTER.$or.find(
        (clause) =>
          clause.partner_hidden_reason &&
          typeof clause.partner_hidden_reason === 'object' &&
          '$nin' in clause.partner_hidden_reason,
      ) as { partner_hidden_reason: { $nin: string[] } } | undefined
    )?.partner_hidden_reason.$nin;
    expect(nin).toEqual([...PARTNER_HIDDEN_REASONS]);
  });
});

describe('runLegacyPartnerHiddenAudit (#3112)', () => {
  it('reads every unavailable offer once and summarises legacy rows', async () => {
    const { db, calls } = mongoLikeOffers([
      legacyInvolve,
      savedOptimise,
      unknownReason,
      { offer_id: 9, partner_availability: 'available', source: 'involve' },
    ]);

    const summary = await runLegacyPartnerHiddenAudit(db);

    expect(calls).toEqual([
      { name: 'offers', filter: { partner_availability: 'unavailable' } },
    ]);
    expect(summary.unavailable_total).toBe(3);
    expect(summary.with_saved_reason).toBe(1);
    expect(summary.legacy).toHaveLength(2);
    expect(summary.legacy.map((row) => row.offer_id).sort()).toEqual([
      '1201',
      '1202',
    ]);
  });
});
