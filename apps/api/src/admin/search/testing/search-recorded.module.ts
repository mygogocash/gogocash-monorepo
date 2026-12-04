import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';

import { SearchController } from '../search.controller';
import { SEARCH_RULES_PORT_PROVIDER } from '../search-rules.mongo.adapter';
import { SEARCH_TERMS_PORT_PROVIDER } from '../search-terms.mongo.adapter';
import { SearchService } from '../search.service';
import {
  SearchBlacklist,
  SearchBlacklistSchema,
} from '../schemas/blacklist.schema';
import {
  SearchBoostRule,
  SearchBoostRuleSchema,
} from '../schemas/boost-rule.schema';
import {
  FeaturedSearchTerm,
  FeaturedSearchTermSchema,
} from '../schemas/featured-term.schema';

/**
 * #6402 Part 24: the controller and the service of `admin/search` are listed
 * in `AdminModule` and have no module of their own, so this small module wires
 * exactly them, the real `AdminScopeModule` (the controller requires its
 * `AdminScopeService`), the audit service and the five models the service's
 * terms adapter (#6402 Part 25a), its rules adapter (#6402 Part 25b) and the
 * audit service inject. Test-only: no production file imports it.
 */
@Module({
  imports: [
    AdminScopeModule,
    MongooseModule.forFeature([
      { name: FeaturedSearchTerm.name, schema: FeaturedSearchTermSchema },
      { name: SearchBoostRule.name, schema: SearchBoostRuleSchema },
      { name: SearchBlacklist.name, schema: SearchBlacklistSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  controllers: [SearchController],
  providers: [
    SearchService,
    // #6402 Part 25a: the featured terms and the blacklist, behind their port.
    SEARCH_TERMS_PORT_PROVIDER,
    // #6402 Part 25b: the search rules, the boost rules and their shops.
    SEARCH_RULES_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
  ],
})
export class SearchRecordedModule {}
