import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoAdminMoneyOperationsAdapter } from 'src/admin/money-operations/admin-money-operations.mongo.adapter';
import { MongoAdminReferralsAdapter } from 'src/admin/referrals/admin-referrals.mongo.adapter';
import { MongoRewardKeyReleaseAdapter } from 'src/admin/rewards/reward-key-release.mongo.adapter';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { MongoSiweNonceAdapter } from 'src/auth/siwe-nonce.mongo.adapter';
import { MongoBrandOpsAdapter } from 'src/brand/brand-ops.mongo.adapter';
import { MongoBrandRoutesAdapter } from 'src/brand/brand-routes.mongo.adapter';
import { MongoCustomerEntitlementAdapter } from 'src/customer-billing/customer-entitlement.mongo.adapter';
import { MongoInvolveCatalogueSyncAdapter } from 'src/involve/involve-catalogue-sync.mongo.adapter';
import { MongoShopOrdersWatchRunsAdapter } from 'src/ops-alert/shop-orders-watch-runs.mongo.adapter';
import { MongoSavedItemsAdapter } from 'src/saved/saved-items.mongo.adapter';

const OID = '6425f6000000000000000001';

function makeSpyModel() {
  return {
    find: jest.fn(),
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
    findOneAndDelete: jest.fn(),
    updateOne: jest.fn(),
    updateMany: jest.fn(),
    replaceOne: jest.fn(),
    deleteMany: jest.fn(),
    countDocuments: jest.fn(),
    exists: jest.fn(),
    create: jest.fn(),
  };
}

function assertUntouched(spy: ReturnType<typeof makeSpyModel>) {
  for (const fn of Object.values(spy)) {
    expect(fn).not.toHaveBeenCalled();
  }
}

