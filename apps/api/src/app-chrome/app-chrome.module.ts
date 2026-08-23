import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminAppChromeController } from './admin-app-chrome.controller';
import { AppChromeController } from './app-chrome.controller';
import { AppChromeService } from './app-chrome.service';
import {
  AppChromeEntry,
  AppChromeEntrySchema,
} from './schemas/app-chrome.schema';

/**
 * Two controllers, one service: the admin surface that writes the overlay
 * and the unauthenticated surface every client reads at startup. They are
 * separate controllers because their authorization differs absolutely —
 * one is behind superadmin, the other must be reachable before anyone can
 * sign in.
 */
@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    MongooseModule.forFeature([
      { name: AppChromeEntry.name, schema: AppChromeEntrySchema },
    ]),
    AdminActivityModule,
  ],
  controllers: [AdminAppChromeController, AppChromeController],
  providers: [AppChromeService, AuthAdminGuard, RolesGuard],
  exports: [AppChromeService],
})
export class AppChromeModule {}
