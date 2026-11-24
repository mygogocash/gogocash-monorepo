import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Types } from 'mongoose';

import { GoGoPassBillingEvent } from 'src/customer-billing/schemas/gogopass-billing-ledger.schema';
import { UserReadPort } from 'src/user/user-read.port';

import { AdminModule } from '../admin.module';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import {
  MEMBERSHIP_SUMMARY_PORT_PROVIDER,
  MongoMembershipSummaryAdapter,
} from './membership-summary.mongo.adapter';
import { MembershipSummaryPort } from './membership-summary.port';
import { MembershipSummaryService } from './membership-summary.service';
import { Membership } from './schemas/membership.schema';
import { fakeMembershipSummaryStores } from './testing/fake-membership-summary-store';

/**
 * #6402 Part 21b: the membership summary port is wired as production wires
 * it. `AdminModule` lists the provider beside the service, the service takes
 * the summary port and the user port and injects no model, and the adapter
 * gets the model of each of its own tokens: each model token has its own
 * stand-in, so a crossed `@InjectModel` sends a call to the wrong stand-in
 * and fails here. The folder is on the data-access layer's lint list.
 */

async function wired() {
  const stores = fakeMembershipSummaryStores();
  const listMemberIdsBySearchAndMarket = jest.fn().mockResolvedValue([]);
  const moduleRef = await Test.createTestingModule({
    providers: [
      MembershipSummaryService,
      MEMBERSHIP_SUMMARY_PORT_PROVIDER,
      {
        provide: getModelToken(Membership.name),
        useValue: stores.membershipModel,
      },
      {
        provide: getModelToken(GoGoPassBillingEvent.name),
        useValue: stores.ledgerModel,
      },
      { provide: UserReadPort, useValue: { listMemberIdsBySearchAndMarket } },
    ],
  }).compile();
  return {
    moduleRef,
    stores,
    service: moduleRef.get(MembershipSummaryService),
  };
}

/** The models the calls reached, in order. */
const modelsOf = (stores: ReturnType<typeof fakeMembershipSummaryStores>) =>
  stores.calls.map((call) => `${call.model}.${call.method}`);

describe("the membership summary port's wiring (#6402 Part 21b)", () => {
  it('lists the summary service and its port in AdminModule', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(MembershipSummaryService);
    expect(providers).toContain(MEMBERSHIP_SUMMARY_PORT_PROVIDER);
  });

  it('gives the service the summary port and the user port, and no model', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      MembershipSummaryService,
    ) as unknown[];
    expect(params).toEqual([MembershipSummaryPort, UserReadPort]);
    const declared = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MembershipSummaryService,
      ) ?? []) as Array<{ index: number; param: unknown }>
    ).map((entry) => entry.param);
    expect(declared).toEqual([]);
  });

  it('provides the summary port by its MongoDB adapter', async () => {
    const { moduleRef } = await wired();
    expect(moduleRef.get(MembershipSummaryPort)).toBeInstanceOf(
      MongoMembershipSummaryAdapter,
    );
  });

  it('counts on the Membership model and reads the billing ledger on the GoGoPassBillingEvent model, of their own tokens', async () => {
    const { service, stores } = await wired();
    const member = new Types.ObjectId();
    stores.insert({
      memberships: [
        {
          _id: new Types.ObjectId(),
          user_id: member,
          status: 'expired',
          end_date: new Date('2026-11-10T05:00:00.000Z'),
        },
      ],
      ledger: [
        {
          _id: new Types.ObjectId(),
          user_id: member,
          event_type: 'renewal',
          price_minor: 4900,
          environment: 'production',
          purchased_at: new Date('2026-11-10T05:00:00.000Z'),
        },
      ],
    });

    const answered = await service.summary(
      {},
      HQ_ACCESS,
      new Date('2026-11-21T05:00:00.000Z'),
      { GOGOPASS_BILLING_LEDGER_ENABLED: '1' } as NodeJS.ProcessEnv,
    );

    expect(answered.summary.counts).toEqual({
      left_this_month: 1,
      paid_this_month: 1,
    });
    expect(modelsOf(stores)).toEqual([
      'GoGoPassBillingEvent.collection.indexes',
      'Membership.countDocuments',
      'GoGoPassBillingEvent.aggregate',
      'Membership.countDocuments',
    ]);
  });

  /**
   * The folder is on the data-access layer's lint list, so a model injected
   * into either service again fails `lint:ci`, and its one named exception is
   * the tier writes' activity event (`appendTierActivity`). Read as the
   * stage-1 audit reads the list (`audit/stage-1-modules.ts`).
   */
  it("lists admin/membership on the data-access layer's lint list, with one named exception", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('admin/membership');
    const exceptions = [
      ...lint.matchAll(
        /file:\s*'(admin\/membership\/[^']+)',\s*call:\s*'([^']+)'/g,
      ),
    ].map((match) => `${match[1]} ${match[2]}`);
    expect(exceptions).toEqual([
      'admin/membership/membership.service.ts mongoSessionOf(tx)',
    ]);
  });
});
