import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity } from '@nestjs/swagger';
import { Request } from 'express';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { TermsAccess } from 'src/legal-documents/terms-access.decorator';
import type { AccountClosurePayoutAnswer } from './account-closure-payout';
import { AccountClosurePayoutService } from './account-closure-payout.service';

/**
 * #3113 decision 17, slice 2: the read behind the app's "withdraw first" step
 * before a member deletes their account. The answer is built from
 * AccountClosurePayoutService.plan(), the plan the deletion's filing runs.
 *
 * Guarded exactly like the member's balance read `POST /withdraw/check`
 * (FirebaseAuthGuard, then TermsAcceptanceGuard, with the `essential` Terms
 * class of every withdraw route) and, like the member's other withdraw reads,
 * not rate limited. It takes no body. It has its own controller so that
 * WithdrawController's constructor, and every spec that builds it, stay as
 * they are.
 */
@Controller('withdraw')
@TermsAccess('essential')
export class AccountClosurePayoutController {
  constructor(private readonly closurePayout: AccountClosurePayoutService) {}

  @UseGuards(FirebaseAuthGuard, TermsAcceptanceGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('account-closure-payout')
  answer(@Req() req: Request): Promise<AccountClosurePayoutAnswer> {
    // The signed-in member only: the id comes from the verified token.
    const userId = (req.user as { sub?: string } | undefined)?.sub;
    return this.closurePayout.answer(userId);
  }
}
