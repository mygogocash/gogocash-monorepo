import {
  deriveGrantWrites,
  grantedMerchantBonus,
  QuestTaskAwardGrant,
} from './quest-task-award-grant';

const EPOCH_1 = [
  { merchant_id: 7, points: 50 },
  { merchant_id: 9, points: 30 },
];

describe('deriveGrantWrites', () => {
  it('given a user newly active on merchant 7 at epoch 1 > then it emits one grant_seq 1 row priced from the epoch 1 price book', () => {
    expect(
      deriveGrantWrites({
        economics_epoch: 1,
        price_book: EPOCH_1,
        active_merchant_ids: [7],
        existing_grants: [],
        apply_to: 'future_only',
      }),
    ).toEqual([
      { merchant_id: 7, grant_seq: 1, points: 50, economics_epoch: 1 },
    ]);
  });

  it('given a user who already holds a grant for merchant 7 > then it emits no write', () => {
    expect(
      deriveGrantWrites({
        economics_epoch: 1,
        price_book: EPOCH_1,
        active_merchant_ids: [7],
        existing_grants: [
          { merchant_id: 7, grant_seq: 1, points: 50, economics_epoch: 1 },
        ],
        apply_to: 'future_only',
      }),
    ).toEqual([]);
  });

  it('given a merchant absent from the price book > then it emits no grant', () => {
    expect(
      deriveGrantWrites({
        economics_epoch: 2,
        price_book: [{ merchant_id: 9, points: 30 }],
        active_merchant_ids: [7, 9],
        existing_grants: [],
        apply_to: 'future_only',
      }),
    ).toEqual([
      { merchant_id: 9, grant_seq: 1, points: 30, economics_epoch: 2 },
    ]);
  });

  it("given apply_to 'future_only' and a repriced merchant > then an existing grant holder gets no uplift row", () => {
    expect(
      deriveGrantWrites({
        economics_epoch: 2,
        price_book: [{ merchant_id: 7, points: 100 }],
        active_merchant_ids: [7],
        existing_grants: [
          { merchant_id: 7, grant_seq: 1, points: 50, economics_epoch: 1 },
        ],
        apply_to: 'future_only',
      }),
    ).toEqual([]);
  });

  it("given apply_to 'uplift_existing' and a merchant repriced 50 to 100 > then it emits a grant_seq 2 row of delta 50", () => {
    expect(
      deriveGrantWrites({
        economics_epoch: 2,
        price_book: [{ merchant_id: 7, points: 100 }],
        active_merchant_ids: [7],
        existing_grants: [
          { merchant_id: 7, grant_seq: 1, points: 50, economics_epoch: 1 },
        ],
        apply_to: 'uplift_existing',
      }),
    ).toEqual([
      { merchant_id: 7, grant_seq: 2, points: 50, economics_epoch: 2 },
    ]);
  });

  it('given a merchant repriced 100 to 50 > then it never emits a negative row', () => {
    expect(
      deriveGrantWrites({
        economics_epoch: 2,
        price_book: [{ merchant_id: 7, points: 50 }],
        active_merchant_ids: [7],
        existing_grants: [
          { merchant_id: 7, grant_seq: 1, points: 100, economics_epoch: 1 },
        ],
        apply_to: 'uplift_existing',
      }),
    ).toEqual([]);
  });

  // D6 from the adversarial pass: a retried uplift batch must collide, not
  // allocate a fresh grant_seq, or the delta is paid twice.
  it('given an uplift batch replayed after partial failure > then already-uplifted users receive no second row', () => {
    expect(
      deriveGrantWrites({
        economics_epoch: 2,
        price_book: [{ merchant_id: 7, points: 100 }],
        active_merchant_ids: [7],
        existing_grants: [
          { merchant_id: 7, grant_seq: 1, points: 50, economics_epoch: 1 },
          { merchant_id: 7, grant_seq: 2, points: 50, economics_epoch: 2 },
        ],
        apply_to: 'uplift_existing',
      }),
    ).toEqual([]);
  });

  // D2 from the adversarial pass: a brand added mid-campaign must not pay out
  // for purchases made before it was announced, or a live prize ranking
  // reorders on criteria that were never published.
  it('given a merchant added at epoch 2 and a user whose only state predates the epoch 2 revision > then it emits no grant', () => {
    expect(
      deriveGrantWrites({
        economics_epoch: 2,
        price_book: [
          {
            merchant_id: 12,
            points: 80,
            priced_since: new Date('2026-07-20T00:00:00.000Z'),
          },
        ],
        active_merchant_ids: [12],
        merchant_qualified_at: new Map([
          [12, new Date('2026-07-04T00:00:00.000Z')],
        ]),
        existing_grants: [],
        apply_to: 'future_only',
      }),
    ).toEqual([]);
  });

  it('given a merchant added at epoch 2 and a user who qualified after that revision > then it mints the grant', () => {
    expect(
      deriveGrantWrites({
        economics_epoch: 2,
        price_book: [
          {
            merchant_id: 12,
            points: 80,
            priced_since: new Date('2026-07-20T00:00:00.000Z'),
          },
        ],
        active_merchant_ids: [12],
        merchant_qualified_at: new Map([
          [12, new Date('2026-07-25T00:00:00.000Z')],
        ]),
        existing_grants: [],
        apply_to: 'future_only',
      }),
    ).toEqual([
      { merchant_id: 12, grant_seq: 1, points: 80, economics_epoch: 2 },
    ]);
  });

  it('given a user active on a merchant they were never granted > then a later epoch still mints seq 1 at the current price', () => {
    expect(
      deriveGrantWrites({
        economics_epoch: 3,
        price_book: [{ merchant_id: 12, points: 80 }],
        active_merchant_ids: [12],
        existing_grants: [],
        apply_to: 'future_only',
      }),
    ).toEqual([
      { merchant_id: 12, grant_seq: 1, points: 80, economics_epoch: 3 },
    ]);
  });
});

describe('grantedMerchantBonus', () => {
  const grants: QuestTaskAwardGrant[] = [
    { merchant_id: 7, grant_seq: 1, points: 50, economics_epoch: 1 },
    { merchant_id: 9, grant_seq: 1, points: 30, economics_epoch: 1 },
  ];

  it('given grants for merchants 7 and 9 and active states only for 7 > then it sums only merchant 7', () => {
    expect(grantedMerchantBonus(grants, [7])).toBe(50);
  });

  it('given a merchant with an uplift row > then it sums both rows', () => {
    expect(
      grantedMerchantBonus(
        [
          ...grants,
          { merchant_id: 7, grant_seq: 2, points: 50, economics_epoch: 2 },
        ],
        [7],
      ),
    ).toBe(100);
  });

  it('given a reversal that clears every active state > then the bonus is zero without deleting grants', () => {
    expect(grantedMerchantBonus(grants, [])).toBe(0);
  });
});
