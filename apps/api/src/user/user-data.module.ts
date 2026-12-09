import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';

import { User, UserSchema } from './schemas/user.schema';
import { MongoUserReadAdapter } from './user-read.mongo.adapter';
import { UserReadPort } from './user-read.port';
import { PostgresUserReadAdapter } from './user-read.postgres.adapter';

/**
 * User reads for callers that must not import UserModule. It registers
 * only the User model and exports the read port (#6399 Part 0). Same
 * shape as DailyCheckinDataModule. It has no write and no session.
 */
@Module({
  imports: [
    DataAccessModule,
    MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
  ],
  providers: [
    ...createStorePortProvider(
      UserReadPort,
      MongoUserReadAdapter,
      (pool) => new PostgresUserReadAdapter(pool),
    ),
  ],
  exports: [UserReadPort],
})
export class UserDataModule {}
