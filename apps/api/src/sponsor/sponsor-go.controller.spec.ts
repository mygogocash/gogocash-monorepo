import { UnauthorizedException } from '@nestjs/common';

import { SponsorGoController } from './sponsor-go.controller';
import type { SponsorGoService } from './sponsor-go.service';

/**
 * Callers: Jest. API: GET /go/:code guest path.
 * User instruction: guest go no event.
 */
describe('SponsorGoController guest path', () => {
  const prevFrontend = process.env.CUSTOMER_FRONTEND_URL;

  afterEach(() => {
    if (prevFrontend === undefined) {
      delete process.env.CUSTOMER_FRONTEND_URL;
    } else {
      process.env.CUSTOMER_FRONTEND_URL = prevFrontend;
    }
  });

  it('guest JSON /go does not call redirectAuthenticated (no event)', async () => {
    const go = {
      redirectAuthenticated: jest.fn(),
    };
    const controller = new SponsorGoController(
      go as unknown as SponsorGoService,
    );
    const res = { redirect: jest.fn(), status: jest.fn(), json: jest.fn() };

    await expect(
      controller.redirect(
        'abc123',
        {
          user: undefined,
          headers: { accept: 'application/json' },
        } as never,
        res as never,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(go.redirectAuthenticated).not.toHaveBeenCalled();
    expect(res.redirect).not.toHaveBeenCalled();
  });

  it('guest HTML /go 302s to customer app hop (no event)', async () => {
    process.env.CUSTOMER_FRONTEND_URL = 'https://app.example.test';
    const go = { redirectAuthenticated: jest.fn() };
    const controller = new SponsorGoController(
      go as unknown as SponsorGoService,
    );
    const res = { redirect: jest.fn() };

    await controller.redirect(
      'code_xyz',
      {
        user: undefined,
        headers: { accept: 'text/html' },
      } as never,
      res as never,
    );

    expect(go.redirectAuthenticated).not.toHaveBeenCalled();
    expect(res.redirect).toHaveBeenCalledWith(
      302,
      'https://app.example.test/go/code_xyz',
    );
  });

  it('guest JSON body signals login_required + code for pending intent', async () => {
    const go = { redirectAuthenticated: jest.fn() };
    const controller = new SponsorGoController(
      go as unknown as SponsorGoService,
    );

    try {
      await controller.redirect(
        'code_xyz',
        {
          user: undefined,
          headers: { accept: 'application/json' },
        } as never,
        { redirect: jest.fn() } as never,
      );
      fail('expected UnauthorizedException');
    } catch (error) {
      expect(error).toBeInstanceOf(UnauthorizedException);
      const body = (error as UnauthorizedException).getResponse();
      expect(body).toMatchObject({
        login_required: true,
        code: 'code_xyz',
        reason: 'login_required',
      });
    }
  });

  it('authed JSON returns location without Nest redirect', async () => {
    const go = {
      redirectAuthenticated: jest.fn().mockResolvedValue({
        location: 'https://merchant.example/track',
        click_id: 'clk_1',
      }),
    };
    const controller = new SponsorGoController(
      go as unknown as SponsorGoService,
    );
    const json = jest.fn();
    const status = jest.fn().mockReturnValue({ json });
    const res = { redirect: jest.fn(), status, json };

    await controller.redirect(
      'code_ok',
      {
        user: { sub: 'user-1' },
        headers: { accept: 'application/json' },
      } as never,
      res as never,
    );

    expect(go.redirectAuthenticated).toHaveBeenCalledWith(
      'code_ok',
      'user-1',
      undefined,
    );
    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({
      location: 'https://merchant.example/track',
      click_id: 'clk_1',
    });
    expect(res.redirect).not.toHaveBeenCalled();
  });

  it('authed JSON passes the app build from X-GoGoCash-Client to the tap record (#3096)', async () => {
    const go = {
      redirectAuthenticated: jest.fn().mockResolvedValue({
        location: 'https://merchant.example/track',
        click_id: 'clk_1',
      }),
    };
    const controller = new SponsorGoController(
      go as unknown as SponsorGoService,
    );
    const json = jest.fn();
    const res = {
      redirect: jest.fn(),
      status: jest.fn().mockReturnValue({ json }),
      json,
    };

    await controller.redirect(
      'code_ok',
      {
        user: { sub: 'user-1' },
        headers: {
          accept: 'application/json',
          'x-gogocash-client': 'android/1.0.10',
        },
      } as never,
      res as never,
    );

    expect(go.redirectAuthenticated).toHaveBeenCalledWith('code_ok', 'user-1', {
      platform: 'android',
      version: '1.0.10',
    });
  });
});
