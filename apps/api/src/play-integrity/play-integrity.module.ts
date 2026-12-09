import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { PLAY_INTEGRITY_PORT_PROVIDER } from './play-integrity.mongo.adapter';
import { PlayIntegrityChallengeService } from './play-integrity-challenge.service';
import { PlayIntegrityController } from './play-integrity.controller';
import { PlayIntegrityDecoder } from './play-integrity-decoder';
import { PlayIntegrityGuard } from './play-integrity.guard';
import { PlayIntegrityMemberDataService } from './play-integrity-member-data.service';
import { PlayIntegrityVerdictRecorder } from './play-integrity-verdict-recorder';
import {
  PlayIntegrityChallenge,
  PlayIntegrityChallengeSchema,
} from './schemas/play-integrity-challenge.schema';
import {
  PlayIntegrityVerdict,
  PlayIntegrityVerdictSchema,
} from './schemas/play-integrity-verdict.schema';

/**
 * Play Integrity v1 (default OFF — see play-integrity-mode.ts).
 *
 * Exports what PlayIntegrityGuard injects, so any module whose controller
 * attaches the guard (WithdrawModule today) can resolve it by importing this
 * module; and the member-data service that account erasure (UserModule) and
 * the PDPA export (PdpaModule) call. This module imports none of those, so
 * there is no cycle.
 *
 * Nothing is built at boot that can fail: the Google client is created on the
 * first decode, and a missing key only ever turns into an `outage` verdict.
 */
@Module({
  imports: [
    DataAccessModule,
    JwtModule.register({ secret: process.env.JWT_SECRET }),
    MongooseModule.forFeature([
      {
        name: PlayIntegrityChallenge.name,
        schema: PlayIntegrityChallengeSchema,
      },
      { name: PlayIntegrityVerdict.name, schema: PlayIntegrityVerdictSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [PlayIntegrityController],
  providers: [
    PLAY_INTEGRITY_PORT_PROVIDER,
    PlayIntegrityChallengeService,
    PlayIntegrityDecoder,
    PlayIntegrityVerdictRecorder,
    PlayIntegrityGuard,
    PlayIntegrityMemberDataService,
    FirebaseAuthGuard,
    RateLimitGuard,
  ],
  exports: [
    PlayIntegrityChallengeService,
    PlayIntegrityDecoder,
    PlayIntegrityVerdictRecorder,
    PlayIntegrityGuard,
    PlayIntegrityMemberDataService,
  ],
})
export class PlayIntegrityModule {}
