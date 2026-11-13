import {
  claimFenceRefusal,
  claimMatchState,
  claimRefsByOrderNumber,
  matchClaims,
  unclaimedAttachBlock,
  type ClaimMatch,
  type ClaimRef,
} from './unclaimed-claims';

/**
 * #3108 slice 3: the rules the Unclaimed list and Attach member share. Pure,
 * no I/O. Each refusal is checked in its own order, because the screen names
 * the first one that holds.
 */

const USER = 'aaaaaaaaaaaaaaaaaaaa3516';
const OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const ORDER = '9000000000003516';

/** The same digits as full-width characters, as a phone keyboard types them. */
function fullWidth(digits: string): string {
  return [...digits]
    .map((ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0))
    .join('');
}

function claim(
  claimId: string,
  userId: string,
  overrides: Partial<ClaimRef> = {},
): ClaimRef {
  return {
    claim_id: claimId,
    user_id: userId,
    order_number: ORDER,
    status: 'pending',
    programme: 'Lazada Talent',
    provider_offer_id: 4648,
    filed_at: '2026-10-01T00:00:00.000Z',
    ...overrides,
  };
}

function matchOf(...claims: ClaimRef[]): ClaimMatch {
  return matchClaims([ORDER], new Map([[ORDER, claims]]));
}

/** A `missionorders` document as the claim read returns it. */
function doc(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    _id: 'c1',
    user_id: USER,
    order_id: ORDER,
    status: 'pending',
    offer_snapshot: {
      source: 'involve',
      provider_offer_id: 4648,
      name: 'Lazada Talent',
    },
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    ...overrides,
  };
}

describe('claimRefsByOrderNumber', () => {
  it('keeps only claims with a member and a readable order number, under that number', () => {
    const refs = claimRefsByOrderNumber([
      doc({ _id: 'c1' }),
      doc({ _id: 'c2', status: 'rejected' }),
      doc({ _id: 'c3', user_id: 'user_id:guest' }),
      doc({ _id: 'c4', order_id: 'bad order!!' }),
      doc({ _id: 'c5', order_id: undefined, orderId: undefined }),
    ]);

    expect([...refs.keys()]).toEqual([ORDER]);
    expect(refs.get(ORDER)?.map((ref) => ref.claim_id)).toEqual(['c1']);
  });

  it('maps investigating to under_review and reads the programme, partner offer and filing time', () => {
    const refs = claimRefsByOrderNumber([
      doc({ _id: 'c1', status: 'investigating' }),
    ]);

    expect(refs.get(ORDER)).toEqual([
      {
        claim_id: 'c1',
        user_id: USER,
        order_number: ORDER,
        status: 'under_review',
        programme: 'Lazada Talent',
        provider_offer_id: 4648,
        filed_at: '2026-10-01T00:00:00.000Z',
      },
    ]);
  });

  it('leaves programme, partner offer or filing time null when they are blank, not a whole number or not a date', () => {
    const refs = claimRefsByOrderNumber([
      doc({
        _id: 'c1',
        offer_snapshot: { source: 'involve', provider_offer_id: 0, name: '  ' },
        createdAt: 'not a date',
      }),
    ]);

    expect(refs.get(ORDER)?.[0]).toMatchObject({
      programme: null,
      provider_offer_id: null,
      filed_at: null,
    });
  });

  it('compares the order number folded to NFKC, trimmed and upper case', () => {
    const refs = claimRefsByOrderNumber([
      doc({ _id: 'c1', order_id: `${fullWidth(ORDER)} ` }),
    ]);

    expect(refs.get(ORDER)?.map((ref) => ref.claim_id)).toEqual(['c1']);
  });

  it('falls back to the legacy orderId when order_id is blank', () => {
    const refs = claimRefsByOrderNumber([
      doc({ _id: 'c1', order_id: '   ', orderId: ORDER }),
    ]);

    expect(refs.get(ORDER)?.map((ref) => ref.claim_id)).toEqual(['c1']);
  });
});

describe('matchClaims', () => {
  it('dedupes a claim named under two numbers, sorts by filing time, and lists distinct sorted claimants', () => {
    const early = claim('c1', USER, {
      order_number: 'A1',
      filed_at: '2026-10-01T00:00:00.000Z',
    });
    const mid = claim('c2', USER, {
      order_number: 'C3',
      filed_at: '2026-10-02T00:00:00.000Z',
    });
    const late = claim('c3', OTHER, {
      order_number: 'B2',
      filed_at: '2026-10-03T00:00:00.000Z',
    });

    const match = matchClaims(
      ['A1', 'B2', 'C3'],
      new Map([
        ['A1', [early, late]],
        ['B2', [early]],
        ['C3', [mid]],
      ]),
    );

    expect(match.claims.map((c) => c.claim_id)).toEqual(['c1', 'c2', 'c3']);
    expect(match.claimant_ids).toEqual([USER, OTHER]);
  });

  it('breaks a filing-time tie by claim id', () => {
    const match = matchClaims(
      [ORDER],
      new Map([[ORDER, [claim('c9', USER), claim('c2', OTHER)]]]),
    );

    expect(match.claims.map((c) => c.claim_id)).toEqual(['c2', 'c9']);
  });

  it('is empty when no number has a claim', () => {
    expect(matchClaims([ORDER], new Map())).toEqual({
      claims: [],
      claimant_ids: [],
    });
  });
});

