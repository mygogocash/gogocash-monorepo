import { Types } from 'mongoose';

import { MongoAdminLookupAdapter } from 'src/admin/lookup/admin-lookup.mongo.adapter';
import { AdminLookupService } from 'src/admin/lookup/admin-lookup.service';
import { MemberLookupService } from 'src/admin/member-lookup/member-lookup.service';
import { MembershipSummaryService } from 'src/admin/membership/membership-summary.service';
import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { SubscriptionsService } from 'src/admin/subscriptions/subscriptions.service';
import { MongoTrackingLinksAdapter } from 'src/admin/tracking-links/tracking-links.mongo.adapter';
import { TrackingLinksService } from 'src/admin/tracking-links/tracking-links.service';
import { MongoTransactionsAdapter } from 'src/admin/transactions/transactions.mongo.adapter';
import { TransactionsService } from 'src/admin/transactions/transactions.service';
import {
  classifyUniversalQuery,
  UniversalSearchService,
} from 'src/admin/universal-search/universal-search.service';

/**
 * A service that reads `users` itself still satisfies the recordings.
 * These tests fail unless the nine list reads call UserReadPort.
 */
const TH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

function called(name: string) {
  const fn = jest.fn(async () => []);
  return { name, fn };
}

function emptyFind() {
  const query: Record<string, unknown> = {};
  const chain = () => query;
  query.populate = chain;
  query.select = chain;
  query.sort = chain;
  query.skip = chain;
  query.limit = chain;
  query.lean = chain;
  query.maxTimeMS = chain;
  query.exec = async () => [];
  return {
    find: () => query,
    countDocuments: () => ({ exec: async () => 0 }),
  };
}

describe('admin member searches call the User port', () => {
  it('admin lookup findMembers calls the User port', async () => {
    const read = called('findAdminLookupMembers');
    const service = new AdminLookupService(
      { [read.name]: read.fn } as never,
      // #6402 Part 6: the record models sit behind the lookup's port adapter.
      new MongoAdminLookupAdapter({} as never, {} as never, {} as never),
    ) as unknown as {
      findMembers(q: string, access: AdminGeoAccess): Promise<unknown>;
    };
    await service.findMembers('Ada.Prefix@', HQ_ACCESS);
    expect(read.fn).toHaveBeenCalledTimes(1);
  });

  it('member lookup calls the User port', async () => {
    const read = called('findMembersForExactLookup');
    const service = new MemberLookupService({
      [read.name]: read.fn,
    } as never);
    await service.lookup('exact.mail@example.com', TH);
    expect(read.fn).toHaveBeenCalledTimes(1);
  });

  it('universal search calls the User port for the text and the ids', async () => {
    const listed = called('listMembersForUniversalSearch');
    const byIds = called('findUniversalSearchMembersByIds');
    const service = new UniversalSearchService(
      { [listed.name]: listed.fn, [byIds.name]: byIds.fn } as never,
      {} as never,
    ) as unknown as {
      findMembers(
        query: string,
        kinds: ReadonlySet<string>,
        limit: number,
        access: AdminGeoAccess,
      ): Promise<unknown>;
      membersByIds(ids: string[], access: AdminGeoAccess): Promise<unknown>;
    };
    const query = 'Ada.Prefix@Example.com';
    await service.findMembers(query, classifyUniversalQuery(query), 5, TH);
    await service.membersByIds(['639900000000000000000001'], TH);
    expect(listed.fn).toHaveBeenCalledTimes(1);
    expect(byIds.fn).toHaveBeenCalledTimes(1);
  });

  it('membership search calls the User port', async () => {
    const read = called('listMemberIdsBySearchAndMarket');
    const service = new MembershipSummaryService(
      {} as never,
      { [read.name]: read.fn } as never,
    ) as unknown as {
      scopedMemberIds(
        search: string | undefined,
        access: AdminGeoAccess,
      ): Promise<unknown>;
    };
    await service.scopedMemberIds('a.b', TH);
    expect(read.fn).toHaveBeenCalledTimes(1);
  });

  it('subscription holder filter calls the User port', async () => {
    const read = called('filterMemberIdsInScope');
    const service = new SubscriptionsService(
      { [read.name]: read.fn } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    ) as unknown as {
      membersIn(
        holderIds: Types.ObjectId[],
        search: { kind: 'none' },
        access: AdminGeoAccess,
      ): Promise<unknown>;
    };
    await service.membersIn(
      [new Types.ObjectId('639900000000000000000001')],
      { kind: 'none' },
      TH,
    );
    expect(read.fn).toHaveBeenCalledTimes(1);
  });

  it('tracking email search and market scope call the User port', async () => {
    const email = called('listMemberIdsByEmailSearch');
    const market = called('listMemberIdsInMarketScope');
    const links = emptyFind();
    // #6402 Part 31: the links and offer names sit behind the port's adapter.
    const service = new TrackingLinksService(
      new MongoTrackingLinksAdapter(links as never, emptyFind() as never),
      { [email.name]: email.fn, [market.name]: market.fn } as never,
    );
    await service.list({ search: 'a.b' }, HQ_ACCESS);
    await service.list({}, TH);
    expect(email.fn).toHaveBeenCalledTimes(1);
    expect(market.fn).toHaveBeenCalledTimes(1);
  });

  it('linked MyCashback owners call the User port', async () => {
    const read = called('findMembersByLinkedMyCashbackIds');
    const accountId = new Types.ObjectId('6399000000000000000000a2');
    const accounts = {
      find: () => ({
        lean: () => ({
          exec: async () => [{ _id: accountId, buyerId: 'tmn.0812345678' }],
        }),
      }),
    };
    const service = new TransactionsService(
      new MongoTransactionsAdapter(
        {} as never,
        {} as never,
        accounts as never,
        {} as never,
      ),
      {} as never,
      { [read.name]: read.fn } as never,
    ) as unknown as {
      myCashbackPeopleOf(subs: readonly unknown[]): Promise<unknown>;
    };
    await service.myCashbackPeopleOf(['tmn.0812345678']);
    expect(read.fn).toHaveBeenCalledWith([accountId.toHexString()]);
  });
});
