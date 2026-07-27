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

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: UserMyCashback.name, schema: UserMyCashbackSchema },
      { name: MyCashbackClaimOtp.name, schema: MyCashbackClaimOtpSchema },
      { name: QuestTaskActivity.name, schema: QuestTaskActivitySchema },
    ]),
    MediaModule,
    EmailModule,
  ],
  controllers: [UserController],
  providers: [UserService, JwtService, MyCashbackClaimService],
  exports: [UserService],
})
export class UserModule {}
