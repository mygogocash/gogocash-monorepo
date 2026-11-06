import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import type { Request } from 'express';

import type { ProductAccessGate } from 'src/product-access/product-access-gate';
import { productAccessGateOver } from 'src/test-support/product-access-gate';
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
        allows: jest.fn().mockResolvedValue(true),
      } as unknown as ProductAccessGate,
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
      allows: jest.fn().mockResolvedValue(allowed),
    } as unknown as ProductAccessGate,
  );
}

function reqWithSub(sub: string): Request {
  return { user: { sub } } as unknown as Request;
}

/**
 * #4921: the country switch (`feature.spend`) holds on the server, on every
 * Spend route, not only by hiding the tab in the app. The gate is real here
 * (product access and the app menu switch); only Mongo is faked.
 */
describe.each(['everyone', 'allowlist'] as const)(
  'SpendController country switch, %s mode',
  (mode) => {
    const TH_MEMBER = '507f1f77bcf86cd7994390b1';
    const VN_MEMBER = '507f1f77bcf86cd7994390b2';

    function controllerOver(failing?: { members?: Error; switches?: Error }) {
      const spend = {
        summary: jest.fn().mockResolvedValue({ month: '2026-11' }),
        listMonths: jest.fn(),
        listTxs: jest.fn(),
        addTx: jest.fn(),
        updateTx: jest.fn(),
        deleteTx: jest.fn(),
        listCategories: jest.fn(),
        createCategory: jest.fn(),
      };
      const imports = {
        enqueue: jest.fn(),
        getJob: jest.fn(),
        countSucceeded: jest.fn().mockResolvedValue(0),
      };
      const bankLink = { status: jest.fn(), startConnect: jest.fn() };
      const { gate } = productAccessGateOver({
        modes: { spend: mode },
        grants: { spend: [TH_MEMBER, VN_MEMBER] },
        members: {
          [TH_MEMBER]: { market: 'TH' },
          [VN_MEMBER]: { market: 'VN' },
        },
        // Compare is on in Vietnam, so a check of the wrong product shows.
        switches: {
          TH: { spend: 'live', compare: 'hidden' },
          VN: { spend: 'hidden', compare: 'live' },
        },
        failing,
      });
      const controller = new SpendController(
        spend as unknown as SpendService,
        imports as unknown as SpendImportService,
        bankLink as never,
        gate,
      );
      return { controller, spend, mocks: [spend, imports, bankLink] };
    }

    const upload = {
      buffer: Buffer.from('date,amount\n'),
      originalname: 'a.csv',
    } as Express.Multer.File;
    const ROUTES: Record<
      string,
      (controller: SpendController, req: Request) => Promise<unknown>
    > = {
      summary: (c, req) => c.summary(req, '2026-11'),
      listMonths: (c, req) => c.listMonths(req),
      listTxs: (c, req) => c.listTxs(req, '2026-11'),
      addTx: (c, req) =>
        c.addTx(req, {
          amount_minor: 100,
          type: 'expense',
          occurred_on: '2026-11-01',
          category: 'อาหาร',
        }),
      updateTx: (c, req) => c.updateTx(req, 'tx-1', { note: 'n' }),
      deleteTx: (c, req) => c.deleteTx(req, 'tx-1'),
      enqueueImport: (c, req) => c.enqueueImport(req, upload),
      readSlip: (c, req) => c.readSlip(req, upload),
      bankLinkStatus: (c, req) => c.bankLinkStatus(req),
      startBankLink: (c, req) => c.startBankLink(req),
      getImport: (c, req) => c.getImport(req, 'job-1'),
      listCategories: (c, req) => c.listCategories(req),
      createCategory: (c, req) =>
        c.createCategory(req, { name: 'Pets', type: 'expense' }),
    };

    it('lists every Spend route, so a new one cannot skip these cases', () => {
      const routes = Object.getOwnPropertyNames(SpendController.prototype)
        .filter((name) => name !== 'constructor')
        .filter((name) =>
          Reflect.hasMetadata(
            PATH_METADATA,
            (SpendController.prototype as unknown as Record<string, object>)[
              name
            ],
          ),
        );
      expect(routes.sort()).toEqual(Object.keys(ROUTES).sort());
    });

    it.each(Object.keys(ROUTES))(
      'given GoGoSpend off in Vietnam > then %s answers 404 to a Vietnam member and does nothing',
      async (route) => {
        const { controller, mocks } = controllerOver();
        await expect(
          ROUTES[route](controller, reqWithSub(VN_MEMBER)),
        ).rejects.toBeInstanceOf(NotFoundException);
        for (const mock of mocks) {
          for (const fn of Object.values(mock)) {
            expect(fn).not.toHaveBeenCalled();
          }
        }
      },
    );

    it.each(['members', 'switches'] as const)(
      'given the %s read times out > then the summary fails and nothing is read or written (review L3)',
      async (read) => {
        const timedOut = Object.assign(
          new Error('operation exceeded time limit'),
          {
            codeName: 'MaxTimeMSExpired',
          },
        );
        const { controller, mocks } = controllerOver({ [read]: timedOut });
        await expect(
          controller.summary(reqWithSub(TH_MEMBER), '2026-11'),
        ).rejects.toBe(timedOut);
        for (const mock of mocks) {
          for (const fn of Object.values(mock)) {
            expect(fn).not.toHaveBeenCalled();
          }
        }
      },
    );

    it('given GoGoSpend on in Thailand > then a Thailand member still gets the summary', async () => {
      const { controller, spend } = controllerOver();
      await expect(
        controller.summary(reqWithSub(TH_MEMBER), '2026-11'),
      ).resolves.toEqual({ month: '2026-11', successful_import_count: 0 });
      expect(spend.summary).toHaveBeenCalledWith(TH_MEMBER, '2026-11');
    });
  },
);
