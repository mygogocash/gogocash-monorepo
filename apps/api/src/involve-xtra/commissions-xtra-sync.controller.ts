import { Controller, Logger, Post, UseGuards } from '@nestjs/common';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { Roles } from '../admin/roles.decorator';
import { RateLimit } from '../auth/rate-limit.decorator';
import { RateLimitGuard } from '../auth/rate-limit.guard';
import {
  CommissionsXtraSyncService,
  type XtraSyncSummary,
} from './commissions-xtra-sync.service';

// #586 REQ-SYNC-7 — admin break-glass manual trigger for QA (mirrors the
// TasksController pattern: real admin JWT + rate limit, never a public key).
//
// "Break-glass" is a superadmin capability: these rewrite the shop and campaign
// records that commission attribution is computed from. An admin JWT alone left
// them open to every tier, because RolesGuard fails open without @Roles.
@UseGuards(AuthAdminGuard, RolesGuard, RateLimitGuard)
@Roles('superadmin')
@RateLimit({ windowMs: 60_000, max: 10 })
@Controller('admin/involve-xtra')
export class CommissionsXtraSyncController {
  private readonly logger = new Logger(CommissionsXtraSyncController.name);

  constructor(private readonly sync: CommissionsXtraSyncService) {}

  @Post('sync-shops')
  async syncShops(): Promise<XtraSyncSummary> {
    this.logger.log('manual trigger: syncShopeeXtra');
    return this.sync.syncShopeeXtra();
  }

  @Post('sync-campaigns')
  async syncCampaigns(): Promise<XtraSyncSummary> {
    this.logger.log('manual trigger: syncCampaigns');
    return this.sync.syncCampaigns();
  }
}
