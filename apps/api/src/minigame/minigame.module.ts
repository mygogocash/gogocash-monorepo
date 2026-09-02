import { Module } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { MinigameController } from './minigame.controller';
import { MinigameService } from './minigame.service';
import {
  MinigameAttempt,
  MinigameAttemptSchema,
} from './schemas/minigame-attempt.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: MinigameAttempt.name, schema: MinigameAttemptSchema },
      // FirebaseAuthGuard reads session_version off the account, so the User
      // model has to be registered here for the guard to be constructible.
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [MinigameController],
  // TermsAcceptanceGuard comes from the @Global() LegalDocumentModule.
  // FirebaseAuthGuard and RateLimitGuard are declared on the controller, so
  // this module must be able to construct them and their dependencies.
  providers: [MinigameService, FirebaseAuthGuard, RateLimitGuard, JwtService],
  exports: [MinigameService],
})
export class MinigameModule {}
