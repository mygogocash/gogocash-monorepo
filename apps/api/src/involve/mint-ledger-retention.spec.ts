import {
  mintLedgerRetentionMode,
  nextMintLedgerExpiry,
  relinkedOrderOfferIds,
} from './mint-ledger-retention';

const NOW = new Date('2026-10-29T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(NOW.getTime() + days * DAY);

describe('mintLedgerRetentionMode (#3109)', () => {
  it('is off when unset', () => {
    expect(mintLedgerRetentionMode(undefined)).toBe('off');
  });

  it.each(['true', '0', ' 1', 'yes', '', 'DRY-RUN'])(
    'is off for %p, so a typo cannot write',
    (raw) => {
      expect(mintLedgerRetentionMode(raw)).toBe('off');
    },
  );

  it('writes only for the literal 1, and only counts for dry-run', () => {
    expect(mintLedgerRetentionMode('1')).toBe('apply');
    expect(mintLedgerRetentionMode('dry-run')).toBe('dry-run');
  });
});

describe('nextMintLedgerExpiry (#3109, D28)', () => {
  const row = { createdAt: at(-88), expiresAt: at(2), now: NOW };

  it('leaves a row with no order to expire as today', () => {
    expect(nextMintLedgerExpiry({ ...row, orders: [] })).toBeNull();
  });

  it('keeps a row 7 more days while an order is Pending', () => {
    expect(
      nextMintLedgerExpiry({
        ...row,
        orders: [{ state: 'open', at: at(-80) }],
      }),
    ).toEqual(at(7));
  });

  it('keeps a row 30 days after its order was Confirmed', () => {
    expect(
      nextMintLedgerExpiry({
        ...row,
        orders: [{ state: 'confirmed', at: at(-10) }],
      }),
    ).toEqual(at(20));
  });

  it('keeps a row 90 days after its order was Rejected', () => {
    expect(
      nextMintLedgerExpiry({
        ...row,
        orders: [{ state: 'rejected', at: at(-10) }],
      }),
    ).toEqual(at(80));
  });

  it('takes the latest deadline of several orders, and a Pending order never shortens a final one', () => {
    expect(
      nextMintLedgerExpiry({
        ...row,
        orders: [
          { state: 'confirmed', at: at(-1) },
          { state: 'rejected', at: at(-70) },
        ],
      }),
    ).toEqual(at(29));
    expect(
      nextMintLedgerExpiry({
        ...row,
        orders: [
          { state: 'rejected', at: at(-1) },
          { state: 'open', at: at(-50) },
        ],
      }),
    ).toEqual(at(89));
  });

  it('never keeps a row past 2 years after it was made', () => {
    expect(
      nextMintLedgerExpiry({
        createdAt: at(-728),
        expiresAt: at(1),
        now: NOW,
        orders: [{ state: 'open', at: at(-700) }],
      }),
    ).toEqual(at(2));
    expect(
      nextMintLedgerExpiry({
        createdAt: at(-731),
        expiresAt: at(1),
        now: NOW,
        orders: [{ state: 'open', at: at(-700) }],
      }),
    ).toBeNull();
  });

  it('passes on the stub: never moves a deadline earlier', () => {
    expect(
      nextMintLedgerExpiry({
        ...row,
        orders: [{ state: 'confirmed', at: at(-40) }],
      }),
    ).toBeNull();
  });

  it('passes on the stub: leaves a row it cannot read as it is', () => {
    expect(
      nextMintLedgerExpiry({
        ...row,
        createdAt: 'x',
        orders: [{ state: 'open', at: at(-1) }],
      }),
    ).toBeNull();
    expect(
      nextMintLedgerExpiry({
        ...row,
        expiresAt: undefined,
        orders: [{ state: 'open', at: at(-1) }],
      }),
    ).toBeNull();
    expect(
      nextMintLedgerExpiry({
        ...row,
        orders: [{ state: 'confirmed', at: new Date('x') }],
      }),
    ).toBeNull();
  });
});

describe('relinkedOrderOfferIds (#3109, review of #4476)', () => {
  const card = {
    offer_id: 9001,
    merchant_id: 1001,
    provider_offer_id: 501,
    provider_merchant_id: 777,
  };

  it('pins main: a relinked card maps to its provider offer id and provider merchant id', () => {
    expect(relinkedOrderOfferIds(card)).toEqual([501, 777]);
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['0', 0],
    ['negative', -1001],
    ['a fraction', 1001.5],
    ['not a number', '1001x'],
    ['past the safe integers', Number.MAX_SAFE_INTEGER + 1],
  ])(
    'pins main: a card whose merchant id is %s maps to nothing, as ingest refuses its relinked mint',
    (_label, merchantId) => {
      expect(
        relinkedOrderOfferIds({ ...card, merchant_id: merchantId }),
      ).toEqual([]);
    },
  );

  it('pins main: a card whose own offer id cannot be read maps to nothing', () => {
    expect(relinkedOrderOfferIds({ ...card, offer_id: 0 })).toEqual([]);
  });

  it("pins main: drops a provider id equal to the card's own offer id, and a repeated one", () => {
    expect(relinkedOrderOfferIds({ ...card, provider_offer_id: 9001 })).toEqual(
      [777],
    );
    expect(
      relinkedOrderOfferIds({ ...card, provider_merchant_id: 501 }),
    ).toEqual([501]);
  });
});
