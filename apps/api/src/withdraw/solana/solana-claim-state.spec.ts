import {
  SOLANA_CLAIM_STATES,
  SOLANA_HOLD_REASONS,
  SOLANA_REVIEW_REASONS,
  type SolanaClaimEvent,
  type SolanaClaimRowFacts,
  type SolanaClaimState,
  type SolanaClaimTransitionId,
  transitionSolanaClaim,
  viewSolanaClaimState,
} from './solana-claim-state';

/** A row whose facts satisfy every condition unless a case overrides them. */
const FACTS: Omit<SolanaClaimRowFacts, 'state'> = {
  leaseLive: false,
  attemptsUsed: 1,
  liveAttempts: 0,
  attemptLimit: 5,
  receiptSeen: false,
  reviewReason: 'attempts_exhausted',
};

function row(
  state: SolanaClaimState | null,
  overrides: Partial<Omit<SolanaClaimRowFacts, 'state'>> = {},
): SolanaClaimRowFacts {
  return { ...FACTS, ...overrides, state };
}

const ALL_STATES: Array<SolanaClaimState | null> = [
  null,
  ...SOLANA_CLAIM_STATES,
];

type Allowed = Partial<
  Record<
    SolanaClaimState | 'none',
    { to: SolanaClaimState; id: SolanaClaimTransitionId }
  >
>;

/**
 * Contract §8.2, transcribed: for every event type, the event with payload and
 * row facts that satisfy its condition, and the only (from -> to) moves it may
 * make. Typed as a Record over the event union, so adding an event type
 * without a row here fails the typecheck.
 */
const MATRIX: Record<
  SolanaClaimEvent['type'],
  {
    event: SolanaClaimEvent;
    facts?: Partial<Omit<SolanaClaimRowFacts, 'state'>>;
    allowed: Allowed;
  }
> = {
  intake_committed: {
    event: { type: 'intake_committed' },
    allowed: { none: { to: 'reserved', id: 'T1' } },
  },
  lease_acquired: {
    event: { type: 'lease_acquired', due: true, railOpen: true },
    allowed: { reserved: { to: 'sending', id: 'T2' } },
  },
  send_held: {
    event: { type: 'send_held', holdReason: 'program_paused' },
    allowed: { sending: { to: 'reserved', id: 'T3' } },
  },
  attempt_persisted: {
    event: { type: 'attempt_persisted' },
    facts: { leaseLive: true },
    allowed: { sending: { to: 'submitted', id: 'T4' } },
  },
  receipt_seen: {
    event: { type: 'receipt_seen' },
    allowed: { sending: { to: 'submitted', id: 'T5' } },
  },
  send_review: {
    event: { type: 'send_review', reviewReason: 'account_blocked' },
    allowed: { sending: { to: 'needs_review', id: 'T6' } },
  },
  lease_expired: {
    event: { type: 'lease_expired' },
    allowed: { sending: { to: 'reserved', id: 'T8' } },
  },
  receipt_finalized: {
    event: { type: 'receipt_finalized' },
    allowed: {
      reserved: { to: 'finalized', id: 'T12' },
      sending: { to: 'finalized', id: 'T12' },
      submitted: { to: 'finalized', id: 'T9' },
      needs_review: { to: 'finalized', id: 'T12' },
    },
  },
  attempts_dead: {
    event: { type: 'attempts_dead', holdReason: null, failureClass: null },
    allowed: { submitted: { to: 'reserved', id: 'T10' } },
  },
  reconcile_review: {
    event: { type: 'reconcile_review', reviewReason: 'receipt_mismatch' },
    allowed: { submitted: { to: 'needs_review', id: 'T11' } },
  },
  admin_reverify: {
    event: { type: 'admin_reverify', finding: { type: 'receipt_finalized' } },
    allowed: {
      reserved: { to: 'finalized', id: 'T13' },
      sending: { to: 'finalized', id: 'T13' },
      submitted: { to: 'finalized', id: 'T13' },
      needs_review: { to: 'finalized', id: 'T13' },
    },
  },
  admin_retry: {
    event: {
      type: 'admin_retry',
      payoutIdAcknowledged: true,
      railUnavailable: null,
    },
    allowed: { needs_review: { to: 'reserved', id: 'T14' } },
  },
  admin_cancel: {
    event: {
      type: 'admin_cancel',
      cluster: 'devnet',
      tupleAcknowledged: true,
      railUnavailable: null,
      releaseProofPassed: true,
    },
    allowed: {
      reserved: { to: 'released', id: 'T15' },
      needs_review: { to: 'released', id: 'T15' },
      submitted: { to: 'released', id: 'T15' },
    },
  },
};

