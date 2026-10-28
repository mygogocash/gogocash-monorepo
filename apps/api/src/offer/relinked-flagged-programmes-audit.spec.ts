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
    const summary = summariseRelinkedFlagged({
      flagged: [
        flaggedKiwi,
        { source: 'optimise', offer_id: 9999, cashback_allowed: false },
      ],
      cards: [
        { ...liveCard, _id: 'a1', cashback_allowed: false },
        { ...liveCard, _id: 'a2', disabled: true },
        { ...liveCard, _id: 'a3', status: 'rejected' },
        { ...liveCard, _id: 'a4', provider_offer_id: 120045 },
        { ...liveCard, _id: 'a5', provider_offer_id: 9999 },
        { ...liveCard, _id: 'a6', source: 'manual' },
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
});

describe('runRelinkedFlaggedAudit (#3118 follow-up)', () => {
  it('A5: reads the flagged Involve programmes, then the cards that wrap them', async () => {
    const calls: { name: string; filter: Record<string, unknown> }[] = [];
    const db: ReadOnlyAuditDb = {
      collection: (name) => ({
        find: (filter) => {
          calls.push({ name, filter });
          const text = JSON.stringify(filter);
          const rows = text.includes('cashback_allowed')
            ? [flaggedKiwi]
            : text.includes('provider_offer_id')
              ? [liveCard]
              : [];
          return Object.assign(
            (async function* () {
              yield* rows;
            })(),
            { toArray: async () => rows },
          );
        },
        countDocuments: async () => 0,
      }),
    };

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
          provider_offer_id: { $in: [4635] },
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
