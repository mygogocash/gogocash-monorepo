import {
  dispatchCatalogueShortListAlert,
  dispatchCatalogueVisibilityAlert,
  isCatalogueVisibilityEmailEnabled,
} from './catalogue-visibility-alert';

const now = new Date('2026-10-21T22:00:00.000Z');

describe('#3112 catalogue visibility alerts', () => {
  const OLD = { ...process.env };
  afterEach(() => {
    process.env = { ...OLD };
  });

  it('keeps the hidden/returned emails off unless the switch is exactly 1', () => {
    expect(isCatalogueVisibilityEmailEnabled(undefined)).toBe(false);
    expect(isCatalogueVisibilityEmailEnabled('true')).toBe(false);
    expect(isCatalogueVisibilityEmailEnabled(' 1 ')).toBe(false);
    expect(isCatalogueVisibilityEmailEnabled('1')).toBe(true);
  });

  it('sends nothing while the email switch is off', async () => {
    delete process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED;
    const dispatch = jest.fn();

    await dispatchCatalogueVisibilityAlert({ dispatch } as never, {
      kind: 'hidden',
      source: 'involve',
      programmeIds: ['a'],
      names: ['A'],
      now,
    });

    expect(dispatch).not.toHaveBeenCalled();
  });

  it('sends one email per run, keyed by the day, partner and exact programmes', async () => {
    process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED = '1';
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
    const input = {
      kind: 'returned' as const,
      source: 'involve',
      programmeIds: ['b', 'a'],
      names: ['Shop, Bangkok', 'B'],
      now,
    };

    await dispatchCatalogueVisibilityAlert({ dispatch } as never, input);
    await dispatchCatalogueVisibilityAlert({ dispatch } as never, {
      ...input,
      programmeIds: ['a', 'b'],
    });
    await dispatchCatalogueVisibilityAlert({ dispatch } as never, {
      ...input,
      now: new Date('2026-10-22T22:00:00.000Z'),
    });

    const [first, sameRun, nextDay] = dispatch.mock.calls.map(
      (call: unknown[]) => call[0] as Record<string, any>,
    );
    expect(first).toEqual(
      expect.objectContaining({
        event: 'ops.affiliate.catalogue_brands_returned',
        batchSize: 2,
        vars: expect.objectContaining({
          count: '2',
          // A comma inside a name would split one brand into two bullets.
          items: 'Shop  Bangkok, B',
          partner: 'Involve',
        }),
      }),
    );
    // A retry of the same run is the same occurrence; the ledger skips it.
    expect(sameRun.occurrenceId).toBe(first.occurrenceId);
    expect(nextDay.occurrenceId).not.toBe(first.occurrenceId);
  });

  // #4108 N3: a circuit hide carries its own hide time, so a brand that hides
  // again on the same UTC day emails again. The sweep keeps the day.
  it('keys a circuit hide by the hide time, so each hide emails once, even on the same day', async () => {
    process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED = '1';
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
    const input = {
      kind: 'hidden' as const,
      source: 'involve',
      programmeIds: ['a'],
      names: ['A'],
      reason: 'mint_failures',
      now,
    };
    const morning = new Date('2026-10-21T03:00:00.000Z');
    const afternoon = new Date('2026-10-21T14:00:00.000Z');

    await dispatchCatalogueVisibilityAlert({ dispatch } as never, {
      ...input,
      now: morning,
      occurredAt: morning,
    });
    await dispatchCatalogueVisibilityAlert({ dispatch } as never, {
      ...input,
      now: afternoon,
      occurredAt: afternoon,
    });

    const [first, second] = dispatch.mock.calls.map(
      (call: unknown[]) => call[0] as Record<string, any>,
    );
    expect(second.occurrenceId).not.toBe(first.occurrenceId);
  });

  it('never throws when the sender does', async () => {
    process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED = '1';
    const dispatch = jest.fn().mockRejectedValue(new Error('mail down'));

    await expect(
      dispatchCatalogueVisibilityAlert({ dispatch } as never, {
        kind: 'hidden',
        source: 'optimise',
        programmeIds: ['a'],
        names: ['A'],
        now,
      }),
    ).resolves.toBeUndefined();
    await expect(
      dispatchCatalogueShortListAlert({ dispatch } as never, {
        source: 'involve',
        why: 'short_list',
        feedCount: 1,
        baselineCount: 10,
        minimumCount: 8,
        now,
      }),
    ).resolves.toBeUndefined();
  });

  it('sends the short-list alert whatever the email switch says ("alert instead")', async () => {
    delete process.env.CATALOGUE_VISIBILITY_EMAILS_ENABLED;
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });

    await dispatchCatalogueShortListAlert({ dispatch } as never, {
      source: 'involve',
      why: 'feed_incomplete',
      feedCount: 1000,
      baselineCount: null,
      minimumCount: null,
      now,
    });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'ops.affiliate.catalogue_short_list',
        occurrenceId: expect.any(String),
        vars: {
          partner: 'Involve',
          reason: 'feed_incomplete',
          count: '1000',
          reference: expect.any(String),
        },
      }),
    );
  });
});
