import { fakeCatalogueModels } from '../testing/fake-catalogue-models';
import { MongoFindCampaignAdapter } from './find-campaign.mongo.adapter';
import { trackingLinkHostPattern } from './tracking-link-match';

/**
 * #6402 Part 41: the Find a campaign adapter sends the calls the service sent
 * before the move, call for call: the same model method, filter (keys in the
 * same order), projection, a lean read and `.exec()`, and nothing else (no
 * sort, limit, `maxTimeMS`, hint or option: the in-memory models have no
 * such method for the last three). The recordings hold the wire commands;
 * this pins the calls in CI.
 */
const FIND_PROJECTION =
  'offer_id offer_name partner_display_name commissions countries tracking_days confirm_days validation_terms payment_terms partner_description description source tracking_link commission_tracking max_cap currency categories brand_id offer_name offer_name_display countries countries_iso is_global';
const MANUAL_OWNER_PROJECTION =
  'brand_id offer_name offer_name_display countries countries_iso is_global tracking_link';

const PASTE = 'https://shop.example.invalid/campaign?id=1';

function adapterOn() {
  const models = fakeCatalogueModels();
  const adapter = new MongoFindCampaignAdapter(
    models.offers as never,
    models.brands as never,
  );
  return { models, adapter };
}

describe('MongoFindCampaignAdapter call shapes (#6402 Part 41)', () => {
  it('reads Involve rows with no source too, with a text link, and the fields Find presents', async () => {
    const { models, adapter } = adapterOn();
    await adapter.findPartnerRows('involve');
    expect(models.calls).toHaveLength(1);
    const [call] = models.calls;
    expect(call).toMatchObject({ model: 'Offer', method: 'find' });
    expect(JSON.stringify(call.filter)).toBe(
      '{"source":{"$in":["involve",null]},"tracking_link":{"$type":"string","$ne":""}}',
    );
    expect(call.select).toBe(FIND_PROJECTION);
    expect(call.sort).toBeUndefined();
    expect(call.limit).toBeUndefined();
    expect(call.chain).toEqual(['select', 'lean', 'exec']);
  });

  it('reads another partner by its source alone', async () => {
    const { models, adapter } = adapterOn();
    await adapter.findPartnerRows('optimise');
    expect(JSON.stringify(models.calls[0].filter)).toBe(
      '{"source":"optimise","tracking_link":{"$type":"string","$ne":""}}',
    );
  });

  it('reads manual holders in a brand on the pasted host, with the anchored host pattern', async () => {
    const { models, adapter } = adapterOn();
    await adapter.findManualHolders(PASTE);
    const [call] = models.calls;
    expect(call).toMatchObject({ model: 'Offer', method: 'find' });
    const filter = call.filter as {
      tracking_link: { $type: unknown; $regex: RegExp };
    };
    expect(Object.keys(filter)).toEqual([
      'source',
      'brand_id',
      'tracking_link',
    ]);
    expect(filter).toMatchObject({ source: 'manual', brand_id: { $ne: null } });
    expect(Object.keys(filter.tracking_link)).toEqual(['$type', '$regex']);
    expect(filter.tracking_link.$type).toBe('string');
    const expected = trackingLinkHostPattern(PASTE)!;
    expect(filter.tracking_link.$regex).toBeInstanceOf(RegExp);
    expect(filter.tracking_link.$regex.source).toBe(expected.source);
    expect(filter.tracking_link.$regex.flags).toBe(expected.flags);
    expect(call.select).toBe(MANUAL_OWNER_PROJECTION);
    expect(call.chain).toEqual(['select', 'lean', 'exec']);
  });

  it('sends nothing for a paste with no host', async () => {
    const { models, adapter } = adapterOn();
    await expect(adapter.findManualHolders('not a link')).resolves.toEqual([]);
    expect(models.calls).toEqual([]);
  });

  it('reads the brand by the id exactly as given, its name and switch fields', async () => {
    const { models, adapter } = adapterOn();
    await adapter.findBrand('640241040000000000000001');
    const [call] = models.calls;
    expect(call).toMatchObject({ model: 'Brand', method: 'findOne' });
    expect(call.filter).toStrictEqual({ _id: '640241040000000000000001' });
    expect(call.select).toBe('brand_name disabled switched_off');
    expect(call.chain).toEqual(['select', 'lean', 'exec']);
  });

  it.each([
    [
      'findPartnerRows',
      (a: MongoFindCampaignAdapter) => a.findPartnerRows('involve'),
    ],
    [
      'findManualHolders',
      (a: MongoFindCampaignAdapter) => a.findManualHolders(PASTE),
    ],
    ['findBrand', (a: MongoFindCampaignAdapter) => a.findBrand('x')],
  ])(
    '%s rejects, and does not throw at once, when the model cannot build the read',
    async (_name, read) => {
      const { models, adapter } = adapterOn();
      const broken = new Error('cannot build');
      models.offers.throwAtBuild = broken;
      models.brands.throwAtBuild = broken;
      let pending: Promise<unknown> | undefined;
      expect(() => {
        pending = read(adapter);
      }).not.toThrow();
      await expect(pending).rejects.toBe(broken);
    },
  );
});
