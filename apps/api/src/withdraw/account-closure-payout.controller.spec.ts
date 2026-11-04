import { RequestMethod } from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';

import { TERMS_ACCESS_KEY } from 'src/legal-documents/terms-access.decorator';
import { AccountClosurePayoutController } from './account-closure-payout.controller';
import { WithdrawController } from './withdraw.controller';
import { WithdrawModule } from './withdraw.module';

const USER_ID = '64b0000000000000000a3113';

describe('AccountClosurePayoutController (#3113 slice 2)', () => {
  const handler = AccountClosurePayoutController.prototype.answer;

  it('serves GET /withdraw/account-closure-payout', () => {
    expect(
      Reflect.getMetadata(PATH_METADATA, AccountClosurePayoutController),
    ).toBe('withdraw');
    expect(Reflect.getMetadata(PATH_METADATA, handler)).toBe(
      'account-closure-payout',
    );
    expect(Reflect.getMetadata(METHOD_METADATA, handler)).toBe(
      RequestMethod.GET,
    );
  });

  it('is guarded exactly like the member balance read POST /withdraw/check, with the essential Terms class of the withdraw routes', () => {
    const guards = Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[];

    expect(guards).toHaveLength(2);
    expect(guards).toEqual(
      Reflect.getMetadata(
        GUARDS_METADATA,
        WithdrawController.prototype.checkWithdraw,
      ),
    );
    expect(
      Reflect.getMetadata(TERMS_ACCESS_KEY, AccountClosurePayoutController),
    ).toBe('essential');
  });

  it('answers for the signed-in member only, through AccountClosurePayoutService.answer', async () => {
    const answer = {
      amount: 50,
      currency: 'THB',
      min_withdraw: 50,
      payable: true,
      reason: null,
      bank: { bank_name: 'KBANK', account_last4: '5678' },
      files_on_delete: false,
    };
    const service = { answer: jest.fn().mockResolvedValue(answer) };
    const controller = new AccountClosurePayoutController(service as never);

    await expect(
      controller.answer({ user: { sub: USER_ID } } as never),
    ).resolves.toBe(answer);
    expect(service.answer).toHaveBeenCalledTimes(1);
    expect(service.answer).toHaveBeenCalledWith(USER_ID);
  });

  // The #4740 review L2: a fallback to any request field would let a member
  // read another member's balance, bank name and last 4 digits.
  it('PIN: takes the member id from the verified token only, never from the query, the path, the body or a header', async () => {
    const OTHER_ID = '64b0000000000000000b3113';
    const service = { answer: jest.fn().mockResolvedValue({}) };
    const controller = new AccountClosurePayoutController(service as never);
    const elsewhere = {
      query: { userId: OTHER_ID, user_id: OTHER_ID, id: OTHER_ID },
      params: { id: OTHER_ID, userId: OTHER_ID },
      body: { userId: OTHER_ID, user_id: OTHER_ID },
      headers: { 'x-user-id': OTHER_ID, 'x-member-id': OTHER_ID },
    };

    await controller.answer({ user: { sub: USER_ID }, ...elsewhere } as never);
    await controller.answer({ ...elsewhere } as never);

    expect(service.answer).toHaveBeenCalledTimes(2);
    expect(service.answer).toHaveBeenNthCalledWith(1, USER_ID);
    // No token subject: the service gets nothing (it answers 401), never an
    // id taken from the request.
    expect(service.answer).toHaveBeenNthCalledWith(2, undefined);
  });

  it('WithdrawModule registers it beside WithdrawController', () => {
    const controllers = (Reflect.getMetadata(
      MODULE_METADATA.CONTROLLERS,
      WithdrawModule,
    ) ?? []) as unknown[];

    expect(controllers).toEqual(
      expect.arrayContaining([
        WithdrawController,
        AccountClosurePayoutController,
      ]),
    );
  });
});
