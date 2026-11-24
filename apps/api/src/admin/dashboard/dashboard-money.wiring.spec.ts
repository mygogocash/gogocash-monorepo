import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { FeeRate } from 'src/withdraw/schemas/feeRate.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { AdminModule } from '../admin.module';
import { DashboardMembersPort } from './dashboard-members.port';
import {
  DASHBOARD_MONEY_PORT_PROVIDER,
  MongoDashboardMoneyAdapter,
} from './dashboard-money.mongo.adapter';
import { DashboardMoneyPort } from './dashboard-money.port';
import { dashboardRange } from './dashboard-range';
import { DashboardService } from './dashboard.service';
import {
  fakeDashboardMoneyStore,
  type FakeDashboardMoneyModel,
} from './testing/fake-dashboard-money-store';

/**
 * #6402 Part 11: the dashboard's money port is wired as production wires it.
 * `AdminModule` lists the provider, the service takes the port second, and
 * the adapter gets the model of its own token: every token has its own
 * stand-in holding its own rows, so a crossed `@InjectModel` sends a read to
 * the wrong stand-in and fails here.
 */
const NOW = new Date('2026-11-15T05:00:00.000Z');
const WINDOW = dashboardRange('30d', NOW);

async function wired() {
  const store = fakeDashboardMoneyStore();
  const standIns: Record<string, FakeDashboardMoneyModel> = {
    [Conversion.name]: store.conversions,
    [Withdraw.name]: store.withdraws,
    [FeeRate.name]: store.feeRates,
  };
  const moduleRef = await Test.createTestingModule({
    providers: [
      DASHBOARD_MONEY_PORT_PROVIDER,
      ...Object.entries(standIns).map(([name, standIn]) => ({
        provide: getModelToken(name),
        useValue: standIn,
      })),
    ],
  }).compile();
  return { port: moduleRef.get(DashboardMoneyPort), standIns, store };
}

/** Each stand-in's calls, by model, for the models a read touched. */
const touched = (standIns: Record<string, FakeDashboardMoneyModel>) =>
  Object.entries(standIns)
    .filter(([, standIn]) => standIn.calls.length > 0)
    .map(([name, standIn]) => [name, standIn.calls.map((call) => call.method)]);

/** One row each model can answer, in this window and in THB. */
function seed(store: ReturnType<typeof fakeDashboardMoneyStore>) {
  const row = (n: number, fields: Record<string, unknown>) => ({
    _id: new Types.ObjectId(`d11e${n.toString(16).padStart(20, '0')}`),
    ...fields,
  });
  store.conversions.docs.push(
    row(1, {
      datetime_conversion: NOW,
      conversion_status: 'approved',
      currency: 'THB',
      payout: 10,
      sale_amount: 100,
      user_id: new Types.ObjectId(),
    }),
  );
  store.withdraws.docs.push(
    row(2, {
      status: 'awaiting_payout_details',
      currency: 'THB',
      amount_total: 7,
      amount_net: 7,
      createdAt: NOW,
    }),
  );
  store.feeRates.docs.push(row(3, { system: 11, max_cap: 22 }));
}

describe("the dashboard money port's wiring (#6402 Part 11)", () => {
  it('lists the port provider in AdminModule', () => {
    const providers = Reflect.getMetadata(
      'providers',
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(DashboardService);
    expect(providers).toContain(DASHBOARD_MONEY_PORT_PROVIDER);
  });

  it('gives the service the member port first and the money port second', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      DashboardService,
    ) as unknown[];
    expect(params.slice(0, 2)).toEqual([
      DashboardMembersPort,
      DashboardMoneyPort,
    ]);
  });

  it('provides the port by its MongoDB adapter', async () => {
    const { port } = await wired();
    expect(port).toBeInstanceOf(MongoDashboardMoneyAdapter);
  });

  it('reads the Fee Structure from the FeeRate model', async () => {
    const { port, standIns, store } = await wired();
    seed(store);
    await expect(port.walletFee()).resolves.toEqual({
      system: 11,
      max_cap: 22,
    });
    expect(touched(standIns)).toEqual([[FeeRate.name, ['findOne']]]);
  });

  it.each([
    [
      'conversionTotals',
      (port: DashboardMoneyPort) => port.conversionTotals('all'),
    ],
    [
      'conversionInsights',
      (port: DashboardMoneyPort) => port.conversionInsights(WINDOW, 'all'),
    ],
    [
      'currencyShare',
      (port: DashboardMoneyPort) =>
        port.currencyShare(WINDOW, 'all', { system: 30, max_cap: 1000 }),
    ],
  ])('%s aggregates on the Conversion model', async (_name, read) => {
    const { port, standIns } = await wired();
    await read(port);
    expect(touched(standIns)).toEqual([[Conversion.name, ['aggregate']]]);
  });

  it.each([
    [
      'withdrawalsByStatus',
      (port: DashboardMoneyPort) => port.withdrawalsByStatus(NOW, 'all'),
    ],
    [
      'awaitingPayoutDetails',
      (port: DashboardMoneyPort) => port.awaitingPayoutDetails('all'),
    ],
  ])('%s aggregates on the Withdraw model', async (_name, read) => {
    const { port, standIns } = await wired();
    await read(port);
    expect(touched(standIns)).toEqual([[Withdraw.name, ['aggregate']]]);
  });

  it("answers each read from its own model's rows", async () => {
    const { port, store } = await wired();
    seed(store);
    await expect(port.conversionTotals('all')).resolves.toEqual([
      { _id: null, count: 1, totalPayout: 10, totalSaleAmount: 100 },
    ]);
    await expect(port.awaitingPayoutDetails('all')).resolves.toEqual([
      { _id: 'THB', count: 1, minor: 700 },
    ]);
    const [withdrawals] = await port.withdrawalsByStatus(NOW, 'all');
    expect([withdrawals._id, withdrawals.count]).toEqual([
      'awaiting_payout_details',
      1,
    ]);
    const [facets] = await port.conversionInsights(WINDOW, 'all');
    expect(facets.currentTotals).toEqual([
      { _id: null, count: 1, totalPayout: 10, totalSaleAmount: 100 },
    ]);
  });
});
