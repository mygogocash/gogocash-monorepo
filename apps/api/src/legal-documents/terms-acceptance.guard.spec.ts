import { HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TermsAcceptanceGuard } from './terms-acceptance.guard';
import { TERMS_ACCESS_KEY } from './terms-access.decorator';

describe('TermsAcceptanceGuard', () => {
  const status = jest.fn();
  const reflector = { getAllAndOverride: jest.fn() } as unknown as Reflector;
  const guard = new TermsAcceptanceGuard(reflector, {
    acceptanceStatus: status,
  } as never);

  const context = {
    getHandler: () => function handler() {},
    getClass: () => class Controller {},
    switchToHttp: () => ({
      getRequest: () => ({ user: { sub: '507f1f77bcf86cd799439011' } }),
    }),
  } as never;

  beforeEach(() => jest.clearAllMocks());

  it('allows explicitly essential routes without a database lookup', async () => {
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue('essential');
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(status).not.toHaveBeenCalled();
    expect(reflector.getAllAndOverride).toHaveBeenCalledWith(
      TERMS_ACCESS_KEY,
      expect.any(Array),
    );
  });

  it('blocks a classified route when current Terms are not accepted', async () => {
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue(
      'current_required',
    );
    status.mockResolvedValue({ required: true, current: { version: '2.3' } });
    try {
      await guard.canActivate(context);
      throw new Error('expected rejection');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(428);
      expect((error as HttpException).getResponse()).toMatchObject({
        code: 'TERMS_REACCEPTANCE_REQUIRED',
      });
    }
  });

  it('fails closed when a guarded route has no explicit classification', async () => {
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue(undefined);
    await expect(guard.canActivate(context)).rejects.toThrow(/classification/i);
  });
});
