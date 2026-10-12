import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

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
  providers: [SavedItemsMemberDataService],
  exports: [SavedItemsMemberDataService],
})
export class SavedItemsDataModule {}
