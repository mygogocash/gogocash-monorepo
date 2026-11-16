import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { User, UserSchema } from './schemas/user.schema';
import { USER_READ_PORT_PROVIDER } from './user-read.mongo.adapter';
import { UserReadPort } from './user-read.port';

/**
 * User reads for callers that must not import UserModule. It registers
 * only the User model and exports the read port (#6399 Part 0). Same
 * shape as DailyCheckinDataModule. It has no write and no session.
 */
@Module({
  imports: [
    MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
  ],
  providers: [USER_READ_PORT_PROVIDER],
  exports: [UserReadPort],
})
export class UserDataModule {}
