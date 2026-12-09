import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';
import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { RateLimitGuard } from '../auth/rate-limit.guard';
import { EmailModule } from '../email/email.module';

import { AdminProblemReportsController } from './admin-problem-reports.controller';
import { PROBLEM_REPORT_PORT_PROVIDER } from './problem-report.mongo.adapter';
import { ProblemReportService } from './problem-report.service';
import {
  ProblemReportRecord,
  ProblemReportRecordSchema,
} from './schemas/problem-report-record.schema';
import {
  ProblemReportSettings,
  ProblemReportSettingsSchema,
} from './schemas/problem-report-settings.schema';

/**
 * #5710 E7: Send to Super Admin. The address setting, the availability read
 * and the send, on the API's existing email service (Resend): no new provider
 * and no new secret.
 */
@Module({
  imports: [
    DataAccessModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    MongooseModule.forFeature([
      { name: ProblemReportSettings.name, schema: ProblemReportSettingsSchema },
      { name: ProblemReportRecord.name, schema: ProblemReportRecordSchema },
    ]),
    EmailModule,
    AdminScopeModule,
    AdminActivityModule,
  ],
  controllers: [AdminProblemReportsController],
  providers: [
    ProblemReportService,
    PROBLEM_REPORT_PORT_PROVIDER,
    AuthAdminGuard,
    RolesGuard,
    RateLimitGuard,
  ],
})
export class ProblemReportModule {}
