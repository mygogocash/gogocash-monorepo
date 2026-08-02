import {
  type ConversionPaidStatusMigrationReport,
  migrateConversionPaidStatus,
  type PaidStatusLifecycleCollection,
  type PaidStatusMigrationCollection,
} from './conversion-paid-status.migration';

type Row = {
  _id: string;
  conversion_status?: string;
  conversion_id?: string;
  source?: string;
};

/**
 * Journal stand-in. By default every row is treated as already journaled, so
 * the existing cases exercise the fold rather than the lifecycle gate; pass an
 * explicit identity list to model a sweep that missed some rows.
 */
function fakeLifecycle(identities?: string[]): PaidStatusLifecycleCollection {
  return {
    find: (filter) => ({
      toArray: () => {
        const wanted = (
          (filter.conversion_identity as { $in: string[] } | undefined)?.$in ??
          []
        ).filter((id) => identities === undefined || identities.includes(id));
        return Promise.resolve(
          wanted.map((conversion_identity) => ({ conversion_identity })),
        );
      },
    }),
  };
}

/**
 * In-memory stand-in that honours the real filter shape: `$in` of anchored
 * case-insensitive regexes, minus the exact canonical literal (`$ne`).
 */
function fakeCollection(rows: Row[]): PaidStatusMigrationCollection {
  const matchesFilter = (row: Row, filter: Record<string, unknown>) => {
    const clause = filter.conversion_status as {
      $in: RegExp[];
      $ne: string;
    };
    const value = row.conversion_status;
    if (typeof value !== 'string') return false;
    if (value === clause.$ne) return false;
    return clause.$in.some((pattern) => pattern.test(value));
  };

  const select = (filter: Record<string, unknown>) =>
    'conversion_status' in filter
      ? rows.filter((row) => matchesFilter(row, filter))
      : rows;

  return {
    countDocuments: (filter) => Promise.resolve(select(filter).length),
    find: (filter) => ({
      // Return a copy of the whole row: the migration projects the provider
      // identity fields too, and needs them to look the row up in the journal.
      toArray: () => Promise.resolve(select(filter).map((row) => ({ ...row }))),
    }),
    // Compare-and-swap: matches only when BOTH the _id and the exact status
    // bytes still hold, mirroring the real updateOne pin.
    updateOne: (filter, update) => {
      const { _id, conversion_status: expected } = filter as {
        _id: string;
        conversion_status: string;
      };
      const row = rows.find((r) => r._id === _id);
      if (!row || (row.conversion_status ?? '') !== expected) {
        return Promise.resolve({ modifiedCount: 0 });
      }
      row.conversion_status = (
        update as { $set: { conversion_status: string } }
      ).$set.conversion_status;
      return Promise.resolve({ modifiedCount: 1 });
    },
  };
}

