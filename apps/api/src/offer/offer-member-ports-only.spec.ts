import { Types } from 'mongoose';

import type { OfferCatalogueReadPort } from './offer-catalogue-read.port';
import type {
  FavoriteWithOfferRow,
  OfferFavoritePort,
} from './offer-favorite.port';
import { OfferService } from './offer.service';

/**
 * #6463 Part 11: the member's favorites, the member check and the link names
 * of `POST /offer/my-offers` read and write through their ports and through
 * nothing else. The service here holds no model at all, so a call that
 * skipped its port fails on the missing model (a bypass that sent the same
 * query and answered the same JSON could not be told apart by any recording).
 * #6463 Part 18 moved the member's links behind the catalogue port too
 * (`findMemberLinks`).
 */
const USER = new Types.ObjectId('64c000000000000000000001');
const OFFER = new Types.ObjectId('64c000000000000000000011');
const hex = (id: Types.ObjectId) => id.toHexString();

type FavoritePortStub = { [Method in keyof OfferFavoritePort]: jest.Mock };

function favoritePort(
  overrides: Partial<FavoritePortStub> = {},
): FavoritePortStub {
  return {
    isFavorite: jest.fn().mockResolvedValue(false),
    addFavoriteOffer: jest.fn().mockResolvedValue({ _id: 'added' }),
    removeFavoriteOffer: jest.fn().mockResolvedValue(true),
    findFavoritesWithOffers: jest.fn().mockResolvedValue([]),
    countFavorites: jest.fn().mockResolvedValue(0),
    ...overrides,
  };
}

/** The catalogue port's links read, answering one page of `links`. */
const linksRead = (links: unknown[]) => jest.fn().mockResolvedValue(links);

function serviceOver(
  stubs: {
    favorites?: FavoritePortStub;
    userRead?: { existsById: jest.Mock };
    catalogueRead?: {
      findNamesByProviderOfferIds?: jest.Mock;
      findMemberLinks?: jest.Mock;
    };
  } = {},
) {
  const service = Object.create(OfferService.prototype) as OfferService;
  Object.assign(service as unknown as Record<string, unknown>, {
    favorites: (stubs.favorites ??
      favoritePort()) as unknown as OfferFavoritePort,
    userRead: stubs.userRead ?? {
      existsById: jest.fn().mockResolvedValue(true),
    },
    catalogueRead: {
      findNamesByProviderOfferIds: jest.fn().mockResolvedValue([]),
      findMemberLinks: linksRead([]),
      ...stubs.catalogueRead,
    } as unknown as OfferCatalogueReadPort,
    logger: { warn: jest.fn() },
  });
  return service;
}

describe('OfferService.favoriteOfferByUser toggles through the favorites port (#6463 Part 11)', () => {
  it('removes a favorite that exists and answers null: one read, one removal, no add', async () => {
    const favorites = favoritePort({
      isFavorite: jest.fn().mockResolvedValue(true),
    });

    const answer = await serviceOver({ favorites }).favoriteOfferByUser(
      hex(USER),
      hex(OFFER),
    );

    expect(answer).toBeNull();
    expect(favorites.isFavorite).toHaveBeenCalledTimes(1);
    expect(favorites.isFavorite).toHaveBeenCalledWith(hex(USER), hex(OFFER));
    expect(favorites.removeFavoriteOffer).toHaveBeenCalledTimes(1);
    expect(favorites.removeFavoriteOffer).toHaveBeenCalledWith(
      hex(USER),
      hex(OFFER),
    );
    expect(favorites.addFavoriteOffer).not.toHaveBeenCalled();
  });

  it('adds a favorite that does not exist and answers the row the port stored, as it is: one read, one add, no removal', async () => {
    const row = { _id: 'row-1', user_id: hex(USER), offer_id: hex(OFFER) };
    const favorites = favoritePort({
      addFavoriteOffer: jest.fn().mockResolvedValue(row),
    });

    const answer = await serviceOver({ favorites }).favoriteOfferByUser(
      hex(USER),
      hex(OFFER),
    );

    expect(answer).toBe(row);
    expect(favorites.isFavorite).toHaveBeenCalledTimes(1);
    expect(favorites.addFavoriteOffer).toHaveBeenCalledTimes(1);
    expect(favorites.addFavoriteOffer).toHaveBeenCalledWith(
      hex(USER),
      hex(OFFER),
    );
    expect(favorites.removeFavoriteOffer).not.toHaveBeenCalled();
  });

  it('answers null even when the removal found no row to remove: the favorite was gone by then', async () => {
    const favorites = favoritePort({
      isFavorite: jest.fn().mockResolvedValue(true),
      removeFavoriteOffer: jest.fn().mockResolvedValue(false),
    });

    await expect(
      serviceOver({ favorites }).favoriteOfferByUser(hex(USER), hex(OFFER)),
    ).resolves.toBeNull();
    expect(favorites.addFavoriteOffer).not.toHaveBeenCalled();
  });

  it('writes nothing when the read fails, and answers the failure', async () => {
    const failure = new Error('read failed');
    const favorites = favoritePort({
      isFavorite: jest.fn().mockRejectedValue(failure),
    });

    await expect(
      serviceOver({ favorites }).favoriteOfferByUser(hex(USER), hex(OFFER)),
    ).rejects.toBe(failure);
    expect(favorites.addFavoriteOffer).not.toHaveBeenCalled();
    expect(favorites.removeFavoriteOffer).not.toHaveBeenCalled();
  });

  it('answers the failure of the add, and the failure of the removal, and never null for either', async () => {
    const addFailure = new Error('add failed');
    const removeFailure = new Error('remove failed');

    await expect(
      serviceOver({
        favorites: favoritePort({
          addFavoriteOffer: jest.fn().mockRejectedValue(addFailure),
        }),
      }).favoriteOfferByUser(hex(USER), hex(OFFER)),
    ).rejects.toBe(addFailure);
    await expect(
      serviceOver({
        favorites: favoritePort({
          isFavorite: jest.fn().mockResolvedValue(true),
          removeFavoriteOffer: jest.fn().mockRejectedValue(removeFailure),
        }),
      }).favoriteOfferByUser(hex(USER), hex(OFFER)),
    ).rejects.toBe(removeFailure);
  });
});