const PAIRS = Object.entries(MATRIX).flatMap(([type, spec]) =>
  ALL_STATES.map((state) => ({
    type,
    state,
    label: state ?? '(no row)',
    spec,
  })),
);

describe('transitionSolanaClaim — every (state, event) pair (contract §8.2)', () => {
  it('covers all 7 x 13 pairs', () => {
    expect(PAIRS).toHaveLength(ALL_STATES.length * 13);
  });

  it.each(PAIRS)(
    'transitionSolanaClaim > from $label on $type > then only the §8.2 moves are allowed',
    ({ state, spec }) => {
      const expected = spec.allowed[state ?? 'none'];
      const result = transitionSolanaClaim(row(state, spec.facts), spec.event);
      if (expected) {
        expect(result).toMatchObject({
          ok: true,
          id: expected.id,
          from: state,
          to: expected.to,
          changed: true,
        });
      } else {
        expect(result).toEqual({ ok: false, reason: 'invalid_from_state' });
      }
    },
  );

  it.each(['finalized', 'released'] as const)(
    'transitionSolanaClaim > from the terminal state %s > then no event of any kind has an exit',
    (state) => {
      for (const spec of Object.values(MATRIX)) {
        for (const leaseLive of [false, true]) {
          expect(
            transitionSolanaClaim(row(state, { leaseLive }), spec.event),
          ).toMatchObject({ ok: false });
        }
      }
    },
  );
});

