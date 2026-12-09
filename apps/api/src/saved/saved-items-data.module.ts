import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { DataAccessModule } from '../data-access/data-access.module';
import { createStorePortProvider } from '../data-access/postgres/store-provider';
import { MongoSavedItemsMemberDataAdapter } from './saved-items-member-data.mongo.adapter';
import { SavedItemsMemberDataPort } from './saved-items-member-data.port';
import { PostgresSavedItemsMemberDataAdapter } from './saved-items-member-data.postgres.adapter';
import { SavedItemsMemberDataService } from './saved-items-member-data.service';
import { SavedItem, SavedItemSchema } from './schemas/saved-item.schema';

/**
 * PDPA access to the member's saved shops and products (export + erasure),
 * without the saved routes and their Explore read. UserModule and PdpaModule
 * import it; it imports nothing but its own schema, so it adds no cycle.
 */
@Module({
  imports: [
    DataAccessModule,
    MongooseModule.forFeature([
      { name: SavedItem.name, schema: SavedItemSchema },
    ]),
  ],
  providers: [
    ...createStorePortProvider(
      SavedItemsMemberDataPort,
      MongoSavedItemsMemberDataAdapter,
      (pool) => new PostgresSavedItemsMemberDataAdapter(pool),
    ),
    SavedItemsMemberDataService,
  ],
  exports: [SavedItemsMemberDataService],
})
export class SavedItemsDataModule {}
