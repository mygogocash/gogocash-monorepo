import 'reflect-metadata';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';

import {
  AFFILIATE_TRACKING_RATE_LIMIT,
  AffiliateController,
} from './affiliate.controller';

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

  it('derives the tracking owner from the verified request instead of the body', async () => {
    const tracking = {
      mintForUser: jest
        .fn()
        .mockResolvedValue({ deeplink: 'https://tracking.example/user' }),
    };
    const controller = new AffiliateController(tracking as never);
    const dto = {
      source: 'optimise' as const,
      offer_id: 42,
      merchant_id: 7,
      deeplink: '',
    };

    await controller.mintTrackingLink(dto, {
      user: { sub: '68bf99fed9667685c1637607' },
    } as never);

    expect(tracking.mintForUser).toHaveBeenCalledWith(
      dto,
      '68bf99fed9667685c1637607',
    );
  });
});
