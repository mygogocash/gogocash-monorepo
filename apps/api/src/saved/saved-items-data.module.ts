import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { SAVED_ITEMS_MEMBER_DATA_PORT_PROVIDER } from './saved-items-member-data.mongo.adapter';
import { SavedItemsMemberDataService } from './saved-items-member-data.service';
import { SavedItem, SavedItemSchema } from './schemas/saved-item.schema';

/**
 * PDPA access to the member's saved shops and products (export + erasure),
 * without the saved routes and their Explore read. UserModule and PdpaModule
 * import it; it imports nothing but its own schema, so it adds no cycle.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SavedItem.name, schema: SavedItemSchema },
    ]),
  ],
  providers: [
    SAVED_ITEMS_MEMBER_DATA_PORT_PROVIDER,
    SavedItemsMemberDataService,
  ],
  exports: [SavedItemsMemberDataService],
})
export class SavedItemsDataModule {}
