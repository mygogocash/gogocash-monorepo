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
  partner_status?: string;
};

/**
 * A `quest_conversion_transitions` document as the REAL schema stores it: the
 * tuple (source, provider_account, provider_conversion_id) plus the outcome.
 * There is deliberately no `conversion_identity` field — inventing one here is
 * what previously let a query that matches nothing in production pass its spec.
 */
type TransitionDoc = {
  source: string;
  provider_account: string;
  provider_conversion_id: string;
  transition_version: number;
  to_status: string;
  quarantined?: boolean;
};

function fakeLifecycle(docs: TransitionDoc[]): PaidStatusLifecycleCollection {
  return {
    find: (filter) => ({
      toArray: () => {
        const clauses =
          (filter.$or as Array<Record<string, string>> | undefined) ?? [];
        // The real query filters on the TUPLE only; the migration resolves the
        // latest transition per tuple itself, so the double must not pre-filter
        // on to_status or it would hide exactly the stale-history case.
        return Promise.resolve(
          docs.filter((doc) =>
            clauses.some(
              (clause) =>
                clause.source === doc.source &&
                clause.provider_account === doc.provider_account &&
                clause.provider_conversion_id === doc.provider_conversion_id,
            ),
          ),
        );
      },
    }),
  };
}

/** The journal a fully successful lifecycle sweep would have written. */
function journaledFor(rows: Row[]): TransitionDoc[] {
  return rows
    .filter((row) => row.conversion_id !== undefined)
    .map((row) => ({
      source: row.source ?? 'involve',
      provider_account: 'default',
      provider_conversion_id: String(row.conversion_id),
      transition_version: 1,
      to_status: 'approved',
    }));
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
      // Applies the whole `$set`, so a stamp written in the same write lands.
      Object.assign(row, (update as { $set: Partial<Row> }).$set);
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
      fakeLifecycle(journaledFor(rows)),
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
      fakeLifecycle(journaledFor(rows)),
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

  /*
   * #3484 S1 review L7. The fold erases the only record that the partner said
   * paid, so an Involve or no-source row keeps the word `paid` in the same
   * compare-and-swap. An AccessTrade row never counts as paid, and an `Approved`
   * spelling never said paid, so neither is stamped.
   */
  it('given apply > then an Involve or no-source paid row keeps the paid word in the same write', async () => {
    const rows: Row[] = [
      {
        _id: 'inv',
        conversion_id: 'inv',
        source: 'involve',
        conversion_status: 'paid',
      },
      { _id: 'nosrc', conversion_id: 'nosrc', conversion_status: 'paid' },
      {
        _id: 'at',
        conversion_id: 'at',
        source: 'accesstrade',
        conversion_status: 'paid',
      },
      {
        _id: 'ap',
        conversion_id: 'ap',
        source: 'involve',
        conversion_status: 'Approved',
      },
    ];

    await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle(journaledFor(rows)),
      { apply: true },
    );

    expect(rows.find((r) => r._id === 'inv')).toEqual(
      expect.objectContaining({
        conversion_status: 'approved',
        partner_status: 'paid',
      }),
    );
    expect(rows.find((r) => r._id === 'nosrc')).toEqual(
      expect.objectContaining({
        conversion_status: 'approved',
        partner_status: 'paid',
      }),
    );
    expect(rows.find((r) => r._id === 'at')).toEqual(
      expect.objectContaining({ conversion_status: 'approved' }),
    );
    expect(rows.find((r) => r._id === 'at')?.partner_status).toBeUndefined();
    expect(rows.find((r) => r._id === 'ap')?.partner_status).toBeUndefined();
  });

  it('given apply > then never touches a non-paid row', async () => {
    const rows = seed();
    await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle(journaledFor(rows)),
      {
        apply: true,
      },
    );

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
      fakeLifecycle(journaledFor(rows)),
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
    await migrateConversionPaidStatus(
      collection,
      fakeLifecycle(journaledFor(rows)),
      {
        apply: true,
      },
    );

    const second: ConversionPaidStatusMigrationReport =
      await migrateConversionPaidStatus(
        collection,
        fakeLifecycle(journaledFor(rows)),
        {
          apply: true,
        },
      );

    expect(second.needs_backfill).toBe(0);
    expect(second.modified).toBe(0);
    expect(second.residual_non_canonical).toBe(0);
  });

  it('given apply > then records the affected ids as the rollback set', async () => {
    const rows = seed();
    const report = await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle(journaledFor(rows)),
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
      fakeLifecycle(journaledFor(rows)),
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
      fakeLifecycle(journaledFor(rows)),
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
      fakeLifecycle(journaledFor(rows)),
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
      fakeLifecycle(journaledFor(rows)),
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
      fakeLifecycle([
        {
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'journaled',
          transition_version: 1,
          to_status: 'approved',
        },
      ]),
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

  /**
   * Guards the exact defect that shipped once already: the lookup queried a
   * `conversion_identity` field, which exists on quest_task_conversion_state
   * but NOT on quest_conversion_transitions. In production it matched nothing,
   * so every candidate was reported unjournaled and the backfill could never be
   * applied — while a test double that invented the field passed happily.
   *
   * So assert the query shape against the real schema rather than against the
   * double's behaviour. These are exactly the fields declared on
   * QuestConversionTransition.
   */
  it('given the lifecycle lookup > then it queries the persisted tuple, never conversion_identity', async () => {
    const rows: Row[] = [
      { _id: 'k', conversion_id: 'k', conversion_status: 'paid' },
    ];
    const seen: Array<Record<string, unknown>> = [];
    const spyLifecycle: PaidStatusLifecycleCollection = {
      find: (filter) => {
        seen.push(filter);
        return { toArray: () => Promise.resolve([]) };
      },
    };

    await migrateConversionPaidStatus(fakeCollection(rows), spyLifecycle, {
      apply: false,
    });

    expect(seen).toHaveLength(1);
    const filter = seen[0];
    expect(JSON.stringify(filter)).not.toContain('conversion_identity');
    expect(filter.$or).toEqual([
      {
        source: 'involve',
        provider_account: 'default',
        provider_conversion_id: 'k',
      },
    ]);
  });

  /**
   * A transition row is also written for quarantined outcomes, so its mere
   * presence is not proof the sweep succeeded. Only a non-quarantined
   * transition INTO the canonical approved state counts.
   */
  it('given only a quarantined transition > then the row is not treated as swept', async () => {
    const rows: Row[] = [
      { _id: 'q', conversion_id: 'q', conversion_status: 'paid' },
    ];
    const report = await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle([
        {
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'q',
          transition_version: 1,
          to_status: 'approved',
          quarantined: true,
        },
      ]),
      { apply: true },
    );

    expect(rows[0].conversion_status).toBe('paid');
    expect(report.skipped_missing_lifecycle).toEqual(['q']);
    expect(report.modified).toBe(0);
  });

  /**
   * Historical existence is not proof. A row can have been approved, then
   * reversed, and its re-sweep can then fail or quarantine. The stale approved
   * transition is still on file, so an existence check would authorise
   * canonicalising a row whose CURRENT lifecycle state is reversed — and the
   * requalified transition and outbox event would never be produced.
   */
  it('given an approved transition superseded by a reversal > then the row is not treated as swept', async () => {
    const rows: Row[] = [
      { _id: 'rev', conversion_id: 'rev', conversion_status: 'paid' },
    ];
    const report = await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle([
        {
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'rev',
          transition_version: 1,
          to_status: 'approved',
        },
        {
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'rev',
          transition_version: 2,
          to_status: 'rejected',
        },
      ]),
      { apply: true },
    );

    expect(rows[0].conversion_status).toBe('paid');
    expect(report.skipped_missing_lifecycle).toEqual(['rev']);
    expect(report.modified).toBe(0);
  });

  it('given a later approved transition after a reversal > then the row is swept', async () => {
    const rows: Row[] = [
      { _id: 'req', conversion_id: 'req', conversion_status: 'paid' },
    ];
    const report = await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle([
        {
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'req',
          transition_version: 2,
          to_status: 'rejected',
        },
        {
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'req',
          transition_version: 3,
          to_status: 'approved',
        },
      ]),
      { apply: true },
    );

    expect(rows[0].conversion_status).toBe('approved');
    expect(report.modified).toBe(1);
  });

  /** A transition that did not land on approved is not a successful sweep. */
  it('given only a non-approved transition > then the row is not treated as swept', async () => {
    const rows: Row[] = [
      { _id: 'p', conversion_id: 'p', conversion_status: 'paid' },
    ];
    const report = await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle([
        {
          source: 'involve',
          provider_account: 'default',
          provider_conversion_id: 'p',
          transition_version: 1,
          to_status: 'pending',
        },
      ]),
      { apply: true },
    );

    expect(rows[0].conversion_status).toBe('paid');
    expect(report.skipped_missing_lifecycle).toEqual(['p']);
  });

  it('given a row with no derivable provider identity > then it is skipped, not rewritten', async () => {
    // No conversion_id and no provider_conversion_id: it can never have been
    // journaled, so it must not be canonicalised.
    const rows: Row[] = [{ _id: 'nameless', conversion_status: 'paid' }];
    const report = await migrateConversionPaidStatus(
      fakeCollection(rows),
      fakeLifecycle(journaledFor(rows)),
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
      fakeLifecycle(journaledFor(rows)),
      {
        apply: true,
      },
    );

    expect(report.needs_backfill).toBe(0);
    expect(report.residual_non_canonical).toBe(0);
    expect(report.affected).toEqual([]);
  });
});