describe('OfferService.getFavoriteOfferByUser lists through the favorites port (#6463 Part 11)', () => {
  const card = (n: number, extra: Record<string, unknown> = {}) => ({
    _id: hex(
      new Types.ObjectId(`64c0000000000000000001${String(n).padStart(2, '0')}`),
    ),
    offer_id: 500 + n,
    offer_name: `Shop ${n}`,
    status: 'approved',
    disabled: false,
    ...extra,
  });
  const favorite = (
    n: number,
    offer: FavoriteWithOfferRow['offer_id'] | undefined,
  ): FavoriteWithOfferRow =>
    ({
      _id: `64c0000000000000000002${String(n).padStart(2, '0')}`,
      user_id: hex(USER),
      ...(offer === undefined ? {} : { offer_id: offer }),
    }) as FavoriteWithOfferRow;

  it('sends the page as a skip and a limit, the member as the caller sent it, and reads the list before the count', async () => {
    const order: string[] = [];
    const favorites = favoritePort({
      findFavoritesWithOffers: jest.fn(async () => {
        order.push('list');
        return [];
      }),
      countFavorites: jest.fn(async () => {
        order.push('count');
        return 11;
      }),
    });

    const result = await serviceOver({ favorites }).getFavoriteOfferByUser(
      hex(USER),
      3,
      5,
    );

    expect(favorites.findFavoritesWithOffers).toHaveBeenCalledWith(hex(USER), {
      skip: 10,
      limit: 5,
    });
    expect(favorites.countFavorites).toHaveBeenCalledWith(hex(USER));
    expect(order).toEqual(['list', 'count']);
    expect(result).toEqual({
      page: 3,
      limit: 5,
      total: 11,
      totalPages: 3,
      data: [],
    });
  });

  it.each([
    ['a page and a limit past the cap', [1, 100_000], { skip: 0, limit: 100 }],
    [
      'route params that arrive as text',
      ['2', 'abc'],
      { skip: 100, limit: 100 },
    ],
    ['a page of zero and a negative limit', [0, -5], { skip: 0, limit: 1 }],
    ['a limit of zero', [2, 0], { skip: 100, limit: 100 }],
  ] as Array<[string, unknown[], { skip: number; limit: number }]>)(
    'clamps %s',
    async (_name, [page, limit], expected) => {
      const favorites = favoritePort();

      await serviceOver({ favorites }).getFavoriteOfferByUser(
        hex(USER),
        page as number,
        limit as number,
      );

      expect(favorites.findFavoritesWithOffers).toHaveBeenCalledWith(
        hex(USER),
        expected,
      );
    },
  );

  it('shows each favorite with its offer presented for the customer: the product types public, the ids as strings', async () => {
    const favorites = favoritePort({
      findFavoritesWithOffers: jest.fn().mockResolvedValue([
        favorite(
          1,
          card(1, {
            product_type: [
              {
                name: 'Phones',
                commission_info: '14.7',
                deeplink: 'https://invl.us/raw-1',
                tracking_link: 'https://invl.us/raw-1',
                future_internal: 'x',
              },
            ],
          }),
        ),
      ]),
      countFavorites: jest.fn().mockResolvedValue(1),
    });

    const result = await serviceOver({ favorites }).getFavoriteOfferByUser(
      hex(USER),
      1,
      10,
    );

    expect(JSON.stringify(result)).not.toContain('invl.us');
    expect(JSON.stringify(result)).not.toContain('future_internal');
    const [row] = result.data;
    expect(row.offer_id).toMatchObject({
      _id: card(1)._id,
      offer_name: 'Shop 1',
      product_type: [{ name: 'Phones', commission_info: '14.7' }],
    });
  });

  it('hands a favorite with no offer, or a null one, back as the port gave it', async () => {
    const none = favorite(1, undefined);
    const gone = favorite(2, null);
    const favorites = favoritePort({
      findFavoritesWithOffers: jest.fn().mockResolvedValue([none, gone]),
      countFavorites: jest.fn().mockResolvedValue(2),
    });

    const result = await serviceOver({ favorites }).getFavoriteOfferByUser(
      hex(USER),
      1,
      10,
    );

    expect(result.data).toEqual([none, gone]);
    expect('offer_id' in result.data[0]).toBe(false);
    expect(result.data[1].offer_id).toBeNull();
  });

  it('answers the failure of the list and does not count, and answers the failure of the count', async () => {
    const listFailure = new Error('list failed');
    const countFailure = new Error('count failed');
    const failedList = favoritePort({
      findFavoritesWithOffers: jest.fn().mockRejectedValue(listFailure),
    });

    await expect(
      serviceOver({ favorites: failedList }).getFavoriteOfferByUser(
        hex(USER),
        1,
        10,
      ),
    ).rejects.toBe(listFailure);
    expect(failedList.countFavorites).not.toHaveBeenCalled();
    await expect(
      serviceOver({
        favorites: favoritePort({
          countFavorites: jest.fn().mockRejectedValue(countFailure),
        }),
      }).getFavoriteOfferByUser(hex(USER), 1, 10),
    ).rejects.toBe(countFailure);
  });
});

