import { Types } from 'mongoose';

import {
  auditActivityValue,
  diffActivityFields,
  diffActivityRecord,
  summarizeActivityChanges,
  type AdminActivityFieldChange,
} from './admin-activity-changes';

const one = (from: unknown, to: unknown, field = 'value'): string =>
  summarizeActivityChanges([{ field, from, to }]);

/** A popup as the admin replace route stores it (#6493). */
const popup = (id: string) => ({
  id,
  order: 1,
  imageDesktop: `https://cdn.gogocash.co/app-open-popups/${id}-desktop.webp`,
  imageMobile: `https://cdn.gogocash.co/app-open-popups/${id}-mobile.webp`,
  link: 'https://app.gogocash.co/quest',
  duration: '5',
  startDate: '2026-11-01',
  endForever: true,
  endDate: '',
  enabled: true,
  platforms: ['web', 'ios'],
});

describe('admin-activity-changes', () => {
  it('auditActivityValue > serializes dates and nullish', () => {
    const date = new Date('2026-01-15T12:00:00.000Z');
    expect(auditActivityValue(date)).toBe('2026-01-15T12:00:00.000Z');
    expect(auditActivityValue(undefined)).toBe(null);
  });

  it('diffActivityFields > returns only changed keys', () => {
    expect(
      diffActivityFields({ name: 'A', price: 1 }, { name: 'B', price: 1 }, [
        'name',
        'price',
      ]),
    ).toEqual([{ field: 'name', from: 'A', to: 'B' }]);
  });

  it('diffActivityRecord > diffs the union of keys', () => {
    expect(diffActivityRecord({ a: 1 }, { a: 2, b: 3 })).toEqual([
      { field: 'a', from: 1, to: 2 },
      { field: 'b', from: null, to: 3 },
    ]);
  });
});

