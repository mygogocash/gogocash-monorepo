import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';

import { resolveAppChrome, type AppChromeRowLike } from '@gogocash/contracts';

import type { AppChromeService } from 'src/app-chrome/app-chrome.service';
import { ProductAccessService } from 'src/product-access/product-access.service';
import { SpendController } from './spend.controller';
import { SpendImportService } from './spend-import.service';
import { SpendService } from './spend.service';

const USER_ID = '507f1f77bcf86cd799439011';

describe('SpendController allowlist', () => {
  it('404s when product access denies the member', async () => {
    const spend = {
      summary: jest.fn().mockResolvedValue({
        month: '2025-12',
        expense_minor: 0,
        income_minor: 0,
        pie: [],
        tx_count: 0,
      }),
      listTxs: jest.fn(),
      addTx: jest.fn(),
    };
    const controller = makeController(spend, false);

    await expect(
      controller.summary(reqWithSub(USER_ID), '2025-12'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(spend.summary).not.toHaveBeenCalled();
  });

  it('401s when the session has no subject', async () => {
    const spend = { summary: jest.fn(), listTxs: jest.fn(), addTx: jest.fn() };
    const controller = makeController(spend, true);
    await expect(
      controller.summary({ user: {} } as Request, '2025-12'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('forwards an allowed add then summary in satang', async () => {
    const spend = {
      summary: jest.fn().mockResolvedValue({
        month: '2025-12',
        expense_minor: 29000,
        income_minor: 0,
        pie: [{ category: 'อาหาร', amount_minor: 29000 }],
        tx_count: 1,
      }),
      listTxs: jest.fn(),
      addTx: jest.fn().mockResolvedValue({ id: 'abc' }),
    };
    const controller = makeController(spend, true);

    await expect(
      controller.addTx(reqWithSub(USER_ID), {
        amount_minor: 29000,
        type: 'expense',
        occurred_on: '2025-12-01',
        category: 'อาหาร',
      }),
    ).resolves.toEqual({ id: 'abc' });
    expect(spend.addTx).toHaveBeenCalledWith(USER_ID, {
      amount_minor: 29000,
      type: 'expense',
      occurred_on: '2025-12-01',
      category: 'อาหาร',
    });

    await expect(
      controller.summary(reqWithSub(USER_ID), '2025-12'),
    ).resolves.toMatchObject({
      expense_minor: 29000,
      month: '2025-12',
      successful_import_count: 0,
    });
    expect(spend.summary).toHaveBeenCalledWith(USER_ID, '2025-12');
  });

  it('attaches successful import count for the LINE share gate', async () => {
    const spend = {
      summary: jest.fn().mockResolvedValue({
        month: '2025-12',
        expense_minor: 0,
        income_minor: 0,
        pie: [],
        tx_count: 0,
      }),
      listTxs: jest.fn(),
      addTx: jest.fn(),
    };
    const controller = new SpendController(
      spend as unknown as SpendService,
      {
        enqueue: jest.fn(),
        getJob: jest.fn(),
        countSucceeded: jest.fn().mockResolvedValue(20),
      } as unknown as SpendImportService,
      { status: jest.fn(), startConnect: jest.fn() } as never,
      {
        canUse: jest.fn().mockResolvedValue(true),
        memberCountry: jest.fn().mockResolvedValue('TH'),
      } as unknown as ProductAccessService,
      chromeWith('feature.spend', { TH: 'live' }),
    );

    await expect(
      controller.summary(reqWithSub(USER_ID), '2025-12'),
    ).resolves.toMatchObject({ successful_import_count: 20 });
  });
});

/**
 * The month dropdown on the summary card (owner call 2026-09-06). Same gate as
 * every other read here: a member outside the product allowlist gets a 404, not
 * a list of the months they have records in.
 */
describe('SpendController month list', () => {
  it('given an allowed member > then it hands back the months the service found', async () => {
    const months = [
      { month: '2026-09', expense_minor: 8900, income_minor: 0 },
      { month: '2026-08', expense_minor: 24000, income_minor: 3200000 },
    ];
    const spend = { listMonths: jest.fn().mockResolvedValue(months) };
    const controller = makeController(spend, true);

    await expect(controller.listMonths(reqWithSub(USER_ID))).resolves.toEqual(
      months,
    );
    expect(spend.listMonths).toHaveBeenCalledWith(USER_ID);
  });

  it('given a member product access denies > then it 404s without asking the service', async () => {
    const spend = { listMonths: jest.fn() };
    const controller = makeController(spend, false);

    await expect(
      controller.listMonths(reqWithSub(USER_ID)),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(spend.listMonths).not.toHaveBeenCalled();
  });

  it('given a session with no subject > then it 401s', async () => {
    const controller = makeController({ listMonths: jest.fn() }, true);
    await expect(
      controller.listMonths({ user: {} } as Request),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

/**
 * #4921 — the per-country switch (`feature.spend`) is enforced on the server,
 * not only by hiding the tab. Product access and the switch are both real
 * here; only Mongo is faked, so the mode rules and the Thailand default are
 * the production ones.
 */
describe.each(['everyone', 'allowlist'] as const)(
  'SpendController country switch in %s mode',
  (mode) => {
    const TH_MEMBER = '507f1f77bcf86cd7994390a1';
    const VN_MEMBER = '507f1f77bcf86cd7994390a2';
    const NO_COUNTRY_MEMBER = '507f1f77bcf86cd7994390a3';
    const users = {
      [TH_MEMBER]: 'TH',
      [VN_MEMBER]: 'VN',
      [NO_COUNTRY_MEMBER]: undefined,
    };

    function spendService() {
      return {
        summary: jest.fn().mockResolvedValue({ month: '2026-11' }),
        listMonths: jest.fn().mockResolvedValue([]),
        listTxs: jest.fn().mockResolvedValue([]),
        addTx: jest.fn().mockResolvedValue({ id: 'tx' }),
      };
    }

    function controllerFor(
      spend: Record<string, unknown>,
      switches: Record<string, 'live' | 'hidden'>,
    ): SpendController {
      return new SpendController(
        spend as unknown as SpendService,
        {
          countSucceeded: jest.fn().mockResolvedValue(0),
        } as unknown as SpendImportService,
        { status: jest.fn(), startConnect: jest.fn() } as never,
        productAccessOver({
          mode,
          // Allowlist mode grants every member, so only the country decides.
          grants: mode === 'allowlist' ? Object.keys(users) : [],
          users,
        }),
        chromeWith('feature.spend', switches),
      );
    }

    it('given Spend off in Vietnam > then a Vietnam member gets 404 from every Spend call', async () => {
      const spend = spendService();
      const controller = controllerFor(spend, { TH: 'live', VN: 'hidden' });
      const req = reqWithSub(VN_MEMBER);

      await expect(controller.summary(req, '2026-11')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(controller.listMonths(req)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(controller.listTxs(req, '2026-11')).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(
        controller.addTx(req, {
          amount_minor: 100,
          type: 'expense',
          occurred_on: '2026-11-01',
          category: 'อาหาร',
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(spend.summary).not.toHaveBeenCalled();
      expect(spend.listMonths).not.toHaveBeenCalled();
      expect(spend.listTxs).not.toHaveBeenCalled();
      expect(spend.addTx).not.toHaveBeenCalled();
    });

    it('given Spend on in Thailand > then a Thailand member still gets in', async () => {
      const spend = spendService();
      const controller = controllerFor(spend, { TH: 'live', VN: 'hidden' });

      await expect(
        controller.listMonths(reqWithSub(TH_MEMBER)),
      ).resolves.toEqual([]);
      expect(spend.listMonths).toHaveBeenCalledWith(TH_MEMBER);
    });

    it('given a member with no country stored > then they are judged as Thailand', async () => {
      const spend = spendService();
      const req = reqWithSub(NO_COUNTRY_MEMBER);

      await expect(
        controllerFor(spend, { TH: 'live', VN: 'hidden' }).listMonths(req),
      ).resolves.toEqual([]);
      await expect(
        controllerFor(spend, { TH: 'hidden', VN: 'live' }).listMonths(req),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(spend.listMonths).toHaveBeenCalledTimes(1);
    });
  },
);

/** Real ProductAccessService over in-memory rows: mode, grants, user countries. */
function productAccessOver(seed: {
  mode: string;
  grants: string[];
  users: Record<string, string | undefined>;
}): ProductAccessService {
  const accessModel = {
    findOne: ({ product }: { product: string }) => ({
      lean: async () => ({ product, mode: seed.mode }),
    }),
  };
  const grantModel = {
    find: () => ({
      select: () => ({
        lean: async () => seed.grants.map((user_id) => ({ user_id })),
      }),
    }),
  };
  const userModel = {
    findById: (id: string) => ({
      select: () => ({
        lean: async () =>
          id in seed.users
            ? {
                _id: id,
                ...(seed.users[id] ? { country: seed.users[id] } : {}),
              }
            : null,
      }),
    }),
  };
  return new ProductAccessService(
    accessModel as never,
    grantModel as never,
    userModel as never,
  );
}

/** The per-country switch as `AppChromeService.getPublicChrome` resolves it. */
function chromeWith(
  slot: 'feature.spend' | 'feature.compare',
  switches: Record<string, 'live' | 'hidden'>,
): AppChromeService {
  const rows: AppChromeRowLike[] = Object.entries(switches).map(
    ([market, destination]) => ({ market, slot, destination }),
  );
  return {
    getPublicChrome: async (market?: string) => ({
      ...resolveAppChrome(rows, market),
      market: market ?? null,
    }),
  } as unknown as AppChromeService;
}

function makeController(
  spend: Record<string, unknown>,
  allowed: boolean,
): SpendController {
  return new SpendController(
    spend as unknown as SpendService,
    {
      enqueue: jest.fn(),
      getJob: jest.fn(),
      countSucceeded: jest.fn().mockResolvedValue(0),
    } as unknown as SpendImportService,
    { status: jest.fn(), startConnect: jest.fn() } as never,
    {
      canUse: jest.fn().mockResolvedValue(allowed),
      memberCountry: jest.fn().mockResolvedValue('TH'),
    } as unknown as ProductAccessService,
    chromeWith('feature.spend', { TH: 'live' }),
  );
}

function reqWithSub(sub: string): Request {
  return { user: { sub } } as unknown as Request;
}