describe('Mongo adapter NoSQL injection guards', () => {
  it('MongoCustomerEntitlementAdapter > rejects injection objects before querying permit model', async () => {
    const spy = makeSpyModel();
    const adapter = new MongoCustomerEntitlementAdapter(
      spy as never,
      spy as never,
      spy as never,
      spy as never,
      spy as never,
    );
    await expect(
      adapter.releaseReservation(OID, { $ne: null } as never),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.startPurchase({
        userId: OID,
        appUserId: { $ne: null } as never,
        attemptId: 'att-1',
        now: new Date(),
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.startPurchase({
        userId: OID,
        appUserId: 'rc_1',
        attemptId: 'att-1',
        now: { $gt: 0 } as never,
      }),
    ).rejects.toThrow(BadRequestException);
    assertUntouched(spy);
  });

  it('MongoSiweNonceAdapter > rejects injection objects before findOneAndDelete', async () => {
    const spy = makeSpyModel();
    const adapter = new MongoSiweNonceAdapter(spy as never);
    await expect(
      adapter.spendProof({
        nonce: { $ne: null } as never,
        address: '0xabc',
        userId: OID,
        purpose: 'reauth' as never,
        notBefore: new Date(),
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.spendSignIn({
        nonce: 'nonce-1',
        address: '0xabc',
        notBefore: { $gt: 0 } as never,
      }),
    ).rejects.toThrow(BadRequestException);
    assertUntouched(spy);
  });

  it('MongoAffiliateCatalogueAdapter > rejects injection objects in findBackupPrimary & anyRowRefusesCashback', async () => {
    const spy = makeSpyModel();
    const adapter = new MongoAffiliateCatalogueAdapter(
      spy as never,
      spy as never,
    );
    await expect(
      adapter.findBackupPrimary({
        source: { $ne: null } as never,
        offerId: 1001,
        merchantId: 2001,
        maxTimeMs: 1000,
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.findBackupPrimary({
        source: 'involve',
        offerId: { $gt: 0 } as never,
        merchantId: 2001,
        maxTimeMs: 1000,
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.anyRowRefusesCashback({
        source: 'involve',
        programmeIds: [{ $gt: 0 } as never],
        maxTimeMs: 1000,
      }),
    ).rejects.toThrow(BadRequestException);
    assertUntouched(spy);
  });

  it('MongoRewardKeyReleaseAdapter > rejects non-string keys before querying', async () => {
    const spy = makeSpyModel();
    const adapter = new MongoRewardKeyReleaseAdapter(
      spy as never,
      spy as never,
    );
    await expect(
      adapter.isReleased({ $ne: null } as never, {} as never),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.findRefusalHolder({ $ne: null } as never, {} as never),
    ).rejects.toThrow(BadRequestException);
    assertUntouched(spy);
  });

  it('MongoAdminReferralsAdapter > rejects unlisted keys or operators in findReferralClaimsPage', async () => {
    const spy = makeSpyModel();
    const adapter = new MongoAdminReferralsAdapter(
      spy as never,
      spy as never,
      spy as never,
      spy as never,
      spy as never,
      spy as never,
    );
    await expect(
      adapter.findReferralClaimsPage({
        filter: { $where: '1==1' },
        skip: 0,
        limit: 10,
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.findReferralClaimsPage({
        filter: { status: { $ne: null } },
        skip: 0,
        limit: 10,
      }),
    ).rejects.toThrow(BadRequestException);
    assertUntouched(spy);
  });

  it('MongoAdminMoneyOperationsAdapter > rejects operator/prototype injection before querying', async () => {
    const spy = makeSpyModel();
    const adapter = new MongoAdminMoneyOperationsAdapter(
      spy as never,
      spy as never,
      spy as never,
      spy as never,
    );
    await expect(adapter.findPreview({ $ne: null } as never)).rejects.toThrow(
      BadRequestException,
    );
    await expect(adapter.findRun({ $ne: null } as never)).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      adapter.finishRun('k1', { $set: { hacked: true } } as never),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.countConversionsMadeBetween({
        source: 'involve',
        from: new Date(),
        to: new Date(),
        offerId: { $gt: 0 } as never,
      }),
    ).rejects.toThrow(BadRequestException);
    assertUntouched(spy);
  });

  it('MongoSavedItemsAdapter & MongoShopOrdersWatchRunsAdapter > reject injection objects', async () => {
    const spy = makeSpyModel();
    const saved = new MongoSavedItemsAdapter(spy as never, spy as never);
    const watch = new MongoShopOrdersWatchRunsAdapter(spy as never);

    await expect(saved.shopExists({ $gt: 0 } as never)).rejects.toThrow(
      BadRequestException,
    );
    await expect(watch.findDay({ $ne: null } as never)).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      watch.replaceDay({ _id: '2026-12-07', $where: '1==1' } as never),
    ).rejects.toThrow(BadRequestException);
    assertUntouched(spy);
  });

  it('MongoBrandRoutesAdapter & MongoBrandOpsAdapter > reject operator/$set injection', async () => {
    const spy = makeSpyModel();
    const routes = new MongoBrandRoutesAdapter(
      spy as never,
      spy as never,
      spy as never,
    );
    const ops = new MongoBrandOpsAdapter(
      spy as never,
      spy as never,
      spy as never,
      spy as never,
      spy as never,
      spy as never,
    );
    const oid = new Types.ObjectId(OID);

    await expect(
      routes.findProgramOfSource(oid, { $ne: null } as never, null),
    ).rejects.toThrow(BadRequestException);
    await expect(
      routes.claimProgram(
        {
          programId: oid,
          brandId: oid,
          source: 'involve',
          onlyWithoutCashbackAnswer: false,
        },
        { $unset: { brand_id: 1 } },
        null,
      ),
    ).rejects.toThrow(BadRequestException);
    await expect(
      ops.findUnlinkedIntegrationCandidates({ source: { $ne: null } as never }),
    ).rejects.toThrow(BadRequestException);
    assertUntouched(spy);
  });

  it('MongoInvolveCatalogueSyncAdapter > rejects $setOnInsert/$set injection and non-numeric offerId', async () => {
    const spy = makeSpyModel();
    const adapter = new MongoInvolveCatalogueSyncAdapter(
      spy as never,
      spy as never,
    );
    await expect(
      adapter.insertImportedOffer({ $gt: 0 } as never, {}, null),
    ).rejects.toThrow(BadRequestException);
    const protoPayload = JSON.parse('{"__proto__":{"x":1}}') as Record<
      string,
      unknown
    >;
    await expect(
      adapter.insertImportedOffer(1001, protoPayload, null),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.writeClaimedProgramme(1001, OID, { $where: '1' }, null),
    ).rejects.toThrow(BadRequestException);
    assertUntouched(spy);
  });
});
