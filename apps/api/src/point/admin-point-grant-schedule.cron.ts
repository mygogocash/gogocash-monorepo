import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';

import { isAdminPointGrantScheduleEnabled } from './admin-point-grant-schedule-switch';

/**
 * #4970 S2 (BE-13): every minute, at second 45, the job that gives scheduled
 * and approved point grants when they are due. Registered now so every lane
 * and the scheduled-job inventory know it; it writes nothing yet. Gates, in
 * order: `CRON_ENABLED` makes the worker the only stack that runs it, then
 * `ADMIN_POINT_GRANT_SCHEDULE_ENABLED`. It has no dependencies, so it has no
 * model or service to write through; the sweep arrives in a later slice and
 * keeps both gates. Never throws.
 */
@Injectable()
export class AdminPointGrantScheduleCron {
  @Cron('45 * * * * *')
  async run(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    if (!isAdminPointGrantScheduleEnabled()) return;
  }
}
