import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminActivityModule } from '../admin/activity/admin-activity.module';
import { CountriesModule } from '../countries/countries.module';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { AdminScopeModule } from '../admin/scope/admin-scope.module';
import { AdminHomeLayoutController } from './admin-home-layout.controller';
import { HomeLayoutController } from './home-layout.controller';
import { HOME_LAYOUT_PORT_PROVIDER } from './home-layout.mongo.adapter';
import { HomeLayoutService } from './home-layout.service';
import {
  HomeLayoutEntry,
  HomeLayoutEntrySchema,
} from './schemas/home-layout.schema';

/**
 * Two controllers, one service: the admin surface that writes the overlay
 * and the unauthenticated surface every client reads with the homepage.
 * They are separate controllers because their authorization differs
 * absolutely — one is behind superadmin, the other must be reachable
 * before anyone can sign in.
 */
@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_ADMIN_SECRET }),
    MongooseModule.forFeature([
      { name: HomeLayoutEntry.name, schema: HomeLayoutEntrySchema },
    ]),
    AdminActivityModule,
    // #5650: the admin controller reads each admin's countries from it.
    AdminScopeModule,
    CountriesModule,
  ],
  controllers: [AdminHomeLayoutController, HomeLayoutController],
  providers: [
    HomeLayoutService,
    HOME_LAYOUT_PORT_PROVIDER,
    AuthAdminGuard,
    RolesGuard,
  ],
  exports: [HomeLayoutService],
})
export class HomeLayoutModule {}