describe('transitionSolanaClaim — conditions and field effects', () => {
  it('T1 > creates the reservation with no hold or review reason', () => {
    expect(
      transitionSolanaClaim(row(null), { type: 'intake_committed' }),
    ).toEqual({
      ok: true,
      id: 'T1',
      from: null,
      to: 'reserved',
      changed: true,
      holdReason: 'unset',
      reviewReason: 'unset',
    });
  });

  describe('T2 lease_acquired', () => {
    const event: SolanaClaimEvent = {
      type: 'lease_acquired',
      due: true,
      railOpen: true,
    };

    it('T2 > leaves both reasons unchanged', () => {
      expect(transitionSolanaClaim(row('reserved'), event)).toMatchObject({
        holdReason: 'keep',
        reviewReason: 'keep',
      });
    });

    it('T2 > given a live lease > then lease_live', () => {
      expect(
        transitionSolanaClaim(row('reserved', { leaseLive: true }), event),
      ).toEqual({ ok: false, reason: 'lease_live' });
    });

    it('T2 > given solana_next_attempt_at in the future > then not_due', () => {
      expect(
        transitionSolanaClaim(row('reserved'), { ...event, due: false }),
      ).toEqual({ ok: false, reason: 'not_due' });
    });

    it('T2 > given a closed brake, set latch or incomplete config > then rail_closed', () => {
      expect(
        transitionSolanaClaim(row('reserved'), { ...event, railOpen: false }),
      ).toEqual({ ok: false, reason: 'rail_closed' });
    });
  });

  describe('T3 send_held', () => {
    it.each(SOLANA_HOLD_REASONS)(
      'T3 > given the hold %s > then the row returns to reserved with that hold',
      (holdReason) => {
        expect(
          transitionSolanaClaim(row('sending'), {
            type: 'send_held',
            holdReason,
          }),
        ).toMatchObject({
          ok: true,
          id: 'T3',
          to: 'reserved',
          holdReason,
          reviewReason: 'keep',
        });
      },
    );

    it('T3 > given a retry-class simulation with no hold > then the hold reason is unset', () => {
      expect(
        transitionSolanaClaim(row('sending'), {
          type: 'send_held',
          holdReason: null,
        }),
      ).toMatchObject({ ok: true, id: 'T3', holdReason: 'unset' });
    });

    it('T3 > given an unknown hold reason > then reason_not_allowed', () => {
      expect(
        transitionSolanaClaim(row('sending'), {
          type: 'send_held',
          holdReason: 'receipt_mismatch' as never,
        }),
      ).toEqual({ ok: false, reason: 'reason_not_allowed' });
    });
  });

  describe('T4 attempt_persisted', () => {
    it('T4 > given the sender holds a live lease > then submitted, reasons unchanged', () => {
      expect(
        transitionSolanaClaim(row('sending', { leaseLive: true }), {
          type: 'attempt_persisted',
        }),
      ).toMatchObject({
        ok: true,
        id: 'T4',
        to: 'submitted',
        holdReason: 'keep',
        reviewReason: 'keep',
      });
    });

    it('T4 > given an expired lease > then lease_not_live and nothing may be broadcast', () => {
      expect(
        transitionSolanaClaim(row('sending', { leaseLive: false }), {
          type: 'attempt_persisted',
        }),
      ).toEqual({ ok: false, reason: 'lease_not_live' });
    });
  });

  it('T5 > the receipt-exists shortcut leaves both reasons unchanged', () => {
    expect(
      transitionSolanaClaim(row('sending'), { type: 'receipt_seen' }),
    ).toMatchObject({
      ok: true,
      id: 'T5',
      holdReason: 'keep',
      reviewReason: 'keep',
    });
  });

  describe('T6 send_review', () => {
    const allowed = [
      'account_blocked',
      'allowlist_removed',
      'consent_invalid',
      'attempts_exhausted',
      'simulation_rejected',
      'deployment_mismatch',
    ] as const;

    it.each(allowed)(
      'T6 > given %s > then needs_review with that reason',
      (reviewReason) => {
        expect(
          transitionSolanaClaim(row('sending'), {
            type: 'send_review',
            reviewReason,
          }),
        ).toMatchObject({
          ok: true,
          id: 'T6',
          to: 'needs_review',
          holdReason: 'keep',
          reviewReason,
        });
      },
    );

    it.each(
      SOLANA_REVIEW_REASONS.filter(
        (reason) => !(allowed as readonly string[]).includes(reason),
      ),
    )(
      'T6 > given the reconciler-only reason %s > then reason_not_allowed',
      (reviewReason) => {
        expect(
          transitionSolanaClaim(row('sending'), {
            type: 'send_review',
            reviewReason,
          }),
        ).toEqual({ ok: false, reason: 'reason_not_allowed' });
      },
    );
  });

  describe('T7 / T8 lease_expired', () => {
    it('T7 > given an expired lease and a live attempt > then submitted', () => {
      expect(
        transitionSolanaClaim(row('sending', { liveAttempts: 1 }), {
          type: 'lease_expired',
        }),
      ).toMatchObject({
        ok: true,
        id: 'T7',
        to: 'submitted',
        holdReason: 'keep',
        reviewReason: 'keep',
      });
    });

    it('T8 > given an expired lease and no live attempt > then reserved with the hold unset', () => {
      expect(
        transitionSolanaClaim(row('sending', { attemptsUsed: 0 }), {
          type: 'lease_expired',
        }),
      ).toMatchObject({
        ok: true,
        id: 'T8',
        to: 'reserved',
        holdReason: 'unset',
        reviewReason: 'keep',
      });
    });

    it('T7/T8 > given a lease that is still live > then lease_live', () => {
      expect(
        transitionSolanaClaim(row('sending', { leaseLive: true }), {
          type: 'lease_expired',
        }),
      ).toEqual({ ok: false, reason: 'lease_live' });
    });
  });

  describe('T9 / T12 receipt_finalized', () => {
    it.each(['reserved', 'sending', 'submitted'] as const)(
      'T9/T12 > from %s > then the hold reason is unset and the review reason untouched',
      (state) => {
        expect(
          transitionSolanaClaim(row(state, { leaseLive: true }), {
            type: 'receipt_finalized',
          }),
        ).toMatchObject({
          ok: true,
          to: 'finalized',
          holdReason: 'unset',
          reviewReason: 'keep',
        });
      },
    );

    it('T12 > from needs_review > then both reasons are unset', () => {
      expect(
        transitionSolanaClaim(row('needs_review'), {
          type: 'receipt_finalized',
        }),
      ).toMatchObject({
        ok: true,
        id: 'T12',
        holdReason: 'unset',
        reviewReason: 'unset',
      });
    });
  });

  describe('T10 / T11 attempts_dead', () => {
    it('T10 > given every attempt dead under the limit and a hold > then reserved with that hold', () => {
      expect(
        transitionSolanaClaim(row('submitted', { attemptsUsed: 4 }), {
          type: 'attempts_dead',
          holdReason: 'day_cap',
          failureClass: null,
        }),
      ).toMatchObject({
        ok: true,
        id: 'T10',
        to: 'reserved',
        holdReason: 'day_cap',
        reviewReason: 'keep',
      });
    });

    it('T10 > given no hold > then the hold reason is unset', () => {
      expect(
        transitionSolanaClaim(row('submitted'), {
          type: 'attempts_dead',
          holdReason: null,
          failureClass: null,
        }),
      ).toMatchObject({ ok: true, id: 'T10', holdReason: 'unset' });
    });

    it.each([
      [5, 5],
      [6, 5],
      [10, 10],
    ])(
      'T11 > given %i attempts used of a limit of %i > then needs_review attempts_exhausted',
      (attemptsUsed, attemptLimit) => {
        expect(
          transitionSolanaClaim(
            row('submitted', { attemptsUsed, attemptLimit }),
            {
              type: 'attempts_dead',
              holdReason: 'rpc_error',
              failureClass: null,
            },
          ),
        ).toMatchObject({
          ok: true,
          id: 'T11',
          to: 'needs_review',
          holdReason: 'keep',
          reviewReason: 'attempts_exhausted',
        });
      },
    );

    it('T10 > given solana_receipt_seen_at set (T5) > then receipt_seen, never back to reserved', () => {
      expect(
        transitionSolanaClaim(row('submitted', { receiptSeen: true }), {
          type: 'attempts_dead',
          holdReason: null,
          failureClass: null,
        }),
      ).toEqual({ ok: false, reason: 'receipt_seen' });
    });

    it('T10 > given zero attempts > then no_attempts', () => {
      expect(
        transitionSolanaClaim(row('submitted', { attemptsUsed: 0 }), {
          type: 'attempts_dead',
          holdReason: null,
          failureClass: null,
        }),
      ).toEqual({ ok: false, reason: 'no_attempts' });
    });

    it('T10 > given a live attempt > then attempt_live', () => {
      expect(
        transitionSolanaClaim(
          row('submitted', { attemptsUsed: 2, liveAttempts: 1 }),
          { type: 'attempts_dead', holdReason: null, failureClass: null },
        ),
      ).toEqual({ ok: false, reason: 'attempt_live' });
    });

    it('T10 > given an unknown hold reason > then reason_not_allowed', () => {
      expect(
        transitionSolanaClaim(row('submitted'), {
          type: 'attempts_dead',
          holdReason: 'nope' as never,
          failureClass: null,
        }),
      ).toEqual({ ok: false, reason: 'reason_not_allowed' });
    });

    // §9.2 "every attempt is dead": a failed status classed needs_review or
    // bug (§9.1) gives T11, never a resend through T10. §8.2 does not name the
    // review reason; the §9.1 sender table uses simulation_rejected.
    it.each(['needs_review', 'bug'] as const)(
      'T11 > given a failed attempt of class %s under the limit > then needs_review simulation_rejected, never back to reserved',
      (failureClass) => {
        expect(
          transitionSolanaClaim(row('submitted', { attemptsUsed: 1 }), {
            type: 'attempts_dead',
            holdReason: null,
            failureClass,
          }),
        ).toEqual({
          ok: true,
          id: 'T11',
          from: 'submitted',
          to: 'needs_review',
          changed: true,
          holdReason: 'keep',
          reviewReason: 'simulation_rejected',
        });
      },
    );

    it('T11 > given a review-class failure at the attempt limit > then the failure reason wins over attempts_exhausted', () => {
      expect(
        transitionSolanaClaim(row('submitted', { attemptsUsed: 5 }), {
          type: 'attempts_dead',
          holdReason: null,
          failureClass: 'needs_review',
        }),
      ).toMatchObject({
        ok: true,
        id: 'T11',
        reviewReason: 'simulation_rejected',
      });
    });

    it('T11 > given a review-class failure and a hold > then the review class wins', () => {
      expect(
        transitionSolanaClaim(row('submitted'), {
          type: 'attempts_dead',
          holdReason: 'day_cap',
          failureClass: 'bug',
        }),
      ).toMatchObject({
        ok: true,
        id: 'T11',
        to: 'needs_review',
        holdReason: 'keep',
        reviewReason: 'simulation_rejected',
      });
    });

    it.each([
      [{ receiptSeen: true }, 'receipt_seen'],
      [{ attemptsUsed: 0 }, 'no_attempts'],
      [{ attemptsUsed: 2, liveAttempts: 1 }, 'attempt_live'],
    ] as const)(
      'T11 > given a review-class failure but the row facts %p > then %s, the T10 preconditions still apply',
      (facts, reason) => {
        expect(
          transitionSolanaClaim(row('submitted', facts), {
            type: 'attempts_dead',
            holdReason: null,
            failureClass: 'needs_review',
          }),
        ).toEqual({ ok: false, reason });
      },
    );

    it.each(['retry', 'hold', 'config', 'nope'])(
      'T11 > given the failure class %s (not a review class) > then reason_not_allowed',
      (failureClass) => {
        expect(
          transitionSolanaClaim(row('submitted'), {
            type: 'attempts_dead',
            holdReason: null,
            failureClass: failureClass as never,
          }),
        ).toEqual({ ok: false, reason: 'reason_not_allowed' });
      },
    );
  });

  describe('T11 reconcile_review', () => {
    const allowed = [
      'receipt_mismatch',
      'inconsistent_rpc',
      'deployment_mismatch',
    ] as const;

    it.each(allowed)(
      'T11 > given %s > then needs_review with that reason',
      (reviewReason) => {
        expect(
          transitionSolanaClaim(row('submitted'), {
            type: 'reconcile_review',
            reviewReason,
          }),
        ).toMatchObject({
          ok: true,
          id: 'T11',
          to: 'needs_review',
          holdReason: 'keep',
          reviewReason,
        });
      },
    );

    it.each(
      SOLANA_REVIEW_REASONS.filter(
        (reason) => !(allowed as readonly string[]).includes(reason),
      ),
    )('T11 > given %s > then reason_not_allowed', (reviewReason) => {
      expect(
        transitionSolanaClaim(row('submitted'), {
          type: 'reconcile_review',
          reviewReason,
        }),
      ).toEqual({ ok: false, reason: 'reason_not_allowed' });
    });
  });

  describe('T13 admin_reverify', () => {
    const reverify = (
      finding: Extract<SolanaClaimEvent, { type: 'admin_reverify' }>['finding'],
    ): SolanaClaimEvent => ({ type: 'admin_reverify', finding });

    it('T13 > given a live lease > then lease_live (409)', () => {
      expect(
        transitionSolanaClaim(
          row('sending', { leaseLive: true }),
          reverify({ type: 'receipt_finalized' }),
        ),
      ).toEqual({ ok: false, reason: 'lease_live' });
    });

    it('T13 > given an RPC error > then outcome_unknown and nothing changes', () => {
      expect(
        transitionSolanaClaim(
          row('submitted'),
          reverify({ type: 'rpc_error' }),
        ),
      ).toEqual({ ok: false, reason: 'outcome_unknown' });
    });

    it.each(['reserved', 'sending', 'submitted', 'needs_review'] as const)(
      'T13 > from %s with nothing to change > then a no-op success',
      (state) => {
        expect(
          transitionSolanaClaim(row(state), reverify({ type: 'no_change' })),
        ).toEqual({
          ok: true,
          id: 'T13',
          from: state,
          to: state,
          changed: false,
          holdReason: 'keep',
          reviewReason: 'keep',
        });
      },
    );

    it('T13 > from needs_review with a finalized receipt > then finalized with both reasons unset', () => {
      expect(
        transitionSolanaClaim(
          row('needs_review'),
          reverify({ type: 'receipt_finalized' }),
        ),
      ).toMatchObject({
        ok: true,
        id: 'T13',
        to: 'finalized',
        changed: true,
        holdReason: 'unset',
        reviewReason: 'unset',
      });
    });

    it.each([
      [{ type: 'attempts_dead', holdReason: null, failureClass: null }],
      [{ type: 'reconcile_review', reviewReason: 'receipt_mismatch' }],
      [{ type: 'lease_expired' }],
    ] as const)(
      'T13 > from needs_review with the finding %p > then the row stays in needs_review',
      (finding) => {
        expect(
          transitionSolanaClaim(row('needs_review'), reverify(finding)),
        ).toMatchObject({
          ok: true,
          id: 'T13',
          to: 'needs_review',
          changed: false,
          reviewReason: 'keep',
        });
      },
    );

    it('T13 > from submitted with every attempt dead > then reserved with the hold', () => {
      expect(
        transitionSolanaClaim(
          row('submitted'),
          reverify({
            type: 'attempts_dead',
            holdReason: 'vault_low',
            failureClass: null,
          }),
        ),
      ).toMatchObject({
        ok: true,
        id: 'T13',
        to: 'reserved',
        holdReason: 'vault_low',
      });
    });

    it('T13 > from submitted at the attempt limit > then needs_review attempts_exhausted', () => {
      expect(
        transitionSolanaClaim(
          row('submitted', { attemptsUsed: 5 }),
          reverify({
            type: 'attempts_dead',
            holdReason: null,
            failureClass: null,
          }),
        ),
      ).toMatchObject({
        ok: true,
        id: 'T13',
        to: 'needs_review',
        reviewReason: 'attempts_exhausted',
      });
    });

    it('T13 > from submitted with a receipt mismatch > then needs_review', () => {
      expect(
        transitionSolanaClaim(
          row('submitted'),
          reverify({
            type: 'reconcile_review',
            reviewReason: 'receipt_mismatch',
          }),
        ),
      ).toMatchObject({
        ok: true,
        id: 'T13',
        to: 'needs_review',
        reviewReason: 'receipt_mismatch',
      });
    });

    it('T13 > from sending with an expired lease and no live attempt > then reserved', () => {
      expect(
        transitionSolanaClaim(
          row('sending', { attemptsUsed: 0 }),
          reverify({ type: 'lease_expired' }),
        ),
      ).toMatchObject({
        ok: true,
        id: 'T13',
        to: 'reserved',
        holdReason: 'unset',
      });
    });

    it('T13 > from sending with a live attempt > then no change (only the reconciler applies T7)', () => {
      expect(
        transitionSolanaClaim(
          row('sending', { liveAttempts: 1 }),
          reverify({ type: 'lease_expired' }),
        ),
      ).toMatchObject({ ok: true, id: 'T13', to: 'sending', changed: false });
    });

    it('T13 > from submitted with a failed review-class attempt > then needs_review simulation_rejected', () => {
      expect(
        transitionSolanaClaim(
          row('submitted'),
          reverify({
            type: 'attempts_dead',
            holdReason: null,
            failureClass: 'needs_review',
          }),
        ),
      ).toMatchObject({
        ok: true,
        id: 'T13',
        to: 'needs_review',
        reviewReason: 'simulation_rejected',
      });
    });

    // §7.3: reverify answers 409 only for a live lease or a terminal row. When
    // the reconciler's conditions for the finding do not hold, the reconciler
    // read path changes nothing, so reverify is a no-op, never applied.
    it.each([
      [
        'reserved',
        {},
        { type: 'attempts_dead', holdReason: null, failureClass: null },
      ],
      ['reserved', {}, { type: 'lease_expired' }],
      [
        'reserved',
        {},
        { type: 'reconcile_review', reviewReason: 'inconsistent_rpc' },
      ],
      [
        'sending',
        {},
        { type: 'attempts_dead', holdReason: null, failureClass: null },
      ],
      [
        'submitted',
        { receiptSeen: true },
        { type: 'attempts_dead', holdReason: null, failureClass: null },
      ],
      [
        'submitted',
        { attemptsUsed: 0 },
        { type: 'attempts_dead', holdReason: null, failureClass: null },
      ],
      [
        'submitted',
        { liveAttempts: 1 },
        {
          type: 'attempts_dead',
          holdReason: null,
          failureClass: 'needs_review',
        },
      ],
      ['submitted', {}, { type: 'lease_expired' }],
    ] as const)(
      'T13 > from %s with facts %p and a finding %p whose conditions do not hold > then no change',
      (state, facts, finding) => {
        expect(
          transitionSolanaClaim(row(state, facts), reverify(finding)),
        ).toEqual({
          ok: true,
          id: 'T13',
          from: state,
          to: state,
          changed: false,
          holdReason: 'keep',
          reviewReason: 'keep',
        });
      },
    );

    it.each([
      [{ type: 'reconcile_review', reviewReason: 'account_blocked' }],
      [{ type: 'attempts_dead', holdReason: 'nope', failureClass: null }],
      [{ type: 'attempts_dead', holdReason: null, failureClass: 'retry' }],
    ])(
      'T13 > from submitted with the malformed finding %p > then reason_not_allowed (a caller bug)',
      (finding) => {
        expect(
          transitionSolanaClaim(row('submitted'), reverify(finding as never)),
        ).toEqual({ ok: false, reason: 'reason_not_allowed' });
      },
    );
  });

  describe('T14 admin_retry', () => {
    const retry: SolanaClaimEvent = {
      type: 'admin_retry',
      payoutIdAcknowledged: true,
      railUnavailable: null,
    };

    it('T14 > returns the row to reserved with both reasons unset', () => {
      expect(transitionSolanaClaim(row('needs_review'), retry)).toEqual({
        ok: true,
        id: 'T14',
        from: 'needs_review',
        to: 'reserved',
        changed: true,
        holdReason: 'unset',
        reviewReason: 'unset',
      });
    });

    it.each([
      'attempts_exhausted',
      'account_blocked',
      'allowlist_removed',
      'simulation_rejected',
    ] as const)(
      'T14 > given the review reason %s > then retry is allowed',
      (reviewReason) => {
        expect(
          transitionSolanaClaim(row('needs_review', { reviewReason }), retry),
        ).toMatchObject({ ok: true, id: 'T14' });
      },
    );

    it.each([
      'receipt_mismatch',
      'consent_invalid',
      'inconsistent_rpc',
      'deployment_mismatch',
    ] as const)(
      'T14 > given the review reason %s > then review_reason_not_retryable (D-S4)',
      (reviewReason) => {
        expect(
          transitionSolanaClaim(row('needs_review', { reviewReason }), retry),
        ).toEqual({ ok: false, reason: 'review_reason_not_retryable' });
      },
    );

    // §8.2 notes: every move into needs_review sets the review reason, so a
    // missing or unknown one was written outside the state machine. Fail closed.
    it.each([null, 'nope'])(
      'T14 > given the stored review reason %p > then review_reason_not_retryable',
      (reviewReason) => {
        expect(
          transitionSolanaClaim(
            row('needs_review', { reviewReason: reviewReason as never }),
            retry,
          ),
        ).toEqual({ ok: false, reason: 'review_reason_not_retryable' });
      },
    );

    it('T14 > given a live lease > then lease_live', () => {
      expect(
        transitionSolanaClaim(row('needs_review', { leaseLive: true }), retry),
      ).toEqual({ ok: false, reason: 'lease_live' });
    });

    it('T14 > given an attempt that is not proven dead > then attempt_live', () => {
      expect(
        transitionSolanaClaim(row('needs_review', { liveAttempts: 1 }), retry),
      ).toEqual({ ok: false, reason: 'attempt_live' });
    });

    it('T14 > given a different acknowledged payout_id > then ack_mismatch, checked before the rail', () => {
      expect(
        transitionSolanaClaim(row('needs_review'), {
          ...retry,
          payoutIdAcknowledged: false,
          railUnavailable: 'paused',
        }),
      ).toEqual({ ok: false, reason: 'ack_mismatch' });
    });

    it.each(['disabled', 'paused', 'maintenance'] as const)(
      'T14 > given the rail unavailable (%s) > then rail_unavailable with that reason',
      (railUnavailable) => {
        expect(
          transitionSolanaClaim(row('needs_review'), {
            ...retry,
            railUnavailable,
          }),
        ).toEqual({
          ok: false,
          reason: 'rail_unavailable',
          unavailableReason: railUnavailable,
        });
      },
    );
  });

  describe('T15 admin_cancel', () => {
    const cancel: SolanaClaimEvent = {
      type: 'admin_cancel',
      cluster: 'devnet',
      tupleAcknowledged: true,
      railUnavailable: null,
      releaseProofPassed: true,
    };

    it.each(['reserved', 'submitted'] as const)(
      'T15 > from %s > then released with the hold unset and the review reason untouched',
      (state) => {
        expect(transitionSolanaClaim(row(state), cancel)).toMatchObject({
          ok: true,
          id: 'T15',
          to: 'released',
          holdReason: 'unset',
          reviewReason: 'keep',
        });
      },
    );

    it('T15 > from needs_review > then released with both reasons unset', () => {
      expect(transitionSolanaClaim(row('needs_review'), cancel)).toMatchObject({
        ok: true,
        id: 'T15',
        holdReason: 'unset',
        reviewReason: 'unset',
      });
    });

    it.each(['reserved', 'needs_review', 'submitted', 'finalized'] as const)(
      'T15 > on mainnet from %s > then release_not_provable with mainnet_release_disabled',
      (state) => {
        expect(
          transitionSolanaClaim(row(state), { ...cancel, cluster: 'mainnet' }),
        ).toEqual({
          ok: false,
          reason: 'release_not_provable',
          failedConditions: ['mainnet_release_disabled'],
        });
      },
    );

    it.each(['reserved', 'needs_review', 'submitted'] as const)(
      'T15 > from %s with a live lease > then lease_live',
      (state) => {
        expect(
          transitionSolanaClaim(row(state, { leaseLive: true }), cancel),
        ).toEqual({ ok: false, reason: 'lease_live' });
      },
    );

    it('T15 > from submitted with an attempt not proven dead > then attempt_live', () => {
      expect(
        transitionSolanaClaim(row('submitted', { liveAttempts: 1 }), cancel),
      ).toEqual({ ok: false, reason: 'attempt_live' });
    });

    it.each(['reserved', 'needs_review'] as const)(
      'T15 > from %s with a live attempt > then the release proof alone decides',
      (state) => {
        expect(
          transitionSolanaClaim(row(state, { liveAttempts: 1 }), cancel),
        ).toMatchObject({ ok: true, id: 'T15' });
        expect(
          transitionSolanaClaim(row(state, { liveAttempts: 1 }), {
            ...cancel,
            releaseProofPassed: false,
          }),
        ).toEqual({ ok: false, reason: 'release_not_provable' });
      },
    );

    it('T15 > given a different acknowledged tuple > then ack_mismatch, checked before the rail', () => {
      expect(
        transitionSolanaClaim(row('reserved'), {
          ...cancel,
          tupleAcknowledged: false,
          railUnavailable: 'maintenance',
        }),
      ).toEqual({ ok: false, reason: 'ack_mismatch' });
    });

    it.each(['disabled', 'paused', 'maintenance'] as const)(
      'T15 > given the rail unavailable (%s) > then rail_unavailable, checked before the proof',
      (railUnavailable) => {
        expect(
          transitionSolanaClaim(row('reserved'), {
            ...cancel,
            railUnavailable,
            releaseProofPassed: false,
          }),
        ).toEqual({
          ok: false,
          reason: 'rail_unavailable',
          unavailableReason: railUnavailable,
        });
      },
    );

    it('T15 > given a failed release proof > then release_not_provable', () => {
      expect(
        transitionSolanaClaim(row('reserved'), {
          ...cancel,
          releaseProofPassed: false,
        }),
      ).toEqual({ ok: false, reason: 'release_not_provable' });
    });
  });
});

