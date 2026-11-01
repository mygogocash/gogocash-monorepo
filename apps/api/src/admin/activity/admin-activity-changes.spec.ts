import {
  auditActivityValue,
  diffActivityFields,
  diffActivityRecord,
} from './admin-activity-changes';

describe('admin-activity-changes', () => {
  it('auditActivityValue > serializes dates and nullish', () => {
    const date = new Date('2026-01-15T12:00:00.000Z');
    expect(auditActivityValue(date)).toBe('2026-01-15T12:00:00.000Z');
    expect(auditActivityValue(undefined)).toBe(null);
  });

  it('diffActivityFields > returns only changed keys', () => {
    expect(
      diffActivityFields(
        { name: 'A', price: 1 },
        { name: 'B', price: 1 },
        ['name', 'price'],
      ),
    ).toEqual([{ field: 'name', from: 'A', to: 'B' }]);
  });

  it('diffActivityRecord > diffs the union of keys', () => {
    expect(
      diffActivityRecord({ a: 1 }, { a: 2, b: 3 }),
    ).toEqual([
      { field: 'a', from: 1, to: 2 },
      { field: 'b', from: null, to: 3 },
    ]);
  });
});
