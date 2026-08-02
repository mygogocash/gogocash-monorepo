import {
  type ConversionPaidStatusMigrationReport,
  migrateConversionPaidStatus,
  type PaidStatusMigrationCollection,
} from './conversion-paid-status.migration';

type Row = { _id: string; conversion_status?: string };

/** In-memory stand-in honouring the case-insensitive `^paid$` filter. */
function fakeCollection(rows: Row[]): PaidStatusMigrationCollection {
  const isPaid = (row: Row) =>
    typeof row.conversion_status === 'string' &&
    /^paid$/i.test(row.conversion_status);

  const select = (filter: Record<string, unknown>) =>
    'conversion_status' in filter ? rows.filter(isPaid) : rows;

  return {
    countDocuments: (filter) => Promise.resolve(select(filter).length),
    find: (filter) => ({
      toArray: () =>
        Promise.resolve(select(filter).map((row) => ({ _id: row._id }))),
    }),
    updateMany: (filter, update) => {
      const target = select(filter);
      const next = (update as { $set: { conversion_status: string } }).$set
        .conversion_status;
      for (const row of target) {
        row.conversion_status = next;
      }
      return Promise.resolve({ modifiedCount: target.length });
    },
  };
}

describe('migrateConversionPaidStatus', () => {
  const seed = (): Row[] => [
    { _id: 'a', conversion_status: 'paid' },
    { _id: 'b', conversion_status: 'approved' },
    { _id: 'c', conversion_status: 'Paid' },
    { _id: 'd', conversion_status: 'rejected' },
    { _id: 'e', conversion_status: 'pending' },
    { _id: 'f' },
  ];

  it('given dry run > then reports needs_backfill and writes nothing', async () => {
    const rows = seed();
    const report = await migrateConversionPaidStatus(fakeCollection(rows), {
      apply: false,
    });

    expect(report.needs_backfill).toBe(2);
    expect(report.modified).toBe(0);
    expect(report.applied).toBe(false);
    expect(rows.find((r) => r._id === 'a')?.conversion_status).toBe('paid');
    expect(rows.find((r) => r._id === 'c')?.conversion_status).toBe('Paid');
  });

  it('given apply > then folds exactly the paid rows to approved', async () => {
    const rows = seed();
    const report = await migrateConversionPaidStatus(fakeCollection(rows), {
      apply: true,
    });

    expect(report.modified).toBe(2);
    expect(report.residual_paid).toBe(0);
    expect(rows.find((r) => r._id === 'a')?.conversion_status).toBe('approved');
    expect(rows.find((r) => r._id === 'c')?.conversion_status).toBe('approved');
  });

  it('given apply > then never touches a non-paid row', async () => {
    const rows = seed();
    await migrateConversionPaidStatus(fakeCollection(rows), { apply: true });

    expect(rows.find((r) => r._id === 'b')?.conversion_status).toBe('approved');
    expect(rows.find((r) => r._id === 'd')?.conversion_status).toBe('rejected');
    expect(rows.find((r) => r._id === 'e')?.conversion_status).toBe('pending');
    expect(rows.find((r) => r._id === 'f')?.conversion_status).toBeUndefined();
  });

  it('given mixed casing > then the match is case-insensitive', async () => {
    const rows: Row[] = [
      { _id: 'x', conversion_status: 'PAID' },
      { _id: 'y', conversion_status: 'pAiD' },
    ];
    const report = await migrateConversionPaidStatus(fakeCollection(rows), {
      apply: true,
    });

    expect(report.modified).toBe(2);
    expect(rows.every((r) => r.conversion_status === 'approved')).toBe(true);
  });

  it('given a second run > then it is idempotent', async () => {
    const rows = seed();
    const collection = fakeCollection(rows);
    await migrateConversionPaidStatus(collection, { apply: true });

    const second: ConversionPaidStatusMigrationReport =
      await migrateConversionPaidStatus(collection, { apply: true });

    expect(second.needs_backfill).toBe(0);
    expect(second.modified).toBe(0);
    expect(second.residual_paid).toBe(0);
  });

  it('given apply > then records the affected ids as the rollback set', async () => {
    const rows = seed();
    const report = await migrateConversionPaidStatus(fakeCollection(rows), {
      apply: true,
    });

    expect(report.affected_ids.sort()).toEqual(['a', 'c']);
  });

  it('given a collection with no paid rows > then reports a clean contract gate', async () => {
    const rows: Row[] = [{ _id: 'only', conversion_status: 'approved' }];
    const report = await migrateConversionPaidStatus(fakeCollection(rows), {
      apply: true,
    });

    expect(report.needs_backfill).toBe(0);
    expect(report.residual_paid).toBe(0);
    expect(report.affected_ids).toEqual([]);
  });
});
