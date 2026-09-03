import { OnHoldConversionDigestService } from './on-hold-conversion-digest.service';

/**
 * #1874 — the daily on-hold digest.
 *
 * Replaces one email per frozen conversion. The instant alert was individually
 * correct and collectively unreadable: twenty frozen conversions were twenty
 * emails, which is how the last backlog ended up filtered and unseen for
 * months. One email a morning listing everything still frozen makes a growing
 * backlog visible as a list rather than as noise.
 */
describe('OnHoldConversionDigestService', () => {
  const MINUTE = 60_000;
  const now = new Date('2026-09-02T23:30:00.000Z');

  function build(
    rows: Record<string, unknown>[],
    dispatchStatus = 'sent',
    total = rows.length,
  ) {
    const lean = jest.fn().mockResolvedValue(rows);
    const limit = jest.fn().mockReturnValue({ lean });
    const sort = jest.fn().mockReturnValue({ limit });
    const find = jest.fn().mockReturnValue({ sort });
    const countDocuments = jest.fn().mockResolvedValue(total);
    const dispatch = jest.fn().mockResolvedValue({ status: dispatchStatus });
    const service = new OnHoldConversionDigestService(
      { find, countDocuments } as never,
      { dispatch } as never,
    );
    return { service, find, limit, countDocuments, dispatch };
  }

  function row(overrides: Record<string, unknown> = {}) {
    return {
      conversion_id: 8842119,
      offer_name: 'Shopee TH',
      source: 'involve',
      user_id: '69562dc8e1e210338c1d2bdd',
      datetime_conversion: new Date('2026-09-02T07:22:00.000Z'),
      ...overrides,
    };
  }

  /**
   * Only the missing-record freeze. Other quarantine causes (an activation
   * mismatch, an out-of-range amount) are different problems with different
   * fixes; folding them in produces one email telling the reader to press a
   * button that is not on half the rows.
   */
  it('reads only conversions frozen for the missing-record reason', async () => {
    const { service, find } = build([row()]);
    await service.sweepAndAlert(now);

    expect(find).toHaveBeenCalledWith({
      conversion_status: 'quarantined',
      flag_reason: 'unmatched_attribution',
    });
  });

  it('sends nothing on a morning with nothing frozen', async () => {
    const { service, dispatch } = build([]);
    await expect(service.sweepAndAlert(now)).resolves.toEqual({
      listed: 0,
      status: 'noop',
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  /** One row per record, in the operator's column order. */
  it('builds the record table with a readable partner, shop and date', async () => {
    const { service, dispatch } = build([row()]);
    await service.sweepAndAlert(now);

    const input = dispatch.mock.calls[0][0];
    expect(input.vars.count).toBe('1');
    expect(input.table).toEqual([
      [
        'Involve Asia',
        'Shopee TH',
        '8842119',
        '...1d2bdd',
        '02-09-2026 (14:22)',
      ],
    ]);
  });

  /**
   * PDPA, the same contract as every other ops alert: a masked tail identifies
   * the row for support without putting a member id in an inbox.
   */
  it('masks the member id', async () => {
    const { service, dispatch } = build([row()]);
    await service.sweepAndAlert(now);

    expect(JSON.stringify(dispatch.mock.calls[0][0])).not.toContain(
      '69562dc8e1e210338c1d2bdd',
    );
  });

  /**
   * The total comes from a COUNT, not from the length of the trimmed read.
   *
   * A "fifty plus one" read can only ever say "and 1 more", which for a
   * three-hundred-row backlog is a true sentence leaving a false impression —
   * the exact failure this digest exists to prevent.
   */
  it('caps the table but reports the real backlog size', async () => {
    const many = Array.from({ length: 50 }, (_, i) =>
      row({ conversion_id: 1000 + i }),
    );
    const { service, dispatch, limit } = build(many, 'sent', 300);
    await service.sweepAndAlert(now);

    expect(limit).toHaveBeenCalledWith(50);
    const input = dispatch.mock.calls[0][0];
    expect(input.table).toHaveLength(50);
    expect(input.vars.count).toBe('300');
    expect(input.vars.overflowCount).toBe('250');
  });

  it('does not claim an overflow when everything fits', async () => {
    const { service, dispatch } = build([row(), row()]);
    await service.sweepAndAlert(now);

    expect(dispatch.mock.calls[0][0].vars.overflowCount).toBeUndefined();
  });

  /**
   * One digest per Bangkok day. A retry inside the same morning dedupes on the
   * ledger; tomorrow is a different occurrence and sends again, which is what
   * makes an unreleased row a daily reminder rather than a one-shot notice.
   */
  it('is one occurrence per Bangkok day', async () => {
    const { service, dispatch } = build([row()]);
    // 23:30 UTC is already the 3rd in Bangkok.
    await service.sweepAndAlert(now);
    expect(dispatch.mock.calls[0][0].occurrenceId).toBe(
      'on-hold-conversions:03-09-2026',
    );
  });

  /** A brand deleted from the catalogue still has a member frozen on it. */
  it('falls back to a placeholder when a row has no shop name', async () => {
    const { service, dispatch } = build([row({ offer_name: '' })]);
    await service.sweepAndAlert(now);

    expect(dispatch.mock.calls[0][0].table[0][1]).toBe('—');
  });

  /** A failed send must leave the rows to be reported again tomorrow. */
  it('reports a failed dispatch rather than claiming it sent', async () => {
    const { service } = build([row()], 'skipped_not_configured');
    await expect(service.sweepAndAlert(now)).resolves.toEqual({
      listed: 0,
      status: 'failed',
    });
  });
});
