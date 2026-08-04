import {
  classifyQuestScoreCandidate,
  decideQuestScoreSnapshot,
  deriveQuestScoreTransition,
  normalizeQuestConversionStatus,
  provisionalScoreConsumerEnabled,
  provisionalScoreMode,
  questScoreComputationStrategy,
  scoreFromFx,
} from './quest-provisional-score.policy';

const window = {
  window_start_at: new Date('2026-06-30T17:00:00.000Z'),
  window_end_exclusive_at: new Date('2026-07-31T17:00:00.000Z'),
  arrival_grace_end_at: new Date('2026-08-07T17:00:00.000Z'),
};
const userId = '64a000000000000000000001';

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    status: 'pending',
    conversion_at: new Date('2026-07-15T00:00:00.000Z'),
    observed_at: new Date('2026-07-15T00:00:05.000Z'),
    user_id: userId,
    sale_amount: 100,
    payout: 5,
    ...overrides,
  };
}

describe('quest provisional score policy', () => {
  it.each(['pending', 'approved', 'paid', 'yet-to-consume'])(
    'classifies %s as eligible',
    (status) => {
      expect(
        classifyQuestScoreCandidate(candidate({ status }), window),
      ).toMatchObject({
        classification: 'eligible',
        score_active: true,
      });
    },
  );

  it.each([
    'rejected',
    'reversed',
    'invalid',
    'declined',
    'cancelled',
    'canceled',
  ])('classifies %s as terminal', (status) => {
    expect(
      classifyQuestScoreCandidate(candidate({ status }), window),
    ).toMatchObject({
      classification: 'terminal',
      score_active: false,
    });
  });

  it.each([
    ['2026-06-30T16:59:59.999Z', 'out_of_window'],
    ['2026-06-30T17:00:00.000Z', 'eligible'],
    ['2026-07-31T16:59:59.999Z', 'eligible'],
    ['2026-07-31T17:00:00.000Z', 'out_of_window'],
  ])('enforces Bangkok boundary %s', (conversionAt, classification) => {
    expect(
      classifyQuestScoreCandidate(
        candidate({ conversion_at: new Date(conversionAt) }),
        window,
      ).classification,
    ).toBe(classification);
  });

  it('admits a July purchase arriving before grace and rejects arrival at grace', () => {
    expect(
      classifyQuestScoreCandidate(
        candidate({
          conversion_at: new Date('2026-07-01T00:00:00.000Z'),
          observed_at: new Date('2026-08-07T16:59:59.999Z'),
        }),
        window,
      ).classification,
    ).toBe('eligible');
    expect(
      classifyQuestScoreCandidate(
        candidate({
          conversion_at: new Date('2026-07-01T00:00:00.000Z'),
          observed_at: new Date('2026-08-07T17:00:00.000Z'),
        }),
        window,
      ).classification,
    ).toBe('after_grace');
  });

  it.each([
    [{ flagged: true }, 'quarantined'],
    [{ synthetic: true }, 'synthetic'],
    [{ user_id: undefined }, 'unlinked'],
    [{ sale_amount: 0 }, 'invalid_amount'],
    [{ payout: 0 }, 'invalid_amount'],
    [{ status: 'provider_future_status' }, 'unsupported_status'],
  ])('fails closed for invalid candidates', (overrides, classification) => {
    expect(
      classifyQuestScoreCandidate(candidate(overrides), window).classification,
    ).toBe(classification);
  });

  it('applies add, no-op approval, correction, removal, and requalification once', () => {
    const first = deriveQuestScoreTransition(null, true, 100);
    expect(first).toEqual({
      delta: 100,
      epoch: 1,
      next_active: true,
      next_frozen_score: 100,
    });
    const active = {
      score_active: true,
      frozen_score: 100,
      epoch: 1,
      source_payload_hash: 'a',
    };
    expect(deriveQuestScoreTransition(active, true, 100).delta).toBe(0);
    expect(deriveQuestScoreTransition(active, true, 125).delta).toBe(25);
    const removal = deriveQuestScoreTransition(active, false, 100);
    expect(removal.delta).toBe(-100);
    const requalified = deriveQuestScoreTransition(
      {
        score_active: false,
        frozen_score: 100,
        epoch: 1,
        source_payload_hash: 'b',
      },
      true,
      125,
    );
    expect(requalified).toMatchObject({ delta: 125, epoch: 2 });
  });

  /*
   * Pending amounts move DOWN as well as up, and the downward direction is the
   * one a member notices: they booked a 10,000 THB hotel, the merchant revised
   * it to 6,000, and their rank falls without them doing anything wrong.
   *
   * The product decision is that points track the latest amount in both
   * directions. Existing coverage above only exercises a correction upward
   * (100 -> 125) and a full removal, so this fences the downward case
   * explicitly rather than inferring it from the upward one.
   */
  it('given a pending amount revised down > then the score follows it down', () => {
    const scoring = {
      score_active: true,
      frozen_score: 10_000,
      epoch: 1,
      source_payload_hash: 'booking-at-10k',
    };

    expect(deriveQuestScoreTransition(scoring, true, 6_000)).toEqual({
      delta: -4_000,
      epoch: 1,
      next_active: true,
      next_frozen_score: 6_000,
    });
  });

  it('floors THB-normalized sale amounts', () => {
    expect(scoreFromFx(10.99, 35.5)).toBe(390);
    expect(scoreFromFx(0, 35.5)).toBeNull();
  });

  it('reuses the frozen score for status-only transitions and immutable FX for amount corrections', () => {
    const previous = {
      score_input_hash: 'same-input',
      fx_currency: 'USD',
      fx_rate_to_thb: 35.25,
      score_conversion_at: new Date('2026-07-15T00:00:00.000Z'),
    };
    expect(
      questScoreComputationStrategy({
        previous,
        score_input_hash: 'same-input',
        currency: 'USD',
        conversion_at: new Date('2026-07-15T00:00:00.000Z'),
      }),
    ).toBe('reuse_score');
    expect(
      questScoreComputationStrategy({
        previous,
        score_input_hash: 'corrected-amount',
        currency: 'USD',
        conversion_at: new Date('2026-07-15T00:00:00.000Z'),
      }),
    ).toBe('reuse_fx');
    expect(
      questScoreComputationStrategy({
        previous,
        score_input_hash: 'corrected-currency',
        currency: 'EUR',
        conversion_at: new Date('2026-07-15T00:00:00.000Z'),
      }),
    ).toBe('quote_fx');
    expect(
      questScoreComputationStrategy({
        previous,
        score_input_hash: 'corrected-date',
        currency: 'USD',
        conversion_at: new Date('2026-07-16T00:00:00.000Z'),
      }),
    ).toBe('quote_fx');
  });

  it('normalizes provider status variants', () => {
    expect(normalizeQuestConversionStatus('Yet To Be Consumed')).toBe(
      'yet_to_consume',
    );
    expect(normalizeQuestConversionStatus('canceled')).toBe('cancelled');
  });

  it('keeps all runtime gates fail closed by default', () => {
    expect(provisionalScoreMode(undefined)).toBe('off');
    expect(provisionalScoreMode('unexpected')).toBe('off');
    expect(provisionalScoreConsumerEnabled(undefined)).toBe(false);
    expect(provisionalScoreConsumerEnabled('TRUE')).toBe(true);
  });

  it.each([
    [
      {
        incoming_payload_hash: 'a',
        incoming_authoritative: false,
      },
      'apply',
    ],
    [
      {
        previous_payload_hash: 'a',
        incoming_payload_hash: 'a',
        incoming_authoritative: false,
      },
      'duplicate',
    ],
    [
      {
        previous_payload_hash: 'a',
        previous_transition_version: 3,
        incoming_payload_hash: 'b',
        incoming_transition_version: 2,
        incoming_authoritative: true,
      },
      'stale',
    ],
    [
      {
        previous_payload_hash: 'a',
        previous_transition_version: 3,
        incoming_payload_hash: 'b',
        incoming_transition_version: 3,
        incoming_authoritative: true,
      },
      'version_conflict',
    ],
    [
      {
        previous_payload_hash: 'a',
        incoming_payload_hash: 'b',
        incoming_authoritative: false,
      },
      'ordering_ambiguous',
    ],
    [
      {
        previous_payload_hash: 'a',
        incoming_payload_hash: 'b',
        incoming_authoritative: true,
      },
      'apply',
    ],
  ])('decides duplicate, stale, and reordered snapshots', (input, expected) => {
    expect(decideQuestScoreSnapshot(input)).toBe(expected);
  });
});