describe('summarizeActivityChanges (#6493)', () => {
  it('reads Updated when nothing moved', () => {
    expect(summarizeActivityChanges([])).toBe('Updated');
  });

  it('prints strings, numbers and booleans as they are', () => {
    expect(one('Silver', 'Gold', 'name')).toBe('name Silver → Gold');
    expect(one(790, 890, 'price')).toBe('price 790 → 890');
    expect(one(0, 12.5, 'weight')).toBe('weight 0 → 12.5');
    expect(one(true, false, 'is_active')).toBe('is_active true → false');
  });

  it('joins several fields with a semicolon', () => {
    expect(
      summarizeActivityChanges([
        { field: 'price', from: 199, to: 249 },
        { field: 'is_active', from: false, to: true },
      ]),
    ).toBe('price 199 → 249; is_active false → true');
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty string', ''],
    ['a blank string', '   '],
    ['an empty list', []],
    ['an empty object', {}],
  ])('names %s as (none), with no double space', (_label, empty) => {
    const summary = one(empty, 'Gold', 'name');
    expect(summary).toBe('name (none) → Gold');
    expect(summary).not.toMatch(/\s{2}/);
    expect(one('Gold', empty, 'name')).toBe('name Gold → (none)');
  });

  it('prints a Date as its ISO instant', () => {
    expect(
      one(
        new Date('2026-11-01T00:00:00.000Z'),
        new Date('2026-11-15T05:00:00.000Z'),
        'start_date',
      ),
    ).toBe('start_date 2026-11-01T00:00:00.000Z → 2026-11-15T05:00:00.000Z');
  });

  it('prints an ObjectId as its hex, as String() did', () => {
    const id = new Types.ObjectId('65a0c0ffee0000000000abcd');
    expect(one(null, id, 'offer_id')).toBe(
      'offer_id (none) → 65a0c0ffee0000000000abcd',
    );
  });

  it('prints a list of primitives in brackets', () => {
    expect(one(['shoe', 'bag'], ['shoe', 'bag', 'hat'], 'keywords')).toBe(
      'keywords [shoe, bag] → [shoe, bag, hat]',
    );
    expect(one([3, 1, 2], [1, 2, 3], 'order')).toBe(
      'order [3, 1, 2] → [1, 2, 3]',
    );
  });

  it('caps a long list of primitives and says how many it left out', () => {
    expect(
      one(null, ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], 'keywords'),
    ).toBe('keywords (none) → [a, b, c, d, e, +3 more]');
  });

  it('keeps a list of long ids inside the value cap by leaving ids out, not cutting one', () => {
    const ids = Array.from(
      { length: 12 },
      (_, i) => `65a0c0ffee00000000000${String(i).padStart(3, '0')}`,
    );
    const summary = one(null, ids, 'order');
    const rendered = summary.slice('order (none) → '.length);
    expect(rendered.length).toBeLessThanOrEqual(120);
    expect(rendered).toMatch(/^\[65a0c0ffee00000000000000, .*, \+\d+ more\]$/);
    for (const part of rendered.slice(1, -1).split(', ').slice(0, -1)) {
      expect(ids).toContain(part);
    }
  });

  it('reads a list of popups as a count and their ids, never the objects, images or links (the reported bug)', () => {
    const summary = one(
      [],
      [popup('pop-ended'), popup('pop-songkran'), popup('pop-new')],
      'popups',
    );
    expect(summary).toBe(
      'popups (none) → 3 items (pop-ended, pop-songkran, pop-new)',
    );
    expect(summary).not.toContain('[object Object]');
    expect(summary).not.toContain('https://');
    expect(summary).not.toContain('webp');
    expect(one([popup('pop-ended')], [], 'popups')).toBe(
      'popups 1 item (pop-ended) → (none)',
    );
  });

  it('reads a list of objects without ids as a count only', () => {
    expect(
      one(
        null,
        [
          { title: 'A', link: 'https://example.test/a' },
          { title: 'B', link: 'https://example.test/b' },
        ],
        'rows',
      ),
    ).toBe('rows (none) → 2 items');
  });

  it('caps the ids of a long list of objects', () => {
    const many = Array.from({ length: 9 }, (_, i) => popup(`pop-${i}`));
    expect(one(null, many, 'popups')).toBe(
      'popups (none) → 9 items (pop-0, pop-1, pop-2, pop-3, pop-4, +4 more)',
    );
  });

  it('prints a nested object one level deep, bounded', () => {
    expect(
      one(
        null,
        { offer_id: 'offer-1', custom_title: 'Shopee', sort_order: 999 },
        'item',
      ),
    ).toBe(
      'item (none) → {offer_id: offer-1, custom_title: Shopee, sort_order: 999}',
    );
    expect(
      one(
        {
          offer_id: '65a0c0ffee0000000000abcd',
          custom_title: 'Shopee 11.11 Mega Sale',
          sort_order: 999,
        },
        null,
        'item',
      ),
    ).toBe(
      'item {offer_id: 65a0c0ffee0000000000abcd, custom_title: Shopee 11.11 Mega Sale, sort_order: 999} → (none)',
    );
    expect(
      one(null, { a: { b: { c: 1 } }, d: [1, 2], e: [], f: null }, 'deep'),
    ).toBe('deep (none) → {a: {…}, d: 2 items, e: (none), f: (none)}');
  });

  it('caps an object with many keys and says how many it left out', () => {
    const wide = Object.fromEntries(
      Array.from({ length: 8 }, (_, i) => [`k${i}`, i]),
    );
    expect(one(null, wide, 'wide')).toBe(
      'wide (none) → {k0: 0, k1: 1, k2: 2, k3: 3, k4: 4, +3 more}',
    );
  });

  it('truncates a very long value to 120 characters', () => {
    const long = 'x'.repeat(500);
    const summary = one(long, 'short', 'terms_and_conditions');
    const rendered = summary.slice(
      'terms_and_conditions '.length,
      summary.indexOf(' → '),
    );
    expect(rendered).toHaveLength(120);
    expect(rendered.endsWith('…')).toBe(true);
    expect(summary.endsWith(' → short')).toBe(true);
  });

  it('truncates a long string inside a list or an object to 40 characters', () => {
    const long = 'y'.repeat(100);
    expect(one(null, [long], 'keywords')).toBe(
      `keywords (none) → [${'y'.repeat(39)}…]`,
    );
    expect(one(null, { custom_title: long }, 'item')).toBe(
      `item (none) → {custom_title: ${'y'.repeat(39)}…}`,
    );
  });

  it('does not cut an emoji in half when it truncates', () => {
    const summary = one(null, '🎉'.repeat(200), 'name');
    const rendered = summary.slice('name (none) → '.length);
    expect(Array.from(rendered)).toHaveLength(120);
    expect(rendered).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  it('puts a multi-line value on one line', () => {
    expect(one('Line one\n\n  line two', 'x', 'description')).toBe(
      'description Line one line two → x',
    );
  });

  it('leaves metadata.changes as it was given (full values stay there)', () => {
    const changes: AdminActivityFieldChange[] = [
      { field: 'popups', from: [], to: [popup('pop-a'), popup('pop-b')] },
      { field: 'description', from: null, to: 'z'.repeat(500) },
    ];
    const before = JSON.parse(JSON.stringify(changes));
    summarizeActivityChanges(changes);
    expect(changes).toEqual(before);
  });
});
