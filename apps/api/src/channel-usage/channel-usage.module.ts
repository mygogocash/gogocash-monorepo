import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminRoleModule } from '../admin/roles/admin-role.module';
import { AdminChannelUsageController } from './admin-channel-usage.controller';
import { ChannelUsageSnapshotCron } from './channel-usage-snapshot.cron';
import { ChannelUsageSnapshotService } from './channel-usage-snapshot.service';
import { ChannelUsageService } from './channel-usage.service';
import {
  ChannelUsageSnapshot,
  ChannelUsageSnapshotSchema,
} from './schemas/channel-usage-snapshot.schema';

/**
 * Channel usage ledger (plan S3): a daily LINE quota snapshot (off unless
 * `CHANNEL_USAGE_SNAPSHOT_ENABLED=1` on the `CRON_ENABLED` owner) and the
 * read-only `GET /admin/channel-usage` report. Other collections are read by
 * raw name, so this module imports no other feature module.
 */
@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    // Lets RolesGuard resolve a custom role's catalog permissions
    // (`inbox:view`); without it every custom role is refused.
    AdminRoleModule,
    MongooseModule.forFeature([
      { name: ChannelUsageSnapshot.name, schema: ChannelUsageSnapshotSchema },
    ]),
  ],
  controllers: [AdminChannelUsageController],
  providers: [
    ChannelUsageService,
    ChannelUsageSnapshotService,
    ChannelUsageSnapshotCron,
    AuthAdminGuard,
    RolesGuard,
  ],
})
export class ChannelUsageModule {}
