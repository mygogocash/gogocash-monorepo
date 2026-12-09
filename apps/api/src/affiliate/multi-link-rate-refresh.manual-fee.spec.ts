import { MongoAffiliateCatalogueAdapter } from './affiliate-catalogue.mongo.adapter';
import { MultiLinkRateRefreshService } from './multi-link-rate-refresh.service';

/**
 * #4969 (BE-26 fee) on the daily multi-link rate refresh. Founder decision A:
 * a partner resync never overwrites a Manual member rate, and ops are flagged
 * when the partner's new rate puts the typed rate above the member-rate limit.
 * This refresh saves a live link's new partner rate before the catalogue sync
 * sees it, so it must flag the change itself, or no sync ever would.
 */

const SWITCH = 'PROGRAM_MANUAL_FEE_ENABLED';
const NOW = new Date('2026-11-04T22:00:00.000Z');

/** Two live links of one brand in Thailand; the first typed 3.00% (partner 5%). */
function links(feeMode: 'manual' | 'auto') {
  const base = {
    brand_id: 'brand-shopee',
    source: 'involve',
    offer_name_display: 'Shopee',
    countries_iso: ['TH'],
    disabled: false,
  };
  return [
    {
      ...base,
      _id: 'cps-5031',
      offer_id: 5031,
      fee_mode: feeMode,
      commission_store: 3,
      commissions: [{ Commission: '5%' }],
    },
    {
      ...base,
      _id: 'kol-5030',
      offer_id: 5030,
      commission_store: 1,
      commissions: [{ Commission: '4%' }],
    },
  ];
}

function setup(
  rows: Record<string, unknown>[],
  refreshOffer: jest.Mock = jest.fn().mockResolvedValue({
    // The partner now pays 4% (limit 2.80); a feed member rate is dropped.
    commissions: [{ Commission: '4%' }],
    commission_store: 2.8,
  }),
  /** Each link as its write finds it; by default, as the run loaded it. */
  current: Record<string, unknown>[] = rows,
) {
  const offerModel = {
    find: jest.fn().mockReturnValue({
      lean: () => ({ exec: jest.fn().mockResolvedValue(rows) }),
    }),
    // Review round 1, finding 3: the flag's read just before each write.
    findOne: jest.fn((filter: { _id?: unknown }) => ({
      select: () => ({
        lean: () =>
          Promise.resolve(
            current.find((row) => row._id === filter._id) ?? null,
          ),
      }),
    })),
    updateOne: jest.fn().mockReturnValue({
      exec: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    }),
  };
  const registry = {
    providerFor: (source: string) =>
      source === 'involve'
        ? { source, isEnabled: () => true, refreshOffer }
        : null,
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const feeRateModel = {
    findOne: jest.fn(() => ({
      lean: jest.fn().mockResolvedValue({ system: 30 }),
    })),
  };
  // #6398 Part 8: the real catalogue adapter over the stand-in models; Nest
  // sets its Fee Structure model as a property, so the spec sets it here.
  const catalogue = new MongoAffiliateCatalogueAdapter(
    offerModel as never,
    {} as never,
  );
  Object.assign(catalogue, { feeRates: feeRateModel });
  const service = new MultiLinkRateRefreshService(
    catalogue,
    registry as never,
    adminActivity as never,
  );
  return { service, offerModel, adminActivity, feeRateModel };
}

function savedPatch(offerModel: { updateOne: jest.Mock }, id: string) {
  const call = offerModel.updateOne.mock.calls.find(
    ([filter]) => filter._id === id,
  );
  return call?.[1].$set as Record<string, unknown> | undefined;
}

function flags(adminActivity: { append: jest.Mock }) {
  return adminActivity.append.mock.calls
    .map(([entry]) => entry)
    .filter((entry) => entry.action === 'offer.member_rate.above_partner');
}

describe('multi-link rate refresh and the Manual GoGoCash fee (#4969)', () => {
  const OLD = process.env[SWITCH];
  afterEach(() => {
    if (OLD === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = OLD;
  });

  describe('with PROGRAM_MANUAL_FEE_ENABLED=1', () => {
    beforeEach(() => {
      process.env[SWITCH] = '1';
    });

    it('saves the partner rate only, and flags the Manual link the new partner rate puts above the limit', async () => {
      const { service, offerModel, adminActivity, feeRateModel } = setup(
        links('manual'),
      );

      await service.refreshAll(NOW);

      expect(savedPatch(offerModel, 'cps-5031')).toEqual(
        expect.objectContaining({ commissions: [{ Commission: '4%' }] }),
      );
      expect(savedPatch(offerModel, 'cps-5031')).not.toHaveProperty(
        'commission_store',
      );
      // Fee Structure is read once for the whole run.
      expect(feeRateModel.findOne).toHaveBeenCalledTimes(1);
      expect(flags(adminActivity)).toEqual([
        expect.objectContaining({
          actor_type: 'system',
          actor_id: 'multi-link-rate-refresh',
          entity_id: 'cps-5031',
          occurred_at: NOW,
          metadata: expect.objectContaining({
            trigger: 'partner_sync',
            fee_mode: 'manual',
            findings: [
              { field: 'commission_store', member: '3%', ceiling: '2.8%' },
            ],
          }),
        }),
      ]);
    });

    it('flags nothing on an Auto link', async () => {
      const { service, adminActivity } = setup(links('auto'));

      await service.refreshAll(NOW);

      expect(flags(adminActivity)).toEqual([]);
    });

    it('flags nothing when the partner gave no rate, since nothing was saved', async () => {
      const { service, adminActivity } = setup(
        links('manual'),
        jest.fn().mockResolvedValue(null),
      );

      await service.refreshAll(NOW);

      expect(flags(adminActivity)).toEqual([]);
    });

    // Review round 1, finding 3: the run loads its links at 05:00 and works
    // through them one partner lookup at a time, while the 05:00 catalogue
    // sync writes the same programs. Each write is judged against the link
    // as it is just before that write, by the write's own id.
    it('does not flag again a partner rate the catalogue sync already saved and flagged during the run', async () => {
      const [cps, kol] = links('manual');
      const { service, offerModel, adminActivity } = setup(
        links('manual'),
        undefined,
        [{ ...cps, commissions: [{ Commission: '4%' }] }, kol],
      );

      await service.refreshAll(NOW);

      expect(offerModel.findOne).toHaveBeenCalledWith({ _id: 'cps-5031' });
      expect(flags(adminActivity)).toEqual([]);
    });

    it('flags a link an admin set to Manual after the run loaded it', async () => {
      const { service, adminActivity } = setup(
        links('auto'),
        undefined,
        links('manual'),
      );

      await service.refreshAll(NOW);

      expect(flags(adminActivity)).toEqual([
        expect.objectContaining({ entity_id: 'cps-5031' }),
      ]);
    });
  });

  it('with the switch off, reads no fee, no link before its write, and flags nothing', async () => {
    delete process.env[SWITCH];
    const { service, offerModel, adminActivity, feeRateModel } = setup(
      links('manual'),
    );

    await service.refreshAll(NOW);

    expect(feeRateModel.findOne).not.toHaveBeenCalled();
    expect(offerModel.findOne).not.toHaveBeenCalled();
    expect(flags(adminActivity)).toEqual([]);
  });
});
