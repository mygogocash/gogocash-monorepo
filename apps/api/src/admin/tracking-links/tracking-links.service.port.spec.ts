import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import type { AdminGeoAccess } from '../scope/admin-geo-scope';
import type {
  TrackingLinkCriteria,
  TrackingLinkRow,
  TrackingLinksPort,
} from './tracking-links.port';
import { TrackingLinksService } from './tracking-links.service';

/**
 * #6402 Part 31: `TrackingLinksService` on `TrackingLinksPort`, in CI. The
 * service runs on a stub port and a stub member read port that log every
 * call. What the service decides stays its own and is checked here: the
 * empty market assignment, the member id's 400 (before any read), the two
 * member reads in today's order (the email search, then the scope), the
 * search text (trimmed, lower-cased for the source, a member id only when it
 * is 24 hex characters), the page and limit bounds, the offer names it asks
 * for, and the row it answers. The port gets only store-neutral criteria.
 */
const hex = (n: number) => `66a2${String(n).padStart(20, '0')}`;
const TH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] } as never,
  countrySet: ['TH'],
};
const NO_MARKET: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['none'] } as never,
  countrySet: [],
};

function build(rows: TrackingLinkRow[] = [], total = rows.length) {
  const log: string[] = [];
  const port = {
    listLinks: jest.fn(
      async (_c: TrackingLinkCriteria, page: number, limit: number) => {
        log.push(`listLinks page ${page} limit ${limit}`);
        return rows;
      },
    ),
    countLinks: jest.fn(async (_c: TrackingLinkCriteria) => {
      log.push('countLinks');
      return total;
    }),
    offerNames: jest.fn(async (ids: readonly number[]) => {
      log.push(`offerNames ${ids.join(',')}`);
      return [
        { offer_id: 5001, offer_name: 'Synthetic Offer 5001' },
        { offer_id: 5002 },
      ];
    }),
  };
  const users = {
    listMemberIdsByEmailSearch: jest.fn(async (text: string, max: number) => {
      log.push(`email search "${text}" max ${max}`);
      return [new Types.ObjectId(hex(3))];
    }),
    listMemberIdsInMarketScope: jest.fn(async (countrySet: unknown) => {
      log.push(`scope ${JSON.stringify(countrySet)}`);
      return [new Types.ObjectId(hex(5)), new Types.ObjectId(hex(6))];
    }),
  };
  const service = new TrackingLinksService(
    port as unknown as TrackingLinksPort,
    users as never,
  );
  return { service, port, users, log };
}

const criteriaOf = (h: ReturnType<typeof build>) =>
  h.port.listLinks.mock.calls[0][0];

