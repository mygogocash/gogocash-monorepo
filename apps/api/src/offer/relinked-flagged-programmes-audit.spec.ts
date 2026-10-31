import {
  formatRelinkedFlaggedReport,
  maskLast4,
  runRelinkedFlaggedAudit,
  summariseRelinkedFlagged,
} from '../../scripts/audit-relinked-flagged-programmes';
import type { ReadOnlyAuditDb } from '../../scripts/read-only-audit-cli';

/*
 * #3118 follow-up (fresh review of #4346): the read-only dry run that lists the
 * live Involve cards relinked in place onto a programme marked "Partner allows
 * cashback: No". Ids are masked to their last 4 characters; nothing is written.
 */

const CARD_ROW = '68bf99fed9667685c1631234';
const PROGRAMME_ROW = '68bf99fed9667685c1637607';
const flaggedKiwi = {
  _id: PROGRAMME_ROW,
  source: 'involve',
  offer_id: 4635,
  offer_name: 'Kiwi',
  cashback_allowed: false,
};
const liveCard = {
  _id: CARD_ROW,
  source: 'involve',
  offer_id: 120045,
  provider_offer_id: 4635,
  offer_name_display: 'Kiwi.com',
  status: 'approved',
};
const TWIN_ROW = '68bf99fed9667685c1635678';
/** #4414: the card's legacy twin row (no `source`): live, and wraps nothing. */
const liveTwin = {
  _id: TWIN_ROW,
  offer_id: 120045,
  offer_name_display: 'Kiwi.com',
  status: 'approved',
};

/*
 * #4414: an `offers` collection that answers each find as Mongo would for the
 * filters the audit sends: `source` with `$in` (null also matches a missing
 * field), `cashback_allowed: false`, `offer_id` or `provider_offer_id` with
 * `$in` (compared by type and value, as Mongo does: the number 4635 never
 * matches the text '4635'), and `provider_offer_id: { $ne: null }` (present
 * and not null). It returns only the projected fields. Any other filter
 * throws, so a changed query fails loudly instead of matching by chance.
 */
