import { ConflictException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import { captureEveryLog } from 'src/test-support/capture-every-log';

import type {
  ClaimListQuery,
  MissingOrderClaimRow,
} from './missing-order-claim.port';
import { MissingOrderClaimPort } from './missing-order-claim.port';
import { OfferService } from './offer.service';

/**
 * #6463 Part 12: the member's missing-order claims are filed and listed
 * through `MissingOrderClaimPort` and through nothing else. The service here
 * holds no model at all, so a call that skipped its port fails on the missing
 * model (a bypass that sent the same query and answered the same JSON could
 * not be told apart by any recording). #6463 Part 18 moved the last two reads
 * behind the port: the member's own row (`findClaimMember`) and the
 * conversions that may already hold the order (`findTrackedOrderCandidates`).
 * Each is built at its call and sent when `Promise.all` takes it, as the
 * service's own queries were, so their stand-ins count when they are sent.
 */
const USER = new Types.ObjectId('64c000000000000000000001');
const OFFER = new Types.ObjectId('64c000000000000000000011');
const hex = (id: Types.ObjectId) => id.toHexString();
const DAY = 24 * 60 * 60 * 1000;

type PortStub = { [Method in keyof MissingOrderClaimPort]: jest.Mock };

/** The member row the port answers unless a test gives another. */
const MEMBER_ROW = {
  _id: hex(USER),
  username: 'Claim Seeker',
  email: 'seeker@example.com',
  mobile: '+66812345678',
};

function claimPort(overrides: Partial<PortStub> = {}): PortStub {
  return {
    findClaimOffer: jest.fn().mockResolvedValue({
      _id: hex(OFFER),
      source: 'involve',
      offer_id: 501,
      offer_name: 'Alpha Shop',
    }),
    // `serviceOver` answers these two unless a test gives its own: each a
    // read sent when its answer is first asked for.
    findClaimMember: jest.fn(),
    findTrackedOrderCandidates: jest.fn(),
    findClaimTapSnapshot: jest.fn().mockResolvedValue(undefined),
    hasOpenClaimForOrder: jest.fn().mockResolvedValue(false),
    createMissingOrderClaim: jest.fn().mockResolvedValue({
      _id: 'claim-1',
      offer_snapshot: { name: 'Alpha Shop' },
      order_id: 'ORD-1001',
      order_amount: 1200,
      currency: 'THB',
      remarks: 'note',
      status: 'pending',
      createdAt: new Date('2026-11-15T05:00:00.000Z'),
    }),
    listClaims: jest.fn().mockResolvedValue([]),
    countClaims: jest.fn().mockResolvedValue(0),
    ...overrides,
  };
}

/**
 * A read sent when its answer is first asked for, as the port's member and
 * conversion reads are: `sent` counts the send, and the answer is made once.
 */
function sentWhenAsked(answer: unknown) {
  const sent = jest.fn();
  let answered: Promise<unknown> | undefined;
  const read = {
    then(
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) {
      if (!answered) {
        sent();
        answered = Promise.resolve(answer);
      }
      return answered.then(onFulfilled, onRejected);
    },
  };
  return { read, sent };
}

type ServiceStubs = {
  port?: PortStub;
  member?: unknown;
  conversions?: unknown[];
};

function serviceOver(stubs: ServiceStubs = {}) {
  const port = stubs.port ?? claimPort();
  const member = sentWhenAsked(
    stubs.member === undefined ? MEMBER_ROW : stubs.member,
  );
  const conversions = sentWhenAsked(stubs.conversions ?? []);
  if (!port.findClaimMember.getMockImplementation()) {
    port.findClaimMember.mockImplementation(() => member.read);
  }
  if (!port.findTrackedOrderCandidates.getMockImplementation()) {
    port.findTrackedOrderCandidates.mockImplementation(() => conversions.read);
  }
  const service = Object.create(OfferService.prototype) as OfferService;
  Object.assign(service as unknown as Record<string, unknown>, {
    missingOrders: port as unknown as MissingOrderClaimPort,
    logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
  });
  return {
    service,
    port,
    memberStarted: member.sent,
    conversionStarted: conversions.sent,
  };
}

const recentPurchase = () =>
  new Date(Date.now() - 2 * DAY).toISOString().slice(0, 10);
const payload = (extra: Record<string, unknown> = {}) => ({
  offer_id: hex(OFFER),
  orderId: 'ORD-1001',
  purchaseDate: recentPurchase(),
  note: 'note',
  amount: '1200',
  ...extra,
});

describe('OfferService.saveMissingOrder files a claim through the claims port (#6463 Part 12)', () => {
  it('reads the offer, checks the order, reads the tap and stores the claim, each once and in that order, with the ids as hex', async () => {
    const order: string[] = [];
    const port = claimPort({
      findClaimOffer: jest.fn(async () => {
        order.push('offer');
        return {
          _id: hex(OFFER),
          source: 'involve',
          offer_id: 501,
          offer_name: 'Alpha Shop',
        };
      }),
      hasOpenClaimForOrder: jest.fn(async () => {
        order.push('claims');
        return false;
      }),
      findClaimTapSnapshot: jest.fn(async () => {
        order.push('tap');
        return undefined;
      }),
      createMissingOrderClaim: jest.fn(async () => {
        order.push('create');
        return { _id: 'claim-1' };
      }),
    });
    const { service } = serviceOver({ port });

    await service.saveMissingOrder(hex(USER), payload(), []);

    expect(order).toEqual(['offer', 'claims', 'tap', 'create']);
    expect(port.findClaimOffer).toHaveBeenCalledWith(hex(OFFER));
    expect(port.findClaimMember).toHaveBeenCalledTimes(1);
    expect(port.findClaimMember).toHaveBeenCalledWith(hex(USER));
    expect(port.hasOpenClaimForOrder).toHaveBeenCalledWith(
      hex(USER),
      'ORD-1001',
    );
    expect(port.findTrackedOrderCandidates).toHaveBeenCalledTimes(1);
    expect(port.findTrackedOrderCandidates).toHaveBeenCalledWith(
      hex(USER),
      'ORD-1001',
    );
    const [lookup] = port.findClaimTapSnapshot.mock.calls[0];
    expect(lookup).toEqual({
      userId: hex(USER),
      partner: 'involve',
      providerOfferId: 501,
      purchaseDate: expect.any(Date),
    });
    const [claim] = port.createMissingOrderClaim.mock.calls[0];
    expect(claim).toEqual({
      user_id: hex(USER),
      offer_id: hex(OFFER),
      customer_snapshot: {
        name: 'Claim Seeker',
        email: 'seeker@example.com',
        phone: '+66812345678',
      },
      offer_snapshot: {
        source: 'involve',
        provider_offer_id: 501,
        name: 'Alpha Shop',
      },
      evidence_refs: [],
      order_id: 'ORD-1001',
      purchase_date: expect.any(Date),
      remarks: 'note',
      order_amount: 1200,
      currency: 'THB',
      status: 'pending',
      notes: [],
      schema_version: 2,
      dedupe_key: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(lookup.purchaseDate).toBe(claim.purchase_date);
  });

  it('answers the claim the port stored, shaped for the member, and nothing of the row besides', async () => {
    const { service } = serviceOver();

    await expect(
      service.saveMissingOrder(hex(USER), payload(), []),
    ).resolves.toEqual({
      id: 'claim-1',
      merchantName: 'Alpha Shop',
      orderId: 'ORD-1001',
      orderAmount: 1200,
      currency: 'THB',
      purchaseDate: '',
      remarks: 'note',
      status: 'pending',
      submittedDate: '2026-11-15T05:00:00.000Z',
      resolvedAt: null,
      rejectionReasonType: null,
    });
  });

  it('puts the tap snapshot the port found into the claim, and leaves every tap field out when it found none', async () => {
    const snapshot = {
      tap_id: hex(new Types.ObjectId('64c000000000000000000099')),
      tap_occurred_at: new Date('2026-11-01T00:00:00.000Z'),
      tap_partner: 'involve',
      tap_flow: 'shop_now',
    };
    const withTap = claimPort({
      findClaimTapSnapshot: jest.fn().mockResolvedValue(snapshot),
    });
    const withoutTap = claimPort();

    await serviceOver({ port: withTap }).service.saveMissingOrder(
      hex(USER),
      payload(),
      [],
    );
    await serviceOver({ port: withoutTap }).service.saveMissingOrder(
      hex(USER),
      payload(),
      [],
    );

    expect(withTap.createMissingOrderClaim.mock.calls[0][0]).toEqual(
      expect.objectContaining(snapshot),
    );
    expect(
      Object.keys(withoutTap.createMissingOrderClaim.mock.calls[0][0]).filter(
        (key) => key.startsWith('tap_'),
      ),
    ).toEqual([]);
  });

  it('answers 404 for an offer the port does not know, and reads and writes nothing more', async () => {
    const port = claimPort({
      findClaimOffer: jest.fn().mockResolvedValue(null),
    });

    await expect(
      serviceOver({ port }).service.saveMissingOrder(hex(USER), payload(), []),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(port.hasOpenClaimForOrder).not.toHaveBeenCalled();
    expect(port.findClaimTapSnapshot).not.toHaveBeenCalled();
    expect(port.createMissingOrderClaim).not.toHaveBeenCalled();
  });

  it('answers 404 for a member that is not stored, and writes nothing', async () => {
    const port = claimPort();

    await expect(
      serviceOver({ port, member: null }).service.saveMissingOrder(
        hex(USER),
        payload(),
        [],
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(port.createMissingOrderClaim).not.toHaveBeenCalled();
  });

  it('refuses a merged account before it checks the order or stores anything', async () => {
    const port = claimPort();

    await expect(
      serviceOver({
        port,
        member: { _id: USER, merged_into_user_id: new Types.ObjectId() },
      }).service.saveMissingOrder(hex(USER), payload(), []),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(port.hasOpenClaimForOrder).not.toHaveBeenCalled();
    expect(port.createMissingOrderClaim).not.toHaveBeenCalled();
  });

  it('refuses an order the partner already tracked, naming the tracked status, and stores nothing; the open claim is read too', async () => {
    const port = claimPort();
    const { service } = serviceOver({
      port,
      conversions: [
        {
          merchant_id: 601,
          offer_name: 'Recorded Shop',
          adv_sub2: 'ORD-1001',
          conversion_status: 'approved',
        },
      ],
    });

    const failure = await service
      .saveMissingOrder(hex(USER), payload(), [])
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ConflictException);
    expect((failure as ConflictException).getResponse()).toEqual(
      expect.objectContaining({
        code: 'MISSING_ORDER_ALREADY_TRACKED',
        tracked_status: 'approved',
      }),
    );
    expect(port.hasOpenClaimForOrder).toHaveBeenCalledTimes(1);
    expect(port.findClaimTapSnapshot).not.toHaveBeenCalled();
    expect(port.createMissingOrderClaim).not.toHaveBeenCalled();
  });

  it('refuses an order the member already claimed, and stores nothing', async () => {
    const port = claimPort({
      hasOpenClaimForOrder: jest.fn().mockResolvedValue(true),
    });

    const failure = await serviceOver({ port })
      .service.saveMissingOrder(hex(USER), payload(), [])
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ConflictException);
    expect((failure as ConflictException).getResponse()).toEqual(
      expect.objectContaining({ code: 'MISSING_ORDER_ALREADY_CLAIMED' }),
    );
    expect(port.createMissingOrderClaim).not.toHaveBeenCalled();
  });

  it('names the tracked order, not the open claim, when both are there', async () => {
    const port = claimPort({
      hasOpenClaimForOrder: jest.fn().mockResolvedValue(true),
    });
    const { service } = serviceOver({
      port,
      conversions: [
        {
          merchant_id: 601,
          offer_name: 'Recorded Shop',
          adv_sub2: 'ORD-1001',
          conversion_status: 'pending',
        },
      ],
    });

    const failure = await service
      .saveMissingOrder(hex(USER), payload(), [])
      .catch((error: unknown) => error);

    expect((failure as ConflictException).getResponse()).toEqual(
      expect.objectContaining({ code: 'MISSING_ORDER_ALREADY_TRACKED' }),
    );
  });

  it('skips both lookups for an order number no conversion can carry', async () => {
    const port = claimPort();
    const { service } = serviceOver({ port });

    await service.saveMissingOrder(
      hex(USER),
      payload({ orderId: 'ORDERABC' }),
      [],
    );

    expect(port.hasOpenClaimForOrder).not.toHaveBeenCalled();
    expect(port.findTrackedOrderCandidates).not.toHaveBeenCalled();
    expect(port.createMissingOrderClaim).toHaveBeenCalledTimes(1);
  });

  it('answers the failure of each port call as it is, and never reaches the write after a failed read', async () => {
    const failure = new Error('port failed');
    for (const method of [
      'findClaimOffer',
      'findClaimMember',
      'hasOpenClaimForOrder',
      'findTrackedOrderCandidates',
      'findClaimTapSnapshot',
    ] as const) {
      const port = claimPort({
        [method]: jest.fn().mockRejectedValue(failure),
      });

      await expect(
        serviceOver({ port }).service.saveMissingOrder(
          hex(USER),
          payload(),
          [],
        ),
      ).rejects.toBe(failure);

      expect(port.createMissingOrderClaim).not.toHaveBeenCalled();
    }
  });

  it('lets the failure of the write escape as it is: a refused duplicate is not turned into an answer', async () => {
    const duplicate = Object.assign(new Error('E11000 duplicate key'), {
      code: 11000,
    });
    const port = claimPort({
      createMissingOrderClaim: jest.fn().mockRejectedValue(duplicate),
    });

    await expect(
      serviceOver({ port }).service.saveMissingOrder(hex(USER), payload(), []),
    ).rejects.toBe(duplicate);
  });

  it('starts no offer read when the member read throws at its call, and sends no member read when the offer call throws', async () => {
    const boom = new Error('built and thrown');
    const portWithThrowingOffer = claimPort({
      findClaimOffer: jest.fn(() => {
        throw boom;
      }),
    });
    const first = serviceOver({ port: portWithThrowingOffer });
    const second = serviceOver();
    second.port.findClaimMember.mockImplementation(() => {
      throw boom;
    });

    await expect(
      first.service.saveMissingOrder(hex(USER), payload(), []),
    ).rejects.toBe(boom);
    await expect(
      second.service.saveMissingOrder(hex(USER), payload(), []),
    ).rejects.toBe(boom);

    expect(first.memberStarted).not.toHaveBeenCalled();
    expect(second.port.findClaimOffer).not.toHaveBeenCalled();
  });

  it('sends every id to the port as lowercase hex, whatever case the caller typed it in', async () => {
    const port = claimPort();

    await serviceOver({ port }).service.saveMissingOrder(
      hex(USER).toUpperCase(),
      payload({ offer_id: hex(OFFER).toUpperCase() }),
      [],
    );

    expect(port.findClaimOffer).toHaveBeenCalledWith(hex(OFFER));
    expect(port.findClaimMember).toHaveBeenCalledWith(hex(USER));
    expect(port.hasOpenClaimForOrder).toHaveBeenCalledWith(
      hex(USER),
      'ORD-1001',
    );
    expect(port.findTrackedOrderCandidates).toHaveBeenCalledWith(
      hex(USER),
      'ORD-1001',
    );
    expect(port.findClaimTapSnapshot.mock.calls[0][0].userId).toBe(hex(USER));
    expect(port.createMissingOrderClaim.mock.calls[0][0]).toEqual(
      expect.objectContaining({ user_id: hex(USER), offer_id: hex(OFFER) }),
    );
  });

  it.each([
    ['lower case with spaces', '  ord-1001 ', 'ORD-1001'],
    ['full-width letters', '\uFF2F\uFF32\uFF24-1001', 'ORD-1001'],
  ])(
    'asks the port about the order number as the guard normalizes it: %s',
    async (_name, typed, normalized) => {
      const port = claimPort();

      await serviceOver({ port }).service.saveMissingOrder(
        hex(USER),
        payload({ orderId: typed }),
        [],
      );

      expect(port.hasOpenClaimForOrder).toHaveBeenCalledWith(
        hex(USER),
        normalized,
      );
      expect(port.findTrackedOrderCandidates).toHaveBeenCalledWith(
        hex(USER),
        normalized,
      );
    },
  );

  it('reads the tap for the partner trimmed and the provider id as a number, as the offer row carries them', async () => {
    const port = claimPort({
      findClaimOffer: jest.fn().mockResolvedValue({
        _id: hex(OFFER),
        source: ' involve ',
        offer_id: '501',
        offer_name: 'Alpha Shop',
      }),
    });

    await serviceOver({ port }).service.saveMissingOrder(
      hex(USER),
      payload(),
      [],
    );

    expect(port.findClaimTapSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ partner: 'involve', providerOfferId: 501 }),
    );
  });

  it('starts no open-claim read when the conversion read throws at its call', async () => {
    const boom = new Error('built and thrown');
    const port = claimPort();
    const { service } = serviceOver({ port });
    port.findTrackedOrderCandidates.mockImplementation(() => {
      throw boom;
    });

    await expect(
      service.saveMissingOrder(hex(USER), payload(), []),
    ).rejects.toBe(boom);

    expect(port.hasOpenClaimForOrder).not.toHaveBeenCalled();
  });

  it('sends the offer read before the member read built ahead of it, and the open claim read before the conversion read listed ahead of it (#6463 Part 18)', async () => {
    const events: string[] = [];
    const port = claimPort({
      findClaimOffer: jest.fn(() => {
        events.push('offer read sent');
        return Promise.resolve({
          _id: hex(OFFER),
          source: 'involve',
          offer_id: 501,
          offer_name: 'Alpha Shop',
        });
      }),
      hasOpenClaimForOrder: jest.fn(() => {
        events.push('open claim read sent');
        return Promise.resolve(false);
      }),
    });
    const { service, memberStarted, conversionStarted } = serviceOver({
      port,
    });
    memberStarted.mockImplementation(() => events.push('member read sent'));
    conversionStarted.mockImplementation(() =>
      events.push('conversion read sent'),
    );

    await service.saveMissingOrder(hex(USER), payload(), []);

    expect(events).toEqual([
      'offer read sent',
      'member read sent',
      'open claim read sent',
      'conversion read sent',
    ]);
    expect(port.findClaimMember.mock.invocationCallOrder[0]).toBeLessThan(
      port.findClaimOffer.mock.invocationCallOrder[0],
    );
    expect(
      port.findTrackedOrderCandidates.mock.invocationCallOrder[0],
    ).toBeLessThan(port.hasOpenClaimForOrder.mock.invocationCallOrder[0]);
  });

  it('logs nothing of its own for a filed claim', async () => {
    const capture = captureEveryLog();
    try {
      await serviceOver().service.saveMissingOrder(hex(USER), payload(), []);
    } finally {
      capture.restore();
    }

    expect(capture.calls).toEqual([]);
  });
});

describe('OfferService.getMissingOrder lists through the claims port (#6463 Part 12)', () => {
  const row = (
    id: string,
    extra: Record<string, unknown> = {},
  ): MissingOrderClaimRow => ({
    _id: id,
    offer_snapshot: { name: 'Alpha Shop' },
    order_id: `ORD-${id}`,
    order_amount: 10,
    currency: 'THB',
    status: 'pending',
    createdAt: new Date('2026-11-15T05:00:00.000Z'),
    ...extra,
  });

  it('sends the member as the caller sent it, the page as a skip and a limit, and reads the list before the count, with one query for both', async () => {
    const order: string[] = [];
    const port = claimPort({
      listClaims: jest.fn(async () => {
        order.push('list');
        return [];
      }),
      countClaims: jest.fn(async () => {
        order.push('count');
        return 11;
      }),
    });

    const answer = await serviceOver({ port }).service.getMissingOrder(
      3,
      4,
      'ord',
      hex(USER),
    );

    expect(order).toEqual(['list', 'count']);
    const [listMember, listQuery, listPage] = port.listClaims.mock.calls[0];
    const [countMember, countQuery] = port.countClaims.mock.calls[0];
    expect(listMember).toBe(hex(USER));
    expect(countMember).toBe(hex(USER));
    expect(listPage).toEqual({ skip: 8, limit: 4 });
    expect(listQuery).toEqual({
      search: 'ord',
      status: undefined,
      purchasedFrom: undefined,
      purchasedTo: undefined,
    });
    expect(countQuery).toBe(listQuery);
    expect(answer).toEqual({
      page: 3,
      limit: 4,
      total: 11,
      totalPages: 3,
      data: [],
    });
  });

  it('hands the search to the port as typed, a missing search as empty text, and never escapes it itself', async () => {
    const port = claimPort();
    const { service } = serviceOver({ port });

    await service.getMissingOrder(1, 10, '.*(', hex(USER));
    await service.getMissingOrder(1, 10, null as never, hex(USER));

    const [, first] = port.listClaims.mock.calls[0] as [string, ClaimListQuery];
    const [, second] = port.listClaims.mock.calls[1] as [
      string,
      ClaimListQuery,
    ];
    expect(first.search).toBe('.*(');
    expect(second.search).toBe('');
  });

  it.each(['pending', 'under_review', 'approved', 'rejected'])(
    'passes the %s status on, and drops a status that is not one',
    async (status) => {
      const port = claimPort();
      const { service } = serviceOver({ port });

      await service.getMissingOrder(1, 10, '', hex(USER), { status } as never);
      await service.getMissingOrder(1, 10, '', hex(USER), {
        status: 'paid',
      } as never);

      expect(port.listClaims.mock.calls[0][1].status).toBe(status);
      expect(port.listClaims.mock.calls[1][1].status).toBeUndefined();
    },
  );

  it('passes the purchase dates on as dates, and drops one that is not a date', async () => {
    const port = claimPort();
    const { service } = serviceOver({ port });

    await service.getMissingOrder(1, 10, '', hex(USER), {
      dateFrom: '2026-11-01T00:00:00.000Z',
      dateTo: '2026-11-09T00:00:00.000Z',
    });
    await service.getMissingOrder(1, 10, '', hex(USER), {
      dateFrom: 'last tuesday',
      dateTo: 'tomorrow-ish',
    });

    expect(port.listClaims.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        purchasedFrom: new Date('2026-11-01T00:00:00.000Z'),
        purchasedTo: new Date('2026-11-09T00:00:00.000Z'),
      }),
    );
    expect(port.listClaims.mock.calls[1][1].purchasedFrom).toBeUndefined();
    expect(port.listClaims.mock.calls[1][1].purchasedTo).toBeUndefined();
  });

  it('shapes each claim the port lists for the member, with no field of the row besides', async () => {
    const port = claimPort({
      listClaims: jest.fn().mockResolvedValue([
        row('a', {
          user_id: { _id: hex(USER), name: 'Member', email: 'm@example.com' },
          offer_id: { _id: hex(OFFER), offer_name: 'Alpha Shop' },
          dedupe_key: 'secret',
        }),
      ]),
      countClaims: jest.fn().mockResolvedValue(1),
    });

    const answer = await serviceOver({ port }).service.getMissingOrder(
      1,
      10,
      '',
      hex(USER),
    );

    expect(answer.data).toEqual([
      expect.objectContaining({
        id: 'a',
        merchantName: 'Alpha Shop',
        orderId: 'ORD-a',
      }),
    ]);
    expect(JSON.stringify(answer.data)).not.toContain('secret');
  });

  it('answers the failure of the list, and does not count; and the failure of the count', async () => {
    const listFailure = new Error('list failed');
    const countFailure = new Error('count failed');
    const failingList = claimPort({
      listClaims: jest.fn().mockRejectedValue(listFailure),
    });
    const failingCount = claimPort({
      countClaims: jest.fn().mockRejectedValue(countFailure),
    });

    await expect(
      serviceOver({ port: failingList }).service.getMissingOrder(
        1,
        10,
        '',
        hex(USER),
      ),
    ).rejects.toBe(listFailure);
    await expect(
      serviceOver({ port: failingCount }).service.getMissingOrder(
        1,
        10,
        '',
        hex(USER),
      ),
    ).rejects.toBe(countFailure);

    expect(failingList.countClaims).not.toHaveBeenCalled();
  });

  it('logs nothing', async () => {
    const capture = captureEveryLog();
    try {
      await serviceOver().service.getMissingOrder(1, 10, '', hex(USER));
    } finally {
      capture.restore();
    }

    expect(capture.calls).toEqual([]);
  });
});
