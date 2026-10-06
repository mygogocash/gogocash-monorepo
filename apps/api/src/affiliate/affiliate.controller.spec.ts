import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

import {
  AFFILIATE_TRACKING_RATE_LIMIT,
  AFFILIATE_TRACKING_STATUS_RATE_LIMIT,
  AffiliateController,
  MINT_RESPONSE_BUDGET_MS,
} from './affiliate.controller';

/** Minimal express-response double: only `status` is used (passthrough mode). */
function responseDouble() {
  return { status: jest.fn() };
}

describe('AffiliateController', () => {
  it('authenticates and checks current terms before consuming the shared mint budget', () => {
    expect(
      Reflect.getMetadata(
        GUARDS_METADATA,
        AffiliateController.prototype.mintTrackingLink,
      ),
    ).toEqual([FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard]);
    expect(
      Reflect.getMetadata(
        RATE_LIMIT_KEY,
        AffiliateController.prototype.mintTrackingLink,
      ),
    ).toEqual(AFFILIATE_TRACKING_RATE_LIMIT);
  });

  // #1331 — the poll must NOT share the mint's 20/min bucket: one click-out
  // fires many status reads and would 429 the member mid-redirect.
  it('guards the status poll like the mint but on its own rate-limit budget', () => {
    expect(
      Reflect.getMetadata(
        GUARDS_METADATA,
        AffiliateController.prototype.trackingLinkStatus,
      ),
    ).toEqual([FirebaseAuthGuard, TermsAcceptanceGuard, RateLimitGuard]);
    const statusBudget = Reflect.getMetadata(
      RATE_LIMIT_KEY,
      AffiliateController.prototype.trackingLinkStatus,
    );
    expect(statusBudget).toEqual(AFFILIATE_TRACKING_STATUS_RATE_LIMIT);
    expect(statusBudget).not.toEqual(AFFILIATE_TRACKING_RATE_LIMIT);
    expect(statusBudget.key).not.toBe(AFFILIATE_TRACKING_RATE_LIMIT.key);
  });

  const dto = {
    source: 'optimise' as const,
    offer_id: 42,
    merchant_id: 7,
    deeplink: '',
  };
  const verifiedRequest = {
    user: { sub: '68bf99fed9667685c1637607' },
  } as never;

  it('derives the tracking owner from the verified request instead of the body', async () => {
    const tracking = {
      mintForUserWithinBudget: jest.fn().mockResolvedValue({
        status: 'ready',
        deeplink: 'https://tracking.example/user',
      }),
    };
    const controller = new AffiliateController(tracking as never);
    const res = responseDouble();

    const body = await controller.mintTrackingLink(
      dto,
      verifiedRequest,
      res as never,
    );

    expect(tracking.mintForUserWithinBudget).toHaveBeenCalledWith(
      dto,
      '68bf99fed9667685c1637607',
      MINT_RESPONSE_BUDGET_MS,
      // No X-GoGoCash-Client header: the tap records no build (#3096).
      undefined,
    );
    // A ready mint keeps the pre-#1331 wire shape and the route's own status.
    expect(body).toEqual({ deeplink: 'https://tracking.example/user' });
    expect(res.status).not.toHaveBeenCalled();
  });

  it('passes the app build from X-GoGoCash-Client to the tap record (#3096)', async () => {
    const tracking = {
      mintForUserWithinBudget: jest.fn().mockResolvedValue({
        status: 'ready',
        deeplink: 'https://tracking.example/user',
      }),
    };
    const controller = new AffiliateController(tracking as never);

    await controller.mintTrackingLink(
      dto,
      {
        user: { sub: '68bf99fed9667685c1637607' },
        headers: { 'x-gogocash-client': 'android/1.0.10' },
      } as never,
      responseDouble() as never,
    );

    expect(tracking.mintForUserWithinBudget).toHaveBeenCalledWith(
      dto,
      '68bf99fed9667685c1637607',
      MINT_RESPONSE_BUDGET_MS,
      { platform: 'android', version: '1.0.10' },
    );
  });

  it('answers 202 with a pending body when the mint outlives the response budget', async () => {
    const tracking = {
      mintForUserWithinBudget: jest
        .fn()
        .mockResolvedValue({ status: 'pending' }),
    };
    const controller = new AffiliateController(tracking as never);
    const res = responseDouble();

    const body = await controller.mintTrackingLink(
      dto,
      verifiedRequest,
      res as never,
    );

    expect(res.status).toHaveBeenCalledWith(202);
    // Signalled in the BODY too: the app client discards the status on any 2xx.
    expect(body).toEqual({ pending: true });
  });

  it('status > returns the link once the background mint has landed', async () => {
    const tracking = {
      readMintStatus: jest.fn().mockResolvedValue({
        status: 'ready',
        deeplink: 'https://tracking.example/ready',
      }),
    };
    const controller = new AffiliateController(tracking as never);
    const res = responseDouble();

    const body = await controller.trackingLinkStatus(
      dto,
      verifiedRequest,
      res as never,
    );

    expect(tracking.readMintStatus).toHaveBeenCalledWith(
      dto,
      '68bf99fed9667685c1637607',
    );
    expect(body).toEqual({ deeplink: 'https://tracking.example/ready' });
    expect(res.status).not.toHaveBeenCalled();
  });

  it('status > keeps answering 202 while the mint is still running', async () => {
    const tracking = {
      readMintStatus: jest.fn().mockResolvedValue({ status: 'pending' }),
    };
    const controller = new AffiliateController(tracking as never);
    const res = responseDouble();

    const body = await controller.trackingLinkStatus(
      dto,
      verifiedRequest,
      res as never,
    );

    expect(res.status).toHaveBeenCalledWith(202);
    expect(body).toEqual({ pending: true });
  });
});