function mongoLikeOffers(rows: readonly Record<string, unknown>[]) {
  const calls: { name: string; filter: Record<string, unknown> }[] = [];
  const matches = (
    row: Record<string, unknown>,
    filter: Record<string, unknown>,
  ): boolean =>
    Object.entries(filter).every(([key, expected]) => {
      const op = (expected ?? {}) as { $in?: unknown[]; $ne?: unknown };
      if (key === 'source' && Array.isArray(op.$in)) {
        return op.$in.includes(row.source ?? null);
      }
      if (key === 'cashback_allowed' && expected === false) {
        return row.cashback_allowed === false;
      }
      if (
        (key === 'offer_id' || key === 'provider_offer_id') &&
        Array.isArray(op.$in)
      ) {
        return op.$in.includes(row[key]);
      }
      if (
        key === 'provider_offer_id' &&
        typeof expected === 'object' &&
        expected !== null &&
        '$ne' in expected &&
        op.$ne === null
      ) {
        return row[key] !== undefined && row[key] !== null;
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

describe('summariseRelinkedFlagged (#3118 follow-up)', () => {
  it('A1: lists a live relinked card under masked ids and both names', () => {
    expect(
      summariseRelinkedFlagged({ flagged: [flaggedKiwi], cards: [liveCard] }),
    ).toEqual({
      flagged_programmes: 1,
      live: [
        {
          row: '...1234',
          offer_id: '...0045',
          programme_id: '4635',
          name: 'Kiwi.com',
          programme_name: 'Kiwi',
        },
      ],
      hidden: 0,
    });
  });

  it('A2: the report and the summary print masked ids only', () => {
    const summary = summariseRelinkedFlagged({
      flagged: [flaggedKiwi],
      cards: [liveCard],
    });
    const report = formatRelinkedFlaggedReport(summary);

    expect(report).toContain('...1234');
    expect(report).toContain('...0045');
    expect(report).toContain('Kiwi.com');
    expect(report).toContain('Kiwi');
    for (const text of [report, JSON.stringify(summary)]) {
      expect(text).not.toContain(CARD_ROW);
      expect(text).not.toContain(PROGRAMME_ROW);
      expect(text).not.toContain('120045');
    }
  });

  it('A3: counts the hidden cards (flagged, Live off, rejected) and skips the rest', () => {
    // #4414: one card per row. An Involve card has at most one row per source,
    // and the audit groups rows by card.
    const summary = summariseRelinkedFlagged({
      flagged: [
        flaggedKiwi,
        { source: 'optimise', offer_id: 9999, cashback_allowed: false },
      ],
      cards: [
        { ...liveCard, _id: 'a1', offer_id: 120041, cashback_allowed: false },
        { ...liveCard, _id: 'a2', offer_id: 120042, disabled: true },
        { ...liveCard, _id: 'a3', offer_id: 120043, status: 'rejected' },
        { ...liveCard, _id: 'a4', offer_id: 120044, provider_offer_id: 120044 },
        { ...liveCard, _id: 'a5', offer_id: 120046, provider_offer_id: 9999 },
        { ...liveCard, _id: 'a6', offer_id: 120047, source: 'manual' },
      ],
    });

    expect(summary).toEqual({ flagged_programmes: 1, live: [], hidden: 3 });
  });

  it('A4: a card and a flagged programme row with no source both count', () => {
    const summary = summariseRelinkedFlagged({
      flagged: [{ ...flaggedKiwi, source: undefined }],
      cards: [{ ...liveCard, source: undefined }],
    });

    expect(summary.live).toHaveLength(1);
  });

  it('A7: a card is live when any of its Involve rows is live, though the row that wraps the programme is hidden (#4414)', () => {
    expect(
      summariseRelinkedFlagged({
        flagged: [flaggedKiwi],
        cards: [{ ...liveCard, disabled: true }, liveTwin],
      }),
    ).toEqual({
      flagged_programmes: 1,
      live: [
        {
          row: '...5678',
          offer_id: '...0045',
          programme_id: '4635',
          name: 'Kiwi.com',
          programme_name: 'Kiwi',
        },
      ],
      hidden: 0,
    });
  });

  it('A10: counts a card once as hidden when none of its rows is live (#4414)', () => {
    expect(
      summariseRelinkedFlagged({
        flagged: [flaggedKiwi],
        cards: [
          { ...liveCard, disabled: true },
          { ...liveCard, _id: TWIN_ROW, source: undefined, status: 'rejected' },
        ],
      }),
    ).toEqual({ flagged_programmes: 1, live: [], hidden: 1 });
  });

  it('A11: lists every live row of a card, each on its own report line, as the mint can load any of them (#4414)', () => {
    const summary = summariseRelinkedFlagged({
      flagged: [flaggedKiwi],
      cards: [liveCard, liveTwin],
    });

    expect(summary).toEqual({
      flagged_programmes: 1,
      live: [
        {
          row: '...1234',
          offer_id: '...0045',
          programme_id: '4635',
          name: 'Kiwi.com',
          programme_name: 'Kiwi',
        },
        {
          row: '...5678',
          offer_id: '...0045',
          programme_id: '4635',
          name: 'Kiwi.com',
          programme_name: 'Kiwi',
        },
      ],
      hidden: 0,
    });
    const report = formatRelinkedFlaggedReport(summary);
    expect(report).toContain(
      '    row ...1234 card ...0045 Kiwi.com -> programme 4635 Kiwi',
    );
    expect(report).toContain(
      '    row ...5678 card ...0045 Kiwi.com -> programme 4635 Kiwi',
    );
  });

  it('A13: sorts same-name live rows by masked row id, whatever order they are fed (#4414 review N1)', () => {
    // A11 feeds liveCard then liveTwin, which already matches name-then-row
    // sort. Feeding the later id first is the mutant that dropping the row
    // tiebreak would keep as insertion order.
    const summary = summariseRelinkedFlagged({
      flagged: [flaggedKiwi],
      cards: [liveTwin, liveCard],
    });

    expect(summary.live.map((row) => row.row)).toEqual(['...1234', '...5678']);
  });

  it('A12: names the lowest flagged programme a card wraps, whatever order its rows come in (#4414)', () => {
    const flaggedOlder = {
      ...flaggedKiwi,
      _id: '68bf99fed9667685c1633337',
      offer_id: 3337,
      offer_name: 'Kiwi (old)',
    };
    // The card's live row wraps 4635 and its hidden twin wraps 3337.
    const hiddenTwin = { ...liveTwin, provider_offer_id: 3337, disabled: true };
    for (const cards of [
      [liveCard, hiddenTwin],
      [hiddenTwin, liveCard],
    ]) {
      expect(
        summariseRelinkedFlagged({
          flagged: [flaggedKiwi, flaggedOlder],
          cards,
        }),
      ).toEqual({
        flagged_programmes: 2,
        live: [
          {
            row: '...1234',
            offer_id: '...0045',
            programme_id: '3337',
            name: 'Kiwi.com',
            programme_name: 'Kiwi (old)',
          },
        ],
        hidden: 0,
      });
    }
  });
});

describe('runRelinkedFlaggedAudit (#3118 follow-up)', () => {
  it('A5: reads the flagged Involve programmes, then every Involve row that stores a wrapped programme, then every Involve row of the cards that wrap a flagged one (#4414)', async () => {
    const { db, calls } = mongoLikeOffers([flaggedKiwi, liveCard]);

    const summary = await runRelinkedFlaggedAudit(db);

    expect(summary.live).toHaveLength(1);
    expect(calls).toEqual([
      {
        name: 'offers',
        filter: {
          source: { $in: ['involve', null] },
          cashback_allowed: false,
        },
      },
      {
        name: 'offers',
        filter: {
          source: { $in: ['involve', null] },
          provider_offer_id: { $ne: null },
        },
      },
      {
        name: 'offers',
        filter: {
          source: { $in: ['involve', null] },
          offer_id: { $in: [120045] },
        },
      },
    ]);
  });

  it('A5b: makes one read and reports nothing when no programme is flagged', async () => {
    const calls: string[] = [];
    const db: ReadOnlyAuditDb = {
      collection: () => ({
        find: () => {
          calls.push('find');
          return Object.assign(
            (async function* () {
              yield* [];
            })(),
            { toArray: async () => [] },
          );
        },
        countDocuments: async () => 0,
      }),
    };

    await expect(runRelinkedFlaggedAudit(db)).resolves.toEqual({
      flagged_programmes: 0,
      live: [],
      hidden: 0,
    });
    expect(calls).toHaveLength(1);
  });

  it("A8: lists a card whose provider_offer_id is the text '4635', which the mint reads as 4635 (#4414)", async () => {
    const { db } = mongoLikeOffers([
      flaggedKiwi,
      { ...liveCard, provider_offer_id: '4635' },
    ]);

    const summary = await runRelinkedFlaggedAudit(db);

    expect(summary.live).toEqual([
      expect.objectContaining({
        row: '...1234',
        offer_id: '...0045',
        programme_id: '4635',
      }),
    ]);
  });

  it('A9: lists a card as live by its live twin row when the row that wraps the programme is hidden, as the mint loads any live row (#4414)', async () => {
    const { db } = mongoLikeOffers([
      flaggedKiwi,
      { ...liveCard, disabled: true },
      liveTwin,
    ]);

    await expect(runRelinkedFlaggedAudit(db)).resolves.toEqual({
      flagged_programmes: 1,
      live: [
        {
          row: '...5678',
          offer_id: '...0045',
          programme_id: '4635',
          name: 'Kiwi.com',
          programme_name: 'Kiwi',
        },
      ],
      hidden: 0,
    });
  });
});

describe('maskLast4 (#3118 follow-up)', () => {
  it('A6: shows the last 4 characters of a longer id, and the whole of a short one', () => {
    expect(maskLast4(CARD_ROW)).toBe('...1234');
    expect(maskLast4(120045)).toBe('...0045');
    expect(maskLast4('4635')).toBe('4635');
    expect(maskLast4(4635)).toBe('4635');
    expect(maskLast4(undefined)).toBe('');
  });
});
