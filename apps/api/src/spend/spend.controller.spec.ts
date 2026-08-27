import { UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';

import { SpendController } from './spend.controller';
import { SpendImportService } from './spend-import.service';
import { SpendService } from './spend.service';

const USER_ID = '507f1f77bcf86cd799439011';

describe('SpendController allowlist', () => {
  afterEach(() => {
    delete process.env.SPEND_ALLOWLIST_USER_IDS;
  });

  it('admits every spend read when the allowlist is empty', async () => {
    delete process.env.SPEND_ALLOWLIST_USER_IDS;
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
    const imports = { enqueue: jest.fn(), getJob: jest.fn() };
    const bankLink = { status: jest.fn(), startConnect: jest.fn() };
    const controller = new SpendController(
      spend as unknown as SpendService,
      imports as unknown as SpendImportService,
      bankLink as never,
    );

    await expect(
      controller.summary(reqWithSub(USER_ID), '2025-12'),
    ).resolves.toMatchObject({ month: '2025-12' });
    expect(spend.summary).toHaveBeenCalledWith(USER_ID, '2025-12');
  });

  it('401s when the session has no subject', async () => {
    process.env.SPEND_ALLOWLIST_USER_IDS = USER_ID;
    const spend = { summary: jest.fn(), listTxs: jest.fn(), addTx: jest.fn() };
    const controller = new SpendController(
      spend as unknown as SpendService,
      {
        enqueue: jest.fn(),
        getJob: jest.fn(),
      } as unknown as SpendImportService,
      { status: jest.fn(), startConnect: jest.fn() } as never,
    );
    await expect(
      controller.summary({ user: {} } as Request, '2025-12'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('forwards an allowlisted add then summary in satang', async () => {
    process.env.SPEND_ALLOWLIST_USER_IDS = USER_ID;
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
    const controller = new SpendController(
      spend as unknown as SpendService,
      {
        enqueue: jest.fn(),
        getJob: jest.fn(),
      } as unknown as SpendImportService,
      { status: jest.fn(), startConnect: jest.fn() } as never,
    );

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
    ).resolves.toMatchObject({ expense_minor: 29000, month: '2025-12' });
    expect(spend.summary).toHaveBeenCalledWith(USER_ID, '2025-12');
  });
});

function reqWithSub(sub: string): Request {
  return { user: { sub } } as unknown as Request;
}
