import {
  DUPLICATE_VARIANT_SKU_MESSAGE,
  findDuplicateVariantSku,
  orderHistoryEntryForStatus,
  presentOrderHistory,
} from './commerce-order-history';

describe('commerce order history (#4255)', () => {
  it('maps each stored status to the board step', () => {
    expect(
      orderHistoryEntryForStatus(
        'pending_payment',
        { kind: 'member' },
        null,
        new Date('2026-10-01T00:00:00.000Z'),
      ),
    ).toEqual({
      step: 'made',
      at: new Date('2026-10-01T00:00:00.000Z'),
      actor: { kind: 'member', admin_id: null, label: null },
      note: null,
    });
    expect(
      orderHistoryEntryForStatus('paid', { kind: 'system' }, undefined).step,
    ).toBe('paid');
    expect(
      orderHistoryEntryForStatus(
        'processing',
        { kind: 'admin', admin_id: 'a1', label: 'admin@gogocash.co' },
        '  packing now  ',
      ),
    ).toEqual(
      expect.objectContaining({
        step: 'packing',
        actor: {
          kind: 'admin',
          admin_id: 'a1',
          label: 'admin@gogocash.co',
        },
        note: 'packing now',
      }),
    );
  });

  it('presents an empty list for orders saved before history existed', () => {
    expect(presentOrderHistory(undefined)).toEqual([]);
    expect(presentOrderHistory(null)).toEqual([]);
    expect(presentOrderHistory({})).toEqual([]);
  });

  it('keeps oldest-first rows and drops malformed steps', () => {
    expect(
      presentOrderHistory([
        {
          step: 'made',
          at: '2026-10-01T10:00:00.000Z',
          actor: { kind: 'member' },
          note: null,
        },
        { step: 'bogus', at: '2026-10-02T10:00:00.000Z', actor: {} },
        {
          step: 'paid',
          at: new Date('2026-10-01T11:00:00.000Z'),
          actor: { kind: 'system', admin_id: 'x', label: 'nope' },
          note: '',
        },
      ]),
    ).toEqual([
      {
        step: 'made',
        at: '2026-10-01T10:00:00.000Z',
        actor: { kind: 'member', admin_id: null, label: null },
        note: null,
      },
      {
        step: 'paid',
        at: '2026-10-01T11:00:00.000Z',
        actor: { kind: 'system', admin_id: null, label: null },
        note: null,
      },
    ]);
  });
});

describe('duplicate variant SKU (#4255)', () => {
  it('finds the first repeated size SKU case-insensitively', () => {
    expect(
      findDuplicateVariantSku([
        { sku: 'TEE-S' },
        { sku: 'tee-s' },
        { sku: 'TEE-L' },
      ]),
    ).toBe('tee-s');
    expect(findDuplicateVariantSku([{ sku: 'A' }, { sku: 'B' }])).toBeNull();
    expect(DUPLICATE_VARIANT_SKU_MESSAGE).toMatch(/own SKU/i);
  });
});
