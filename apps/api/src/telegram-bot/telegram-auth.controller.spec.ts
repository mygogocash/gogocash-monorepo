import { HttpStatus } from '@nestjs/common';
import type { Response } from 'express';

import { TelegramAuthController } from './telegram-auth.controller';
import type { TelegramBotService } from './telegram-bot.service';

// prod-readiness F4: /complete and /success are unfinished MOCK endpoints that
// mint a JWT_SECRET-signed session token from an unvalidated sessionId. A token
// minted here is accepted by FirebaseAuthGuard platform-wide, so the endpoints
// must be default-denied (only reachable when TELEGRAM_MOCK_AUTH_ENABLED=true).
describe('TelegramAuthController mock-auth default-deny', () => {
  const ORIGINAL = process.env.TELEGRAM_MOCK_AUTH_ENABLED;

  const makeService = () =>
    ({
      generateJwtToken: jest.fn().mockReturnValue('forged.jwt.token'),
      storeLoginSession: jest.fn(),
      getLoginSession: jest.fn(),
      sendLoginToken: jest.fn(),
      deleteLoginSession: jest.fn(),
    }) as unknown as jest.Mocked<TelegramBotService>;

  const makeRes = () => {
    const res = {
      status: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    return res as unknown as Response & {
      status: jest.Mock;
      send: jest.Mock;
      json: jest.Mock;
    };
  };

  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.TELEGRAM_MOCK_AUTH_ENABLED;
    else process.env.TELEGRAM_MOCK_AUTH_ENABLED = ORIGINAL;
  });

  it('completeLogin returns 404 and does NOT mint a token when the mock flag is unset', async () => {
    delete process.env.TELEGRAM_MOCK_AUTH_ENABLED;
    const service = makeService();
    const controller = new TelegramAuthController(service);
    const res = makeRes();

    await controller.completeLogin(
      { sessionId: 'deadbeefdeadbeef', type: 'email' },
      res,
    );

    expect(res.status).toHaveBeenCalledWith(HttpStatus.NOT_FOUND);
    expect(service.generateJwtToken).not.toHaveBeenCalled();
    expect(res.json).not.toHaveBeenCalled();
  });

  it('successPage returns 404 and does NOT mint a token when the mock flag is unset', async () => {
    process.env.TELEGRAM_MOCK_AUTH_ENABLED = 'false';
    const service = makeService();
    const controller = new TelegramAuthController(service);
    const res = makeRes();

    await controller.successPage('deadbeefdeadbeef', res);

    expect(res.status).toHaveBeenCalledWith(HttpStatus.NOT_FOUND);
    expect(service.generateJwtToken).not.toHaveBeenCalled();
    expect(service.getLoginSession).not.toHaveBeenCalled();
  });

  it('completeLogin still mints when explicitly opted in (local demo)', async () => {
    process.env.TELEGRAM_MOCK_AUTH_ENABLED = 'true';
    const service = makeService();
    const controller = new TelegramAuthController(service);
    const res = makeRes();

    await controller.completeLogin(
      { sessionId: 'deadbeefdeadbeef', type: 'email' },
      res,
    );

    expect(service.generateJwtToken).toHaveBeenCalledTimes(1);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: true, token: 'forged.jwt.token' }),
    );
  });
});
