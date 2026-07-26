import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import {
  MembershipTier,
  MembershipTierSchema,
} from 'src/admin/membership/schemas/membership-tier.schema';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import { WithdrawModule } from 'src/withdraw/withdraw.module';

import { LearnSessionGuard } from './learn-session.guard';
import { LearnServerGuard } from './learn-server.guard';
import { LearnSsoController } from './learn-sso.controller';
import { LearnSsoService } from './learn-sso.service';
import {
  LearnLogoutGrant,
  LearnLogoutGrantSchema,
} from './schemas/learn-logout-grant.schema';
import {
  LearnSession,
  LearnSessionSchema,
} from './schemas/learn-session.schema';
import {
  LearnSsoCode,
  LearnSsoCodeSchema,
} from './schemas/learn-sso-code.schema';

@Module({
  imports: [
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    WithdrawModule,
    MongooseModule.forFeature([
      { name: LearnSsoCode.name, schema: LearnSsoCodeSchema },
      { name: LearnSession.name, schema: LearnSessionSchema },
      { name: LearnLogoutGrant.name, schema: LearnLogoutGrantSchema },
      { name: User.name, schema: UserSchema },
      { name: Membership.name, schema: MembershipSchema },
      { name: MembershipTier.name, schema: MembershipTierSchema },
    ]),
  ],
  controllers: [LearnSsoController],
  providers: [
    LearnSsoService,
    LearnSessionGuard,
    LearnServerGuard,
    FirebaseAuthGuard,
    RateLimitGuard,
  ],
})
export class LearnSsoModule {}
