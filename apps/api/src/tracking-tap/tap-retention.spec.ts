import {
  TAP_RETENTION_CONFIRMED_MS,
  TAP_RETENTION_MAX_ORDERS,
  TAP_RETENTION_NO_ORDER_MS,
  TAP_RETENTION_REJECTED_MS,
  nextTapRetention,
  noOrderTapExpiresAt,
  tapOrderStateForStatus,
  type TapRetentionOrder,
} from './tap-retention';

const DAY_MS = 24 * 60 * 60 * 1000;
const T0 = new Date('2026-10-01T00:00:00.000Z');
const later = (days: number) => new Date(T0.getTime() + days * DAY_MS);

describe('tap retention by order status (#3109 B2, owner rule 2 Oct 2026)', () => {
  it('reads a stored status the way the member sees it', () => {
    for (const open of [
      'pending',
      'processing',
      'quarantined',
      '',
      'mystery',
    ]) {
      expect(tapOrderStateForStatus(open)).toBe('open');
    }
    expect(tapOrderStateForStatus(undefined)).toBe('open');
    expect(tapOrderStateForStatus('approved')).toBe('confirmed');
    expect(tapOrderStateForStatus(' PAID ')).toBe('confirmed');
    for (const rejected of ['rejected', 'reversed', 'cancelled', 'declined']) {
      expect(tapOrderStateForStatus(rejected)).toBe('rejected');
    }
  });

  it('keeps a tap that never led to an order for 90 days', () => {
    expect(TAP_RETENTION_NO_ORDER_MS).toBe(90 * DAY_MS);
    expect(noOrderTapExpiresAt(T0)).toEqual(later(90));
  });

  it('keeps the tap with no deadline while its order is Pending', () => {
    const next = nextTapRetention(
      {},
      { key: 'involve:default:1', state: 'open' },
      T0,
    );
    expect(next).toEqual({
      orders: [{ key: 'involve:default:1', state: 'open', at: T0 }],
      hold: false,
      expiresAt: null,
      changed: true,
    });
  });

  it('Confirmed: 30 days after Confirmed. Rejected: 90 days after Rejected', () => {
    expect(TAP_RETENTION_CONFIRMED_MS).toBe(30 * DAY_MS);
    expect(TAP_RETENTION_REJECTED_MS).toBe(90 * DAY_MS);
    const open = [{ key: 'k', state: 'open', at: T0 }];
    expect(
      nextTapRetention(
        { orders: open },
        { key: 'k', state: 'confirmed' },
        later(40),
      ).expiresAt,
    ).toEqual(later(70));
    expect(
      nextTapRetention(
        { orders: open },
        { key: 'k', state: 'rejected' },
        later(40),
      ).expiresAt,
    ).toEqual(later(130));
  });

  it('never sets a deadline while ANY order of the tap is still Pending', () => {
    const orders: TapRetentionOrder[] = [
      { key: 'a', state: 'open', at: T0 },
      { key: 'b', state: 'open', at: T0 },
    ];
    const first = nextTapRetention(
      { orders },
      { key: 'a', state: 'confirmed' },
      later(10),
    );
    expect(first.expiresAt).toBeNull();
    const second = nextTapRetention(
      { orders: first.orders },
      { key: 'b', state: 'rejected' },
      later(20),
    );
    // The later of 10+30 and 20+90.
    expect(second.expiresAt).toEqual(later(110));
  });

  it('a repeated notice keeps the time the order reached its state', () => {
    const orders = [{ key: 'k', state: 'confirmed', at: later(5) }];
    const next = nextTapRetention(
      { orders },
      { key: 'k', state: 'confirmed' },
      later(50),
    );
    expect(next.changed).toBe(false);
    expect(next.expiresAt).toEqual(later(35));
  });

  it('a notice that does not say (null) never changes a known order and lists a new one as Pending', () => {
    const known = [{ key: 'k', state: 'confirmed', at: later(5) }];
    expect(
      nextTapRetention({ orders: known }, { key: 'k', state: null }, later(9)),
    ).toMatchObject({ changed: false, expiresAt: later(35) });
    expect(
      nextTapRetention(
        { orders: known },
        { key: 'new', state: null },
        later(9),
      ),
    ).toMatchObject({ changed: true, expiresAt: null });
  });

  it('fails closed: an unreadable list, a hold, or too many orders keep the tap', () => {
    expect(
      nextTapRetention(
        { orders: 'nope' },
        { key: 'k', state: 'confirmed' },
        T0,
      ),
    ).toMatchObject({ hold: true, expiresAt: null, changed: true });
    expect(
      nextTapRetention(
        { orders: [{ key: 'x', state: 'weird', at: T0 }] },
        { key: 'k', state: 'confirmed' },
        T0,
      ),
    ).toMatchObject({ hold: true, expiresAt: null });
    expect(
      nextTapRetention(
        { orders: [{ key: 'k', state: 'open', at: T0 }], hold: true },
        { key: 'k', state: 'confirmed' },
        T0,
      ),
    ).toMatchObject({ hold: true, expiresAt: null });
    const full = Array.from({ length: TAP_RETENTION_MAX_ORDERS }, (_, i) => ({
      key: `k${i}`,
      state: 'confirmed',
      at: T0,
    }));
    const overflow = nextTapRetention(
      { orders: full },
      { key: 'one-more', state: 'open' },
      T0,
    );
    expect(overflow).toMatchObject({
      hold: true,
      expiresAt: null,
      changed: true,
    });
    expect(overflow.orders).toHaveLength(TAP_RETENTION_MAX_ORDERS);
  });

  it('reads dates stored as strings and keeps the latest entry of a duplicated key', () => {
    const next = nextTapRetention(
      {
        orders: [
          { key: 'k', state: 'open', at: T0.toISOString() },
          { key: 'k', state: 'rejected', at: later(1).toISOString() },
        ],
      },
      { key: 'k', state: 'rejected' },
      later(2),
    );
    expect(next.orders).toEqual([
      { key: 'k', state: 'rejected', at: later(1) },
    ]);
    expect(next.expiresAt).toEqual(later(91));
  });
});
