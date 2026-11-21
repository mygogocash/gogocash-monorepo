import { readFileSync } from 'node:fs';
import path from 'node:path';

import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { Deeplink } from 'src/involve/schemas/deeplink.schema';
import { FavoriteOffer } from 'src/offer/schemas/favorite-offer.schema';
import { Offer } from 'src/offer/schemas/offer.schema';
import { Point } from 'src/point/schemas/point.schema';
import { Quest } from 'src/point/schemas/quest.schema';

import { AdminModule } from '../admin.module';
import {
  DASHBOARD_ENGAGEMENT_PORT_PROVIDER,
  MongoDashboardEngagementAdapter,
} from './dashboard-engagement.mongo.adapter';
import { DashboardEngagementPort } from './dashboard-engagement.port';
import { DashboardMembersPort } from './dashboard-members.port';
import { DashboardMoneyPort } from './dashboard-money.port';
import { DashboardService } from './dashboard.service';
import {
  fakeDashboardEngagementStore,
  type FakeDashboardEngagementModel,
} from './testing/fake-dashboard-engagement-store';

/**
 * #6402 Part 11b: the dashboard's catalogue and engagement port is wired as
 * production wires it. `AdminModule` lists the provider, the service takes
 * the port third, and the adapter gets the model of its own token: every
 * token has its own stand-in holding its own rows, so a crossed
 * `@InjectModel` sends a read to the wrong stand-in and fails here.
 */
const NOW = new Date('2026-11-15T05:00:00.000Z');
const WINDOW = {
  from: new Date('2026-11-10T05:00:00.000Z'),
  to: new Date('2026-11-20T05:00:00.000Z'),
};

async function wired() {
  const store = fakeDashboardEngagementStore();
  const standIns: Record<string, FakeDashboardEngagementModel> = {
    [Quest.name]: store.quests,
    [Deeplink.name]: store.deeplinks,
    [Offer.name]: store.offers,
    [FavoriteOffer.name]: store.favoriteOffers,
    [Point.name]: store.points,
  };
  const moduleRef = await Test.createTestingModule({
    providers: [
      DASHBOARD_ENGAGEMENT_PORT_PROVIDER,
      ...Object.entries(standIns).map(([name, standIn]) => ({
        provide: getModelToken(name),
        useValue: standIn,
      })),
    ],
  }).compile();
  return { port: moduleRef.get(DashboardEngagementPort), standIns, store };
}

/** Each stand-in's calls, by model, for the models a read touched. */
const touched = (standIns: Record<string, FakeDashboardEngagementModel>) =>
  Object.entries(standIns)
    .filter(([, standIn]) => standIn.calls.length > 0)
    .map(([name, standIn]) => [name, standIn.calls.map((call) => call.method)]);

const id = (n: number) =>
  new Types.ObjectId(`d11be${n.toString(16).padStart(19, '0')}`);

/** One row each model can answer, in the window. */
function seed(store: ReturnType<typeof fakeDashboardEngagementStore>) {
  store.quests.docs.push({
    _id: id(1),
    start_date: new Date('2026-11-14T05:00:00.000Z'),
    end_date: new Date('2026-11-16T05:00:00.000Z'),
  });
  store.deeplinks.docs.push({
    _id: id(2),
    source: 'involve',
    offer_id: 701,
    merchant_id: 7,
    user_id: id(9),
    click_date: [NOW],
  });
  store.offers.docs.push({
    _id: id(3),
    source: 'involve',
    offer_id: 701,
    offer_name: 'Wired Offer',
  });
  store.favoriteOffers.docs.push({
    _id: id(4),
    offer_id: id(3),
    user_id: id(9),
    createdAt: NOW,
  });
  store.points.docs.push({
    _id: id(5),
    user_id: id(9),
    type: 'add',
    action: 'checkin',
    point: 3,
    createdAt: NOW,
  });
}

describe("the dashboard engagement port's wiring (#6402 Part 11b)", () => {
  it('lists the port provider in AdminModule', () => {
    const providers = Reflect.getMetadata(
      'providers',
      AdminModule,
    ) as unknown[];
    expect(providers).toContain(DashboardService);
    expect(providers).toContain(DASHBOARD_ENGAGEMENT_PORT_PROVIDER);
  });

  it('gives the service the member, money and engagement ports, in that order', () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      DashboardService,
    ) as unknown[];
    expect(params.slice(0, 3)).toEqual([
      DashboardMembersPort,
      DashboardMoneyPort,
      DashboardEngagementPort,
    ]);
  });

  it('provides the port by its MongoDB adapter', async () => {
    const { port } = await wired();
    expect(port).toBeInstanceOf(MongoDashboardEngagementAdapter);
  });

  /**
   * The folder is on the data-access layer's lint list, so a model injected
   * into the service again fails `lint:ci`. Read as the stage-1 audit reads
   * the list (`audit/stage-1-modules.ts`).
   */
  it("lists the folder on the data-access layer's lint list", () => {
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
    expect(entries).toContain('admin/dashboard');
  });

  it.each([
    [
      'questCounts',
      (port: DashboardEngagementPort) => port.questCounts(NOW, WINDOW),
      Quest.name,
    ],
    [
      'clickInsights',
      (port: DashboardEngagementPort) => port.clickInsights(WINDOW),
      Deeplink.name,
    ],
    [
      'catalogueHealth',
      (port: DashboardEngagementPort) => port.catalogueHealth(),
      Offer.name,
    ],
    [
      'topFavourites',
      (port: DashboardEngagementPort) => port.topFavourites(WINDOW),
      FavoriteOffer.name,
    ],
    [
      'rewardInsights',
      (port: DashboardEngagementPort) => port.rewardInsights(WINDOW),
      Point.name,
    ],
  ])('%s aggregates on the %s model', async (_name, read, modelName) => {
    const { port, standIns } = await wired();
    await read(port);
    expect(touched(standIns)).toEqual([[modelName, ['aggregate']]]);
  });

  it("answers each read from its own model's rows", async () => {
    const { port, store } = await wired();
    seed(store);
    const [quests] = await port.questCounts(NOW, WINDOW);
    expect(quests.total).toEqual([{ n: 1 }]);
    const [clicks] = await port.clickInsights(WINDOW);
    expect(clicks.topOffers).toEqual([
      {
        _id: { source: 'involve', offerId: 701, merchantId: 7 },
        clicks: 1,
        offerName: 'Wired Offer',
      },
    ]);
    const [catalogue] = await port.catalogueHealth();
    expect(catalogue.health[0]?.total).toBe(1);
    await expect(port.topFavourites(WINDOW)).resolves.toEqual([
      { offerId: id(3).toHexString(), favorites: 1, offerName: 'Wired Offer' },
    ]);
    const [rewards] = await port.rewardInsights(WINDOW);
    expect(rewards.summary).toEqual([
      { events: 1, pointsIssued: 3, uniqueEarners: 1 },
    ]);
  });
});