describe('transitionSolanaClaim — unknown input', () => {
  it('transitionSolanaClaim > given an event type outside §8.2 > then it throws', () => {
    expect(() =>
      transitionSolanaClaim(row('reserved'), { type: 'bogus' } as never),
    ).toThrow(/Unknown Solana claim event/);
  });

  it('transitionSolanaClaim > given a reverify finding outside §8.2 > then it throws', () => {
    expect(() =>
      transitionSolanaClaim(row('submitted'), {
        type: 'admin_reverify',
        finding: { type: 'bogus' } as never,
      }),
    ).toThrow(/Unknown Solana reconciler event/);
  });
});

describe('viewSolanaClaimState (contract §8.3)', () => {
  it.each([
    ['reserved', 'processing', 'pending', false],
    ['sending', 'processing', 'pending', false],
    ['submitted', 'processing', 'pending', false],
    ['needs_review', 'processing', 'pending', false],
    ['finalized', 'paid', 'paid', true],
    ['released', 'cancelled', 'rejected', true],
  ] as const)(
    'viewSolanaClaimState > given %s > then display %s, ledger %s, terminal %s',
    (state, displayState, ledgerStatus, terminal) => {
      expect(viewSolanaClaimState(state)).toEqual({
        display_state: displayState,
        ledger_status: ledgerStatus,
        terminal,
      });
    },
  );

  it('viewSolanaClaimState > given a value outside §8.1 > then it throws', () => {
    expect(() => viewSolanaClaimState('paid' as never)).toThrow(/claim state/);
  });
});
