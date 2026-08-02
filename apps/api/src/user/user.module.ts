import { Module } from '@nestjs/common';
import { UserService } from './user.service';
import { UserController } from './user.controller';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from './schemas/user.schema';
import { JwtService } from '@nestjs/jwt';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from './schemas/user-my-cashback.schema';
import { MediaModule } from 'src/media/media.module';
import { EmailModule } from 'src/email/email.module';
import { MyCashbackClaimService } from './mycashback-claim.service';
import {
  MyCashbackClaimOtp,
  MyCashbackClaimOtpSchema,
} from './schemas/mycashback-claim-otp.schema';
import {
  QuestTaskActivity,
  QuestTaskActivitySchema,
} from 'src/point/schemas/quest-task-activity.schema';
import {
  UserIdentity,
  UserIdentitySchema,
} from './schemas/user-identity.schema';
import { UserIdentityService } from './user-identity.service';
import { MyCashbackLinkingClosedGuard } from './mycashback-linking-closed.guard';
import { LegalDocumentModule } from 'src/legal-documents/legal-document.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
      { name: MyCashbackClaimOtp.name, schema: MyCashbackClaimOtpSchema },
      { name: QuestTaskActivity.name, schema: QuestTaskActivitySchema },
      { name: UserIdentity.name, schema: UserIdentitySchema },
    ]),
    MediaModule,
    EmailModule,
    LegalDocumentModule,
  ],
  controllers: [UserController],
  providers: [
    UserService,
    JwtService,
    MyCashbackClaimService,
    MyCashbackLinkingClosedGuard,
    UserIdentityService,
  ],
  exports: [UserService, UserIdentityService],
})
export class UserModule {}