describe('migrateConversionPaidStatus', () => {
  const seed = (): Row[] => [
    { _id: 'a', conversion_id: 'a', conversion_status: 'paid' },
    { _id: 'b', conversion_id: 'b', conversion_status: 'approved' },
    { _id: 'c', conversion_id: 'c', conversion_status: 'Paid' },
    { _id: 'd', conversion_id: 'd', conversion_status: 'rejected' },
    { _id: 'e', conversion_id: 'e', conversion_status: 'pending' },
    { _id: 'f', conversion_id: 'f' },
    { _id: 'g', conversion_id: 'g', conversion_status: 'Approved' },
  ];

  it('given dry run > then reports needs_backfill and writes nothing', async () => {
    const rows = seed();
    const report = await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle(),
      {
        apply: false,
      },
    );

    expect(report.needs_backfill).toBe(3);
    expect(report.modified).toBe(0);
    expect(report.applied).toBe(false);
    expect(rows.find((r) => r._id === 'a')?.conversion_status).toBe('paid');
    expect(rows.find((r) => r._id === 'c')?.conversion_status).toBe('Paid');
  });

  it('given apply > then folds exactly the paid rows to approved', async () => {
    const rows = seed();
    const report = await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle(),
      {
        apply: true,
      },
    );

    expect(report.modified).toBe(3);
    expect(report.residual_non_canonical).toBe(0);
    expect(rows.find((r) => r._id === 'a')?.conversion_status).toBe('approved');
    expect(rows.find((r) => r._id === 'c')?.conversion_status).toBe('approved');
    expect(rows.find((r) => r._id === 'g')?.conversion_status).toBe('approved');
  });

  it('given apply > then never touches a non-paid row', async () => {
    const rows = seed();
    await migrateConversionPaidStatus(fakeCollection(rows), fakeLifecycle(), {
      apply: true,
    });

    expect(rows.find((r) => r._id === 'b')?.conversion_status).toBe('approved');
    expect(rows.find((r) => r._id === 'd')?.conversion_status).toBe('rejected');
    expect(rows.find((r) => r._id === 'e')?.conversion_status).toBe('pending');
    expect(rows.find((r) => r._id === 'f')?.conversion_status).toBeUndefined();
  });

  it('given mixed casing > then the match is case-insensitive', async () => {
    const rows: Row[] = [
      { _id: 'x', conversion_id: 'x', conversion_status: 'PAID' },
      { _id: 'y', conversion_id: 'y', conversion_status: 'pAiD' },
    ];
    const report = await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle(),
      {
        apply: true,
      },
    );

    expect(report.modified).toBe(2);
    expect(rows.every((r) => r.conversion_status === 'approved')).toBe(true);
  });

  it('given a second run > then it is idempotent', async () => {
    const rows = seed();
    const collection = fakeCollection(rows);
    await migrateConversionPaidStatus(collection, fakeLifecycle(), {
      apply: true,
    });

    const second: ConversionPaidStatusMigrationReport =
      await migrateConversionPaidStatus(collection, fakeLifecycle(), {
        apply: true,
      });

    expect(second.needs_backfill).toBe(0);
    expect(second.modified).toBe(0);
    expect(second.residual_non_canonical).toBe(0);
  });

  it('given apply > then records the affected ids as the rollback set', async () => {
    const rows = seed();
    const report = await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle(),
      {
        apply: true,
      },
    );

    expect(report.affected.map((a) => a._id).sort()).toEqual(['a', 'c', 'g']);
  });

  it('given apply > then the rollback set carries each row exact preimage', async () => {
    const rows = seed();
    const report = await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle(),
      {
        apply: true,
      },
    );

    // Preimages are NOT uniform — reverting them all to 'paid' would corrupt
    // the row that was spelled 'Approved'.
    expect(
      [...report.affected].sort((x, y) => x._id.localeCompare(y._id)),
    ).toEqual([
      { _id: 'a', previous_status: 'paid' },
      { _id: 'c', previous_status: 'Paid' },
      { _id: 'g', previous_status: 'Approved' },
    ]);
  });

  /**
   * The TOCTOU race. This migration may run while authoritative postbacks are
   * live, so a captured `paid` row can legitimately become `rejected` between
   * the scan and the write.
   *
   * A broad `updateMany` re-evaluates its filter at write time and correctly
   * skips such a row — but the pre-write scan would still advertise its id as
   * changed, and following the rollback would restore a genuinely rejected
   * conversion to `paid`, RE-CREDITING cashback that was deliberately reversed.
   */
  it('given a row that changes underneath the run > then it is not rewritten and not in the rollback set', async () => {
    const rows: Row[] = [
      { _id: 'stable', conversion_id: 'stable', conversion_status: 'paid' },
      { _id: 'racer', conversion_id: 'racer', conversion_status: 'paid' },
    ];
    const collection = fakeCollection(rows);

    // Simulate the postback landing after the scan, before the writes: the
    // scan reads through `find`, so mutate once that call has been made.
    const realFind = collection.find.bind(collection);
    collection.find = ((filter: Record<string, unknown>) => {
      const cursor = realFind(filter);
      return {
        toArray: async () => {
          const captured = await cursor.toArray();
          const racer = rows.find((r) => r._id === 'racer');
          if (racer) racer.conversion_status = 'rejected';
          return captured;
        },
      };
    }) as typeof collection.find;

    const report = await migrateConversionPaidStatus(
      collection,
      fakeLifecycle(),
      {
        apply: true,
      },
    );

    // The reversed row is left exactly as the postback set it.
    expect(rows.find((r) => r._id === 'racer')?.conversion_status).toBe(
      'rejected',
    );
    expect(rows.find((r) => r._id === 'stable')?.conversion_status).toBe(
      'approved',
    );

    // ...and the receipt says so, rather than claiming it was rewritten.
    expect(report.affected).toEqual([
      { _id: 'stable', previous_status: 'paid' },
    ]);
    expect(report.skipped_changed_underfoot).toEqual(['racer']);
    expect(report.modified).toBe(1);
  });

  /**
   * The contraction trap: the read matcher is case-insensitive, so 'Approved'
   * counts as approved money today. If the backfill folded only `paid`, these
   * rows would pass the residual gate untouched — and then narrowing reads to
   * an exact `'approved'` match would silently drop them out of withdrawable
   * balances, profile aggregates and quest ranks.
   */
  it('given mixed-case approved rows > then they are normalised so contraction cannot strand them', async () => {
    const rows: Row[] = [
      { _id: 'p', conversion_id: 'p', conversion_status: 'Approved' },
      { _id: 'q', conversion_id: 'q', conversion_status: 'APPROVED' },
      { _id: 'r', conversion_id: 'r', conversion_status: 'aPPRoved' },
      { _id: 's', conversion_id: 's', conversion_status: 'approved' },
    ];
    const report = await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle(),
      {
        apply: true,
      },
    );

    // The already-canonical row is not rewritten (no needless write).
    expect(report.modified).toBe(3);
    expect(report.affected.map((a) => a._id).sort()).toEqual(['p', 'q', 'r']);
    expect(report.residual_non_canonical).toBe(0);
    expect(rows.every((r) => r.conversion_status === 'approved')).toBe(true);
  });

  /**
   * `canonicalConversionStatus` trims, so the wallet reports '  PAID  ' as
   * approved cashback. If the migration's filter did not, the balance gate
   * would withhold that money AND the run would report residual_non_canonical:
   * 0 while leaving the row stranded for contraction to drop.
   */
  it('given padded rows > then they are normalised to a clean canonical value', async () => {
    const rows: Row[] = [
      { _id: 'p1', conversion_id: 'p1', conversion_status: '  PAID  ' },
      { _id: 'p2', conversion_id: 'p2', conversion_status: ' approved' },
      { _id: 'p3', conversion_id: 'p3', conversion_status: '\tpaid\n' },
      { _id: 'p4', conversion_id: 'p4', conversion_status: 'approved' },
    ];
    const report = await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle(),
      {
        apply: true,
      },
    );

    expect(report.modified).toBe(3);
    expect(report.affected.map((a) => a._id).sort()).toEqual([
      'p1',
      'p2',
      'p3',
    ]);
    expect(report.residual_non_canonical).toBe(0);
    // Stored value carries no padding afterwards.
    expect(rows.every((r) => r.conversion_status === 'approved')).toBe(true);
  });

  /**
   * The lifecycle gate. `changeConversionPaid()` reports every ATTEMPTED row as
   * modified and the endpoint used to discard its result, while
   * `upsertConversion` fails non-throwingly (quarantined / duplicate / stale /
   * null). So a `--confirm-lifecycle-swept` flag alone proves nothing: the
   * operator can run the sweep, see no error, and still have unjournaled rows.
   *
   * Canonicalising such a row would strand it permanently — it becomes exactly
   * 'approved' and changeConversionPaid() can never find it again. So the
   * migration checks the journal per row rather than trusting the flag.
   */
  it('given a row with no lifecycle transition > then it is left alone and blocks the contract gate', async () => {
    const rows: Row[] = [
      {
        _id: 'journaled',
        conversion_id: 'journaled',
        conversion_status: 'paid',
      },
      { _id: 'orphan', conversion_id: 'orphan', conversion_status: 'paid' },
    ];
    const report = await migrateConversionPaidStatus(
      fakeCollection(rows),
      // Only the first row made it into quest_conversion_transitions.
      fakeLifecycle(['involve:default:journaled']),
      { apply: true },
    );

    expect(rows.find((r) => r._id === 'journaled')?.conversion_status).toBe(
      'approved',
    );
    // Left exactly as it was, so the lifecycle sweep can still find it.
    expect(rows.find((r) => r._id === 'orphan')?.conversion_status).toBe(
      'paid',
    );

    expect(report.affected).toEqual([
      { _id: 'journaled', previous_status: 'paid' },
    ]);
    expect(report.skipped_missing_lifecycle).toEqual(['orphan']);
    // Still non-zero, so the contract phase stays blocked until it is fixed.
    expect(report.residual_non_canonical).toBe(1);
  });

  it('given a row with no derivable provider identity > then it is skipped, not rewritten', async () => {
    // No conversion_id and no provider_conversion_id: it can never have been
    // journaled, so it must not be canonicalised.
    const rows: Row[] = [{ _id: 'nameless', conversion_status: 'paid' }];
    const report = await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle(),
      { apply: true },
    );

    expect(rows[0].conversion_status).toBe('paid');
    expect(report.skipped_missing_lifecycle).toEqual(['nameless']);
    expect(report.modified).toBe(0);
  });

  it('given a collection with no paid rows > then reports a clean contract gate', async () => {
    const rows: Row[] = [
      { _id: 'only', conversion_id: 'only', conversion_status: 'approved' },
    ];
    const report = await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle(),
      {
        apply: true,
      },
    );

    expect(report.needs_backfill).toBe(0);
    expect(report.residual_non_canonical).toBe(0);
    expect(report.affected).toEqual([]);
  });
});