describe('OfferService.findMyOffer checks the member, reads the links and names them through their ports (#6463 Parts 11 and 18)', () => {
  /** A link as the port answers it: a plain row, its ids as hex. */
  const link = (n: number, extra: Record<string, unknown> = {}) => ({
    _id: `64c0000000000000000003${String(n).padStart(2, '0')}`,
    offer_id: 500 + n,
    merchant_id: 600 + n,
    user_id: hex(USER),
    source: 'involve',
    deeplink: `https://example.com/link-${n}`,
    ...extra,
  });

  it('answers "User not found" for a member the port does not know, and reads no link and no name', async () => {
    const userRead = { existsById: jest.fn().mockResolvedValue(false) };
    const catalogueRead = {
      findNamesByProviderOfferIds: jest.fn(),
      findMemberLinks: linksRead([link(1)]),
    };

    await expect(
      serviceOver({ userRead, catalogueRead }).findMyOffer(hex(USER), {
        page: 1,
        limit: 10,
      }),
    ).rejects.toThrow('User not found');

    expect(userRead.existsById).toHaveBeenCalledWith(hex(USER));
    expect(catalogueRead.findMemberLinks).not.toHaveBeenCalled();
    expect(catalogueRead.findNamesByProviderOfferIds).not.toHaveBeenCalled();
  });

  it('answers the failure of the member check as it is, not as "User not found"', async () => {
    const failure = new Error('member read failed');
    const findMemberLinks = linksRead([link(1)]);

    await expect(
      serviceOver({
        userRead: { existsById: jest.fn().mockRejectedValue(failure) },
        catalogueRead: { findMemberLinks },
      }).findMyOffer(hex(USER), { page: 1, limit: 10 }),
    ).rejects.toBe(failure);
    expect(findMemberLinks).not.toHaveBeenCalled();
  });

  it('answers the failure of the links read as it is, and reads no name (#6463 Part 18)', async () => {
    const failure = new Error('links read failed');
    const catalogueRead = {
      findNamesByProviderOfferIds: jest.fn(),
      findMemberLinks: jest.fn().mockRejectedValue(failure),
    };

    await expect(
      serviceOver({ catalogueRead }).findMyOffer(hex(USER), {
        page: 1,
        limit: 10,
      }),
    ).rejects.toBe(failure);
    expect(catalogueRead.findNamesByProviderOfferIds).not.toHaveBeenCalled();
  });

  it('refuses a subject that is not an id before it asks the port anything', async () => {
    const userRead = { existsById: jest.fn().mockResolvedValue(true) };

    await expect(
      serviceOver({ userRead }).findMyOffer('not-an-object-id', {
        page: 1,
        limit: 10,
      }),
    ).rejects.toThrow();
    expect(userRead.existsById).not.toHaveBeenCalled();
  });

  it("reads the member's links once, with the page as a skip and a limit", async () => {
    const findMemberLinks = linksRead([link(1)]);

    await serviceOver({ catalogueRead: { findMemberLinks } }).findMyOffer(
      hex(USER),
      { page: 3, limit: 4 },
    );

    expect(findMemberLinks).toHaveBeenCalledTimes(1);
    expect(findMemberLinks).toHaveBeenCalledWith(hex(USER), {
      skip: 8,
      limit: 4,
    });
  });

  it('sends the member id to the port as lowercase hex, whatever case the caller typed it in (#6463 Part 18)', async () => {
    const findMemberLinks = linksRead([]);

    await serviceOver({ catalogueRead: { findMemberLinks } }).findMyOffer(
      hex(USER).toUpperCase(),
      { page: 1, limit: 10 },
    );

    expect(findMemberLinks).toHaveBeenCalledWith(hex(USER), {
      skip: 0,
      limit: 10,
    });
  });

  it('names each link by the provider ids of the page, each id once, and matches the name on the source too', async () => {
    const findMemberLinks = linksRead([
      link(1, { offer_id: 501 }),
      link(2, { offer_id: 501, source: 'accesstrade', destination_url: 'x' }),
      link(3, { offer_id: 502 }),
    ]);
    const catalogueRead = {
      findMemberLinks,
      findNamesByProviderOfferIds: jest.fn().mockResolvedValue([
        { _id: 'a', offer_id: 501, offer_name: 'Alpha', source: 'involve' },
        {
          _id: 'b',
          offer_id: 501,
          offer_name: 'Alpha AT',
          source: 'accesstrade',
        },
        { _id: 'c', offer_id: 502, offer_name: 'Bravo' },
      ]),
    };

    const rows = await serviceOver({ catalogueRead }).findMyOffer(hex(USER), {
      page: 1,
      limit: 10,
    });

    expect(catalogueRead.findNamesByProviderOfferIds).toHaveBeenCalledTimes(1);
    expect(catalogueRead.findNamesByProviderOfferIds).toHaveBeenCalledWith([
      501, 502,
    ]);
    expect(rows.map((row) => row.offer_name)).toEqual([
      'Alpha',
      'Alpha AT',
      'Bravo',
    ]);
  });

  it('reads no name when the member has no link on the page', async () => {
    const catalogueRead = {
      findNamesByProviderOfferIds: jest.fn(),
      findMemberLinks: linksRead([]),
    };

    await expect(
      serviceOver({ catalogueRead }).findMyOffer(hex(USER), {
        page: 1,
        limit: 10,
      }),
    ).resolves.toEqual([]);
    expect(catalogueRead.findNamesByProviderOfferIds).not.toHaveBeenCalled();
  });

  it('answers the failure of the names read, and tags an Xtra click link with the member id the caller sent', async () => {
    const failure = new Error('names failed');

    await expect(
      serviceOver({
        catalogueRead: {
          findNamesByProviderOfferIds: jest.fn().mockRejectedValue(failure),
          findMemberLinks: linksRead([link(1)]),
        },
      }).findMyOffer(hex(USER), { page: 1, limit: 10 }),
    ).rejects.toBe(failure);

    const rows = await serviceOver({
      catalogueRead: {
        findMemberLinks: linksRead([
          link(2, {
            source: 'involve_xtra_click',
            deeplink: 'https://invl.me/xtra-shop?shop=2422275',
          }),
        ]),
      },
    }).findMyOffer(hex(USER), { page: 1, limit: 10 });
    expect(new URL(String(rows[0].deeplink)).searchParams.get('aff_sub')).toBe(
      `user_id:${hex(USER)}`,
    );
  });
});
