import {
  DEFAULT_CONFIRM_DAYS,
  DEFAULT_TRACKING_DAYS,
  resolveManualActivationRetentionMs,
  resolveTrackingPeriod,
} from './tracking-period.util';

// Default flow/subtitle shape every legacy resolution must now carry.
const DEFAULT_FLOW_FIELDS = {
  flow_type: 'three_step',
  tracking_subtitle: 'from the following month',
  confirm_subtitle: 'after validation',
} as const;

describe('resolveTrackingPeriod', () => {
  /**
   * Each window mirrors its OWN partner field: tracking <- validation_terms,
   * confirm <- payment_terms. An earlier revision drove confirm from
   * validation_terms and left tracking hardcoded; the product owner's position
   * is that these are the same facts as the customer-facing windows, worded for
   * customers, so the mapping is one-to-one.
   */
  it('given auto mode > then each window mirrors its own partner field', () => {
    expect(
      resolveTrackingPeriod({
        tracking_period_mode: 'auto',
        validation_terms: 15,
        payment_terms: 60,
      }),
    ).toEqual({
      tracking_days: 15,
      confirm_days: 60,
      source: 'partner',
      tracking_source: 'partner',
      confirm_source: 'partner',
      ...DEFAULT_FLOW_FIELDS,
    });
  });

  /** 0 means "unset" on partner feeds, so it must not become a 0-day promise. */
  it('given auto mode and an untrustworthy partner value > then that window alone falls back', () => {
    for (const bad of [0, undefined, -5, 2.5, 9999]) {
      expect(
        resolveTrackingPeriod({
          tracking_period_mode: 'auto',
          validation_terms: bad,
          payment_terms: 60,
        }),
      ).toEqual({
        tracking_days: DEFAULT_TRACKING_DAYS,
        confirm_days: 60,
        source: 'partner',
        tracking_source: 'default',
        confirm_source: 'partner',
        ...DEFAULT_FLOW_FIELDS,
      });
    }
  });

  it('given auto mode and neither partner field usable > then both default', () => {
    expect(resolveTrackingPeriod({ tracking_period_mode: 'auto' })).toEqual({
      tracking_days: DEFAULT_TRACKING_DAYS,
      confirm_days: DEFAULT_CONFIRM_DAYS,
      source: 'default',
      tracking_source: 'default',
      confirm_source: 'default',
      ...DEFAULT_FLOW_FIELDS,
    });
  });

  it('given a legacy doc without any mode > then it resolves as auto', () => {
    expect(
      resolveTrackingPeriod({ validation_terms: 45, payment_terms: 90 }),
    ).toEqual({
      tracking_days: 45,
      confirm_days: 90,
      source: 'partner',
      tracking_source: 'partner',
      confirm_source: 'partner',
      ...DEFAULT_FLOW_FIELDS,
    });
  });

  it('given the legacy shared manual switch > then both windows stay admin-pinned', () => {
    expect(
      resolveTrackingPeriod({
        tracking_period_mode: 'manual',
        tracking_days: 7,
        confirm_days: 45,
        validation_terms: 15,
        payment_terms: 60,
      }),
    ).toEqual({
      tracking_days: 7,
      confirm_days: 45,
      source: 'manual',
      tracking_source: 'manual',
      confirm_source: 'manual',
      ...DEFAULT_FLOW_FIELDS,
    });
  });

  it('given manual mode with invalid stored days > then each window falls back to its default', () => {
    for (const bad of [0, 9999, 2.5, undefined]) {
      expect(
        resolveTrackingPeriod({
          tracking_period_mode: 'manual',
          tracking_days: bad,
          confirm_days: bad,
        }),
      ).toEqual({
        tracking_days: DEFAULT_TRACKING_DAYS,
        confirm_days: DEFAULT_CONFIRM_DAYS,
        source: 'default',
        tracking_source: 'default',
        confirm_source: 'default',
        ...DEFAULT_FLOW_FIELDS,
      });
    }
  });

  /**
   * The point of splitting the switch: pin one window by hand and the other
   * keeps following the feed.
   */
  describe('per-window modes', () => {
    it('given tracking manual and confirm auto > then only tracking is pinned', () => {
      expect(
        resolveTrackingPeriod({
          tracking_mode: 'manual',
          confirm_mode: 'auto',
          tracking_days: 7,
          validation_terms: 15,
          payment_terms: 60,
        }),
      ).toMatchObject({
        tracking_days: 7,
        confirm_days: 60,
        tracking_source: 'manual',
        confirm_source: 'partner',
        source: 'manual',
      });
    });

    it('given confirm manual and tracking auto > then only confirm is pinned', () => {
      expect(
        resolveTrackingPeriod({
          tracking_mode: 'auto',
          confirm_mode: 'manual',
          confirm_days: 45,
          validation_terms: 15,
          payment_terms: 60,
        }),
      ).toMatchObject({
        tracking_days: 15,
        confirm_days: 45,
        tracking_source: 'partner',
        confirm_source: 'manual',
      });
    });

    /** A per-window mode overrides the legacy shared switch for that window only. */
    it('given a per-window mode and a conflicting legacy switch > then the per-window mode wins', () => {
      expect(
        resolveTrackingPeriod({
          tracking_period_mode: 'manual',
          confirm_mode: 'auto',
          tracking_days: 7,
          confirm_days: 45,
          payment_terms: 60,
        }),
      ).toMatchObject({
        tracking_days: 7,
        confirm_days: 60,
        tracking_source: 'manual',
        confirm_source: 'partner',
      });
    });
  });

  it('given a stored two_step flow_type > then it is carried through in both modes', () => {
    expect(
      resolveTrackingPeriod({ flow_type: 'two_step', validation_terms: 15 })
        .flow_type,
    ).toBe('two_step');
    expect(
      resolveTrackingPeriod({
        tracking_period_mode: 'manual',
        flow_type: 'two_step',
        tracking_days: 7,
        confirm_days: 45,
      }).flow_type,
    ).toBe('two_step');
  });

  it('given a missing or invalid flow_type > then it falls back to three_step', () => {
    for (const flow_type of [undefined, '', 'weekly', 'four_step']) {
      expect(resolveTrackingPeriod({ flow_type }).flow_type).toBe('three_step');
    }
  });

  it('given stored subtitles > then they are returned trimmed', () => {
    const resolved = resolveTrackingPeriod({
      tracking_subtitle: '  after the return window closes  ',
      confirm_subtitle: ' once the store approves ',
    });
    expect(resolved.tracking_subtitle).toBe('after the return window closes');
    expect(resolved.confirm_subtitle).toBe('once the store approves');
  });

  it('given empty or whitespace-only subtitles > then each falls back to its default', () => {
    for (const blank of ['', '   ', undefined]) {
      const resolved = resolveTrackingPeriod({
        tracking_subtitle: blank,
        confirm_subtitle: blank,
      });
      expect(resolved.tracking_subtitle).toBe('from the following month');
      expect(resolved.confirm_subtitle).toBe('after validation');
    }
  });
});

describe('resolveManualActivationRetentionMs', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;

  it('retains the receipt through the configured tracking and confirmation windows', () => {
    expect(
      resolveManualActivationRetentionMs({
        tracking_period_mode: 'manual',
        tracking_days: 45,
        confirm_days: 120,
      }),
    ).toBe((45 + 120) * DAY_MS);
  });

  it('uses the same safe defaults as the public tracking-period contract', () => {
    expect(resolveManualActivationRetentionMs({})).toBe(
      (DEFAULT_TRACKING_DAYS + DEFAULT_CONFIRM_DAYS) * DAY_MS,
    );
  });

  it('uses the combined displayed window once for two-step offers', () => {
    expect(
      resolveManualActivationRetentionMs({
        tracking_period_mode: 'manual',
        tracking_days: 365,
        confirm_days: 365,
        flow_type: 'two_step',
      }),
    ).toBe(365 * DAY_MS);
  });
});