describe('claimFenceRefusal', () => {
  const ask = (over: Partial<Parameters<typeof claimFenceRefusal>[0]> = {}) =>
    claimFenceRefusal({
      orderNumbers: [ORDER],
      orderId: ORDER,
      userId: USER,
      match: matchOf(),
      ...over,
    });

  it('refuses an order with no number before it looks at anything else', () => {
    expect(ask({ orderNumbers: [], match: null })).toBe('no_order_number');
  });

  it('refuses a number that is not on the order, and accepts the same number typed full-width', () => {
    expect(ask({ orderId: '1234567890' })).toBe('order_number_not_on_order');
    expect(ask({ orderId: '' })).toBe('order_number_not_on_order');
    expect(ask({ orderId: `${fullWidth(ORDER)} ` })).toBeNull();
  });

  it('answers claims_unreadable only after the number check', () => {
    expect(ask({ match: null })).toBe('claims_unreadable');
    expect(ask({ match: null, orderId: '1234567890' })).toBe(
      'order_number_not_on_order',
    );
  });

  it('refuses two claimants, even when one of them is the attaching member', () => {
    const both = matchOf(claim('c1', USER), claim('c2', OTHER));

    expect(ask({ match: both })).toBe('claims_conflict');
    expect(ask({ match: both, userId: OTHER })).toBe('claims_conflict');
  });

  it('refuses another member as the one claimant, and compares member ids without case or spaces', () => {
    expect(ask({ match: matchOf(claim('c2', OTHER)) })).toBe(
      'claimed_by_other_member',
    );
    expect(
      ask({
        match: matchOf(claim('c1', USER)),
        userId: ` ${USER.toUpperCase()} `,
      }),
    ).toBeNull();
  });

  it('allows the claimant own claim, and an attach with no claim at all', () => {
    expect(ask({ match: matchOf(claim('c1', USER)) })).toBeNull();
    expect(ask({ match: matchOf() })).toBeNull();
  });
});

describe('unclaimedAttachBlock', () => {
  type Input = Parameters<typeof unclaimedAttachBlock>[0];
  const open: Input = {
    source: 'involve',
    partnerStatus: 'approved',
    awaitingFx: false,
    orderNumbers: [ORDER],
    match: matchOf(),
  };
  const ask = (over: Partial<Input>) =>
    unclaimedAttachBlock({ ...open, ...over });

  it('passes an open Involve row with one claimant or none', () => {
    expect(ask({})).toBeNull();
    expect(ask({ match: matchOf(claim('c1', USER)) })).toBeNull();
    expect(ask({ partnerStatus: 'pending' })).toBeNull();
  });

  it('blocks a row that is not an Involve row, and reads a missing source as Involve', () => {
    expect(ask({ source: 'optimise' })).toBe('not_involve');
    expect(ask({ source: undefined })).toBeNull();
    expect(ask({ source: null })).toBeNull();
  });

  it('blocks a partner rejection, and a partner status it cannot release', () => {
    for (const status of ['rejected', 'reversed', 'cancelled', 'declined']) {
      expect(ask({ partnerStatus: status })).toBe('partner_rejected');
    }
    // Legacy `paid` is approved and attachable (#3095, 12 Nov 2026); a
    // spelling the allowlist does not hold is still unknown.
    expect(ask({ partnerStatus: 'paid' })).toBeNull();
    expect(ask({ partnerStatus: 'Paid' })).toBe('partner_status_unknown');
    expect(ask({ partnerStatus: undefined })).toBe('partner_status_unknown');
  });

  it('blocks a row still waiting for an exchange rate', () => {
    expect(ask({ awaitingFx: true })).toBe('fx_pending');
  });

  it('blocks a row with no order number, then one whose claims could not be read', () => {
    expect(ask({ orderNumbers: [], match: null })).toBe('no_order_number');
    expect(ask({ match: null })).toBe('claims_unreadable');
  });

  it('blocks a row two members claimed', () => {
    expect(ask({ match: matchOf(claim('c1', USER), claim('c2', OTHER)) })).toBe(
      'claims_conflict',
    );
  });

  it('checks in order: source, partner status, exchange rate, order number, then claims', () => {
    const blocked = { orderNumbers: [], match: null, awaitingFx: true };

    expect(
      ask({ ...blocked, source: 'optimise', partnerStatus: 'rejected' }),
    ).toBe('not_involve');
    expect(ask({ ...blocked, partnerStatus: 'rejected' })).toBe(
      'partner_rejected',
    );
    expect(ask({ ...blocked, partnerStatus: undefined })).toBe(
      'partner_status_unknown',
    );
    expect(ask(blocked)).toBe('fx_pending');
    expect(ask({ orderNumbers: [], match: null })).toBe('no_order_number');
  });
});

describe('claimMatchState', () => {
  it('binds each claim by its id, member, status and order number, in match order', () => {
    expect(
      claimMatchState(matchOf(claim('c1', USER, { status: 'under_review' }))),
    ).toEqual([['c1', USER, 'under_review', ORDER]]);
  });
});
