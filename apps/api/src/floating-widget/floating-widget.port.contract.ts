import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { StoredFloatingWidgetRow } from './floating-widget.mapping';
import type { FloatingWidgetPort } from './floating-widget.port';

/**
 * The contract every `FloatingWidgetPort` adapter keeps (#6395 Part 4). The
 * MongoDB adapter runs it now; the Postgres adapter runs the same suite, so
 * the two cannot drift.
 */
export interface FloatingWidgetContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): FloatingWidgetPort;
  /** The transaction port of the same database. */
  transactions(): TransactionPort;
  /** Empties the store and the audit trail. */
  reset(): Promise<void>;
  /**
   * Every stored set, read outside the port, without store-only fields (for
   * MongoDB, `_id`, `__v` and the schema's timestamps).
   */
  stored(): Promise<Array<Record<string, unknown>>>;
  /**
   * Writes one admin activity row for this market inside `tx`, the way
   * `FloatingWidgetService.replaceSet` writes its audit row.
   */
  appendAudit(tx: TransactionToken, market: string): Promise<void>;
  /** The markets of the committed admin activity rows. */
  auditedMarkets(): Promise<string[]>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): FloatingWidgetPort;
}

const STARTS = new Date('2026-11-14T17:00:00.000Z');
const ENDS = new Date('2026-11-15T17:00:00.000Z');

function widget(
  overrides: Partial<Record<keyof StoredFloatingWidgetRow, unknown>> = {},
): StoredFloatingWidgetRow {
  return {
    widget_id: 'fw-a',
    enabled: true,
    priority: 10,
    label: 'Daily quest',
    image_static_url: 'https://media.gogocash.co/floating-widget/a.webp',
    image_animated_url: null,
    motion: 'bob',
    link_kind: 'app',
    link: 'quest',
    starts_at: STARTS,
    ends_at: ENDS,
    ...overrides,
  };
}

const A = widget();
const B = widget({
  widget_id: 'fw-b',
  enabled: false,
  priority: 90,
  label: 'Next week',
  image_animated_url:
    'https://media.gogocash.co/floating-widget-animated/b.gif',
  motion: 'pulse',
  link_kind: 'external',
  link: 'https://gogocash.co/promo',
  appearance: { size: 64, shape: 'circle', corner: 'bottom-right' },
});
const C = widget({ widget_id: 'fw-c', priority: 0 });

const widgetIds = (set: { widgets?: unknown } | null | undefined) => {
  expectPlainRow(set);
  return (
    (set?.widgets as Array<{ widget_id?: unknown }> | undefined) ?? []
  ).map((row) => row.widget_id);
};

export function describeFloatingWidgetPortContract(
  name: string,
  harness: () => FloatingWidgetContractHarness,
): void {
  describe(`FloatingWidgetPort contract: ${name}`, () => {
    let h: FloatingWidgetContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const replace = (market: string, widgets: StoredFloatingWidgetRow[]) =>
      h
        .transactions()
        .run((tx) => h.port().replaceWidgets(market, widgets, tx));

    it('finds nothing for a market with no set', async () => {
      await expect(h.port().findSet('TH')).resolves.toBeNull();
    });

    it('adds a set keyed on its market, returns it after the write and finds it back whole, in order', async () => {
      const saved = await replace('TH', [A, B]);
      expectPlainRow(saved);
      expect(saved).toEqual(
        expect.objectContaining({ key: 'TH', market: 'TH', widgets: [A, B] }),
      );
      const found = await h.port().findSet('TH');
      expectPlainRow(found);
      expect(found).toEqual(
        expect.objectContaining({ key: 'TH', market: 'TH', widgets: [A, B] }),
      );
      expect(await h.stored()).toEqual([
        { key: 'TH', market: 'TH', widgets: [A, B] },
      ]);
    });

    it('replacing again replaces the whole array and keeps one set; an empty array clears it', async () => {
      await replace('TH', [A, B]);
      const saved = await replace('TH', [C]);
      expect(widgetIds(saved)).toEqual(['fw-c']);
      expect(await h.stored()).toEqual([
        { key: 'TH', market: 'TH', widgets: [C] },
      ]);
      expect(widgetIds(await replace('TH', []))).toEqual([]);
      expect(await h.stored()).toEqual([
        { key: 'TH', market: 'TH', widgets: [] },
      ]);
    });

    it('keeps one set per market, found by its exact code', async () => {
      await replace('TH', [A]);
      await replace('VN', [B]);
      expect(widgetIds(await h.port().findSet('TH'))).toEqual(['fw-a']);
      expect(widgetIds(await h.port().findSet('VN'))).toEqual(['fw-b']);
      // The service upper-cases a market before it asks; the store does not.
      await expect(h.port().findSet('th')).resolves.toBeNull();
      expect(await h.stored()).toHaveLength(2);
    });

    it('a read with the token sees the transaction’s own write; a read without it sees the committed set', async () => {
      await replace('TH', [A]);
      const seen = await h.transactions().run(async (tx) => {
        await h.port().replaceWidgets('TH', [C], tx);
        return {
          inside: widgetIds(await h.port().findSet('TH', tx)),
          outside: widgetIds(await h.port().findSet('TH')),
        };
      });
      expect(seen).toEqual({ inside: ['fw-c'], outside: ['fw-a'] });
      expect(widgetIds(await h.port().findSet('TH'))).toEqual(['fw-c']);
    });

    it('refuses a widget the store’s rules refuse, and writes nothing', async () => {
      await replace('TH', [A]);
      await expect(
        replace('TH', [widget({ widget_id: 'fw-bad', priority: 1_000 })]),
      ).rejects.toThrow();
      await expect(
        replace('TH', [widget({ widget_id: 'fw-bad', motion: 'spin' })]),
      ).rejects.toThrow();
      expect(await h.stored()).toEqual([
        { key: 'TH', market: 'TH', widgets: [A] },
      ]);
    });

    // Contract item from the Part 2 review (#6395): FloatingWidgetService
    // writes the set and its admin activity row in one transaction. No
    // recording can see a half-done replace, so this test is the proof.
    it('floating-widget audit row: an error after the audit row leaves neither the set change nor the audit row', async () => {
      await replace('TH', [A]);
      const boom = new Error('planned failure after the audit row');
      await expect(
        h.transactions().run(async (tx) => {
          await h.port().replaceWidgets('TH', [C], tx);
          await h.appendAudit(tx, 'TH');
          throw boom;
        }),
      ).rejects.toBe(boom);
      expect(await h.stored()).toEqual([
        { key: 'TH', market: 'TH', widgets: [A] },
      ]);
      expect(await h.auditedMarkets()).toEqual([]);
    });

    it('floating-widget audit row: a commit keeps both the set change and its audit row', async () => {
      await h.transactions().run(async (tx) => {
        await h.port().replaceWidgets('VN', [B], tx);
        await h.appendAudit(tx, 'VN');
      });
      expect(await h.stored()).toEqual([
        { key: 'VN', market: 'VN', widgets: [B] },
      ]);
      expect(await h.auditedMarkets()).toEqual(['VN']);
    });

    it('throws from every method when the database fails, never an empty answer', async () => {
      const port = h.brokenPort();
      await expect(port.findSet('TH')).rejects.toThrow();
      await expect(
        h.transactions().run((tx) => port.findSet('TH', tx)),
      ).rejects.toThrow();
      await expect(
        h.transactions().run((tx) => port.replaceWidgets('TH', [A], tx)),
      ).rejects.toThrow();
    });
  });
}
