import {
  Controller,
  Get,
  Logger,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { TasksService } from './tasks.service';
import { AffiliateProviderRegistry } from 'src/affiliate/affiliate-provider.registry';
import { syncEnabledAffiliateProviders } from 'src/affiliate/affiliate-sync.util';
import { OfferPendingReviewAlertService } from 'src/ops-alert/offer-pending-review-alert.service';
import {
  JobService,
  rereadRunForOutput,
} from 'src/withdraw/cronjob/job.service';
import { WithdrawService } from 'src/withdraw/withdraw.service';
import {
  AdminWriteOperation,
  AuthAdminGuard,
} from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { Roles } from 'src/admin/roles.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { sharedSecretMatches } from 'src/common/shared-secret-token';

// #5862 (#5899 review I2 sweep): compared in constant time, as SHA-256
// digests through one timingSafeEqual, like every configured-secret check. An
// unset or empty key never matches, as before.
function isFirebaseCronSecret(id: string): boolean {
  return sharedSecretMatches(id, process.env.FIREBASE_API_KEY ?? '');
}

// ScheduleModule (in-process @Cron) is the real scheduler. These HTTP routes
// are admin break-glass only — the previous `id == FIREBASE_API_KEY` gate was
// a PUBLIC client key (effectively unauthenticated money mutation), so the
// whole controller is now behind a real admin JWT + rate limit.
//
// The JWT was the ONLY real control, and it was not enough: RolesGuard fails
// open where no @Roles is declared, so every tier down to `viewer` could fire
// these jobs — including the monthly rank payout (update-conversions-reward)
// and conversion payment status (update-conversions-paid-to-approved). These
// are GETs that mutate money. Break-glass is a superadmin capability, matching
// CommissionsXtraSyncController.
@UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)
@Roles('superadmin')
@RateLimit({ windowMs: 60_000, max: 10 })
@AdminWriteOperation()
@Controller('tasks')
export class TasksController {
  private readonly logger = new Logger(TasksController.name);

  constructor(
    private readonly tasksService: TasksService,
    private readonly registry: AffiliateProviderRegistry,
    private readonly jobService: JobService,
    private readonly withdrawService: WithdrawService,
    private readonly pendingReviewAlerts: OfferPendingReviewAlertService,
  ) {}

  @Get('update-offers/:id')
  async updateOffers(@Param('id') id: string) {
    if (!isFirebaseCronSecret(id)) {
      return { message: 'error' };
    }
    // Break-glass manual trigger of the offer-sync that the monthly cron runs.
    // Same registry dispatch, error-isolated per provider.
    // Same batched ops alert as the cron — a manual run must not differ.
    await syncEnabledAffiliateProviders(
      this.registry,
      this.logger,
      this.pendingReviewAlerts,
    );
  }

  @Get('update-points/:id')
  async updatePoints(@Param('id') id: string) {
    if (!isFirebaseCronSecret(id)) {
      return { message: 'error' };
    }

    return this.tasksService.awardApprovedConversionPoints();
  }

  @Get('update-conversions/:id')
  async updateConversions(@Param('id') id: string) {
    if (!isFirebaseCronSecret(id)) {
      return { message: 'error' };
    }
    await this.jobService.syncConversion();
  }

  @Get('update-conversions-reward/:id')
  async addConversionReward(@Param('id') id: string) {
    if (!isFirebaseCronSecret(id)) {
      return { message: 'error' };
    }
    await this.withdrawService.adminAddRewardConversionForQuest();
  }

  @Get('update-conversions-paid-to-approved/:id')
  async changeConversionPaid(@Param('id') id: string) {
    if (!isFirebaseCronSecret(id)) {
      return { message: 'error' };
    }
    // Return the receipt: the backfill migration will not touch a row that has
    // no lifecycle transition, so the operator needs to see which rows this
    // sweep actually journaled (`not_upserted` are the ones it did not).
    return this.tasksService.changeConversionPaid();
  }

  @Get('update-status-conversions-is-pending/:id')
  async updateStatusConversionIsPending(@Param('id') id: string) {
    if (!isFirebaseCronSecret(id)) {
      return { message: 'error' };
    }
    return await this.tasksService.updateStatusConversionIsPending();
  }

  @Get('get-spacial-point-next-round/:id')
  async getSpacialPointNextRound(@Param('id') id: string) {
    if (!isFirebaseCronSecret(id)) {
      return { message: 'error' };
    }
    return this.tasksService.getSpacialPointNextRound();
  }

  @Get('reconcile-conversions/:id')
  async reconcileConversions(
    @Param('id') id: string,
    @Query('months') months?: string,
  ) {
    if (!isFirebaseCronSecret(id)) {
      return { message: 'error' };
    }
    const monthsBack = months ? parseInt(months, 10) : 4;
    // #6358 review of #6559: the count of saved orders, not every saved id.
    return rereadRunForOutput(
      await this.jobService.reconcileInvolveHistoricalCohorts(monthsBack),
    );
  }
}
