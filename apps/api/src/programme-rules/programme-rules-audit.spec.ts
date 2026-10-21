import {
  formatProgrammeRulesAudit,
  runProgrammeRulesAudit,
} from '../../scripts/audit-programme-rules';
import type { ReadOnlyAuditDb } from '../../scripts/read-only-audit-cli';
import { ACTIVE_OFFER_FILTER } from '../offer/active-offer-filter';

/*
 * #3130 slice D: the read-only list of live programmes whose rules or partner
 * terms prohibit cashback. The gate never takes a live programme offline; this
 * is where a person sees them. The five #3118 programmes are the expected hits
 * when their stored Involve text names cashback or loyalty as prohibited.
 */

const PROHIBITED = [
  'Prohibited Promotion Methods:',
  'Cashback',
  'Incentivised traffic / Loyalty',
].join('\n');
const LOYALTY_ONLY =
  'Prohibited Promotion Methods:\nIncentivised traffic / Loyalty';

function fakeDb(
  offers: Record<string, unknown>[],
  rules: Record<string, unknown>[] = [],
) {
  const calls: Array<{ name: string; filter: Record<string, unknown> }> = [];
  const db: ReadOnlyAuditDb = {
    collection: (name) => ({
      find: (filter) => {
        calls.push({ name, filter });
        const rows =
          name === 'offers'
            ? offers
            : rules.filter(
                (row) =>
                  row.source === filter.source &&
                  row.kind === filter.kind &&
                  (
                    (filter.programme_id as { $in: unknown[] }).$in ?? []
                  ).includes(row.programme_id),
              );
        return {
          toArray: () => Promise.resolve(rows),
          [Symbol.asyncIterator]: async function* () {
            yield* rows;
          },
        };
      },
      countDocuments: () => Promise.resolve(0),
    }),
  };
  return { db, calls };
}

describe('audit:programme-rules (#3130 slice D)', () => {
  it('lists the #3118 programmes first from their stored text, and counts the baseline it would write', async () => {
    const { db, calls } = fakeDb(
      [
        {
          _id: 'a1',
          offer_id: 4648,
          offer_name: 'Lazada TH',
          description: PROHIBITED,
          countries_iso: ['TH'],
        },
        {
          _id: 'a2',
          source: 'involve',
          offer_id: 1732,
          offer_name: 'KTC Credit Card',
          partner_description: PROHIBITED,
        },
        {
          _id: 'a3',
          source: 'involve',
          offer_id: 4635,
          offer_name: 'Kiwi',
          description: LOYALTY_ONLY,
        },
        {
          _id: 'a4',
          source: 'involve',
          offer_id: 9001,
          offer_name: 'Agoda',
          description: 'Allowed: Social media',
        },
        {
          _id: 'a5',
          source: 'manual',
          offer_id: 77,
          offer_name: 'Manual link',
        },
      ],
      [
        {
          source: 'involve',
          programme_id: '9001',
          kind: 'operator',
          sequence: 1,
          cashback: 'allowed',
          checked_on: new Date('2026-10-15T00:00:00Z'),
          recorded_at: new Date('2026-10-15T03:00:00Z'),
        },
      ],
    );

    const audit = await runProgrammeRulesAudit(
      db,
      new Date('2026-10-21T00:00:00Z'),
    );

    expect(calls[0]).toEqual({
      name: 'offers',
      filter: { ...ACTIVE_OFFER_FILTER },
    });
    expect(audit.counts).toEqual({
      live: 5,
      prohibits_cashback: 3,
      no_rules: 4,
      terms_changed: 1,
      recheck_due: 0,
    });
    expect(audit.rows.slice(0, 3).map((row) => row.name)).toEqual([
      'Kiwi',
      'KTC Credit Card',
      'Lazada TH',
    ]);
    expect(audit.would_backfill_terms).toBe(4);

    const text = formatProgrammeRulesAudit(audit);
    expect(text).toContain('Rules or partner terms prohibit cashback');
    expect(text).toContain(
      'involve:4648  Lazada TH  [TH]  rules=none  terms=prohibited (stored text)',
    );
    expect(text).toContain('Nothing was written');
  });

  it('reads only offers and programme_rules', async () => {
    const { db, calls } = fakeDb([
      { _id: 'a1', source: 'involve', offer_id: 1, description: PROHIBITED },
    ]);
    await runProgrammeRulesAudit(db);
    expect([...new Set(calls.map((call) => call.name))].sort()).toEqual([
      'offers',
      'programme_rules',
    ]);
  });
});