describe('TrackingLinksService on TrackingLinksPort (#6402 Part 31)', () => {
  it('answers an empty page for an admin with no market, reading nothing', async () => {
    const h = build();
    await expect(h.service.list({ page: '2' }, NO_MARKET)).resolves.toEqual({
      data: [],
      meta: { total: 0, page: 2, limit: 20, totalPages: 0 },
    });
    expect(h.log).toEqual([]);
  });

  it("refuses a member id that is not one with today's 400, before any read", async () => {
    const h = build();
    await expect(
      h.service.list({ userId: 'not-an-id', search: 'synthetic' }, TH),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(h.log).toEqual([]);
  });

  it('asks head office for every link: no criterion, no member read, the page and the count with one criteria', async () => {
    const h = build();
    await h.service.list({});
    expect(criteriaOf(h)).toEqual({
      memberId: null,
      search: null,
      scopeMemberIds: null,
    });
    expect(h.port.countLinks.mock.calls[0][0]).toBe(criteriaOf(h));
    expect(h.log).toEqual(['listLinks page 1 limit 20', 'countLinks']);
  });

  it('hands the member id as its 24 lower-case hex characters', async () => {
    const h = build();
    await h.service.list({ userId: hex(1).toUpperCase() });
    expect(criteriaOf(h).memberId).toBe(hex(1));
  });

  it('reads the email search with the trimmed text and 500 at most, then the scope, in that order, and hands both lists as text', async () => {
    const h = build();
    await h.service.list({ search: '  Synthetic-3 ' }, TH);
    expect(h.log.slice(0, 2)).toEqual([
      'email search "Synthetic-3" max 500',
      'scope ["TH"]',
    ]);
    expect(criteriaOf(h)).toEqual({
      memberId: null,
      search: {
        source: 'synthetic-3',
        memberId: null,
        emailMemberIds: [hex(3)],
      },
      scopeMemberIds: [hex(5), hex(6)],
    });
  });

  it('reads a search of 24 hex characters as a member id too, lower-cased', async () => {
    const h = build();
    const text = hex(2).toUpperCase();
    await h.service.list({ search: text });
    expect(criteriaOf(h).search).toEqual({
      source: hex(2),
      memberId: hex(2),
      emailMemberIds: [hex(3)],
    });
    // The email search reads the text as the admin typed it.
    expect(h.users.listMemberIdsByEmailSearch).toHaveBeenCalledWith(text, 500);
  });

  it('reads no search for a text of spaces alone', async () => {
    const h = build();
    await h.service.list({ search: '   ' });
    expect(h.users.listMemberIdsByEmailSearch).not.toHaveBeenCalled();
    expect(criteriaOf(h).search).toBeNull();
  });

  it.each([
    [{ page: '-3' }, 1, 20],
    [{ limit: '0' }, 1, 20],
    [{ limit: '101' }, 1, 100],
    [{ limit: '-5' }, 1, 1],
    [{ page: 'abc', limit: 'abc' }, 1, 20],
    [{ page: '3', limit: '7' }, 3, 7],
  ])('asks for %j as page %i of %i', async (query, page, limit) => {
    const h = build();
    await h.service.list(query);
    expect(h.port.listLinks.mock.calls[0].slice(1)).toEqual([page, limit]);
  });

  it("asks for each link's offer number once, and answers today's row", async () => {
    const at = new Date('2026-11-10T00:00:00.000Z');
    const h = build(
      [
        {
          _id: hex(10),
          user_id: { _id: hex(1), email: 'synthetic-1@example.invalid' },
          offer_id: 5001,
          deeplink: 'https://example.invalid/t/10',
          source: 'optimise',
          click_date: [at, at],
          createdAt: at,
          updatedAt: at,
        },
        { _id: hex(11), user_id: null, offer_id: 5001 },
        { _id: hex(12), user_id: { _id: hex(4) }, offer_id: 5002 },
        { _id: hex(13), offer_id: 'text' as never },
      ],
      41,
    );
    const answer = await h.service.list({ limit: '4' });
    expect(h.port.offerNames).toHaveBeenCalledWith([5001, 5002]);
    expect(answer.meta).toEqual({
      total: 41,
      page: 1,
      limit: 4,
      totalPages: 11,
    });
    expect(answer.data).toEqual([
      {
        _id: hex(10),
        user_id: hex(1),
        email: 'synthetic-1@example.invalid',
        source: 'optimise',
        offer_id: 5001,
        offer_name: 'Synthetic Offer 5001',
        deeplink: 'https://example.invalid/t/10',
        clicks: 2,
        last_click_at: at,
        createdAt: at,
        updatedAt: at,
      },
      {
        _id: hex(11),
        user_id: '',
        email: '',
        source: 'involve',
        offer_id: 5001,
        offer_name: 'Synthetic Offer 5001',
        deeplink: '',
        clicks: 0,
        last_click_at: null,
        createdAt: null,
        updatedAt: null,
      },
      // A member row with no email reads as no member, as it did.
      expect.objectContaining({
        user_id: '[object Object]',
        email: '',
        offer_name: '',
      }),
      expect.objectContaining({ offer_id: 'text', offer_name: '' }),
    ]);
  });

  it('asks for no offer name when no link has an offer number', async () => {
    const h = build([{ _id: hex(10) }]);
    await h.service.list({});
    expect(h.port.offerNames).not.toHaveBeenCalled();
  });

  it.each([
    ['the email search', 'users', 'listMemberIdsByEmailSearch'],
    ['the scope read', 'users', 'listMemberIdsInMarketScope'],
    ['the page', 'port', 'listLinks'],
    ['the count', 'port', 'countLinks'],
    ['the offer names', 'port', 'offerNames'],
  ] as const)('rejects with the error of %s', async (_name, owner, method) => {
    const h = build([{ _id: hex(10), offer_id: 5001 }]);
    const down = new Error('the store is down');
    (h[owner] as Record<string, jest.Mock>)[method].mockRejectedValueOnce(down);
    await expect(h.service.list({ search: 'synthetic' }, TH)).rejects.toBe(
      down,
    );
  });
});
