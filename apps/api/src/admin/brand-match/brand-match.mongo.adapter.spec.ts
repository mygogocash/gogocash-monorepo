import { BadRequestException } from '@nestjs/common';

import { fakeCatalogueModels } from '../testing/fake-catalogue-models';
import { MongoBrandMatchAdapter } from './brand-match.mongo.adapter';
import { brandNameKey, brandNameReadPatterns } from './brand-match.rule';

/**
 * #6402 Part 41: the brand match adapter sends the calls the service sent
 * before the move, call for call: the same model method, filter (keys in the
 * same order), projection, sort, limit, a lean read and `.exec()`, and
 * nothing else (no `maxTimeMS`, hint or option: the in-memory models have no
 * such method). The recordings hold the wire commands; this pins the calls
 * in CI.
 */
const CAMPAIGN_FIELDS =
  'source offer_id brand_id offer_name partner_display_name countries countries_iso is_global merchant_domains preview_url';
const BRAND_FIELDS =
  'brand_name logo is_global default_country disabled switched_off';
const PROGRAM_FIELDS =
  'brand_id source countries countries_iso is_global merchant_domains preview_url';

const KEY = brandNameKey('Synthetic Alpha');

function adapterOn() {
  const models = fakeCatalogueModels();
  const adapter = new MongoBrandMatchAdapter(
    models.offers as never,
    models.brands as never,
  );
  return { models, adapter };
}

describe('MongoBrandMatchAdapter call shapes (#6402 Part 41)', () => {
  it('reads the Involve campaign by source or no source and campaign id, its fields, two rows', async () => {
    const { models, adapter } = adapterOn();
    await adapter.findCampaignRows('involve', 7208);
    expect(models.calls).toHaveLength(1);
    const [call] = models.calls;
    expect(call).toMatchObject({ model: 'Offer', method: 'find' });
    expect(JSON.stringify(call.filter)).toBe(
      '{"source":{"$in":["involve",null]},"offer_id":7208}',
    );
    expect(call.select).toBe(CAMPAIGN_FIELDS);
    expect(call.limit).toBe(2);
    expect(call.sort).toBeUndefined();
    expect(call.chain).toEqual(['select', 'limit', 'lean', 'exec']);
  });

  it('reads another partner by its source alone', async () => {
    const { models, adapter } = adapterOn();
    await adapter.findCampaignRows('optimise', 7208);
    expect(JSON.stringify(models.calls[0].filter)).toBe(
      '{"source":"optimise","offer_id":7208}',
    );
  });

  it('sends the same-name read then the close-name read, each sorted by name then id and capped', async () => {
    const { models, adapter } = adapterOn();
    await adapter.findBrandsByName(KEY);
    const patterns = brandNameReadPatterns(KEY)!;
    const filterOf = (pattern: string) =>
      JSON.stringify({
        brand_name: { $regex: pattern, $options: 'i' },
        $or: [
          { disabled: false },
          { disabled: true, switched_off: { $type: 'object' } },
        ],
      });
    expect(models.calls.map((call) => call.model)).toEqual(['Brand', 'Brand']);
    expect(models.calls.map((call) => JSON.stringify(call.filter))).toEqual([
      filterOf(patterns.same),
      filterOf(patterns.close),
    ]);
    expect(models.calls.map((call) => call.limit)).toEqual([50, 100]);
    for (const call of models.calls) {
      expect(call.method).toBe('find');
      expect(call.select).toBe(BRAND_FIELDS);
      expect(JSON.stringify(call.sort)).toBe('{"brand_name":1,"_id":1}');
      expect(call.chain).toEqual(['select', 'sort', 'limit', 'lean', 'exec']);
    }
  });

  it('still sends the close-name read when the same-name read cannot be built, and rejects', async () => {
    const { models, adapter } = adapterOn();
    const broken = new Error('cannot build');
    const find = models.brands.find.bind(models.brands);
    let calls = 0;
    models.brands.find = ((filter: Record<string, unknown>) => {
      calls += 1;
      if (calls === 1) throw broken;
      return find(filter);
    }) as typeof models.brands.find;
    await expect(adapter.findBrandsByName(KEY)).rejects.toBe(broken);
    expect(calls).toBe(2);
    expect(models.calls.map((call) => call.limit)).toEqual([100]);
  });

  it('sends nothing for a key with no name', async () => {
    const { models, adapter } = adapterOn();
    await expect(adapter.findBrandsByName('')).resolves.toEqual([]);
    expect(models.calls).toEqual([]);
  });

  it('reads the programmes of the brand ids exactly as given, their fields, lean', async () => {
    const { models, adapter } = adapterOn();
    await adapter.findProgrammesOfBrands([
      '640241020000000000000001',
      '640241020000000000000002',
    ]);
    const [call] = models.calls;
    expect(call).toMatchObject({ model: 'Offer', method: 'find' });
    expect(JSON.stringify(call.filter)).toBe(
      '{"brand_id":{"$in":["640241020000000000000001","640241020000000000000002"]}}',
    );
    expect(call.select).toBe(PROGRAM_FIELDS);
    expect(call.chain).toEqual(['select', 'lean', 'exec']);
  });

  it.each([
    [
      'findCampaignRows',
      (a: MongoBrandMatchAdapter) => a.findCampaignRows('involve', 1),
    ],
    [
      'findBrandsByName',
      (a: MongoBrandMatchAdapter) => a.findBrandsByName(KEY),
    ],
    [
      'findProgrammesOfBrands',
      (a: MongoBrandMatchAdapter) => a.findProgrammesOfBrands(['x']),
    ],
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

  describe('NoSQL injection guards (#165)', () => {
    it('rejects $-operator and prototype payloads before issuing Mongo queries', async () => {
      const { models, adapter } = adapterOn();
      const operatorPayload = { $ne: null } as unknown as string;
      const protoPayload = JSON.parse(
        '{"__proto__":{"polluted":true}}',
      ) as string;

      await expect(
        adapter.findCampaignRows(operatorPayload, 7208),
      ).rejects.toThrow(BadRequestException);
      await expect(
        adapter.findCampaignRows(protoPayload, 7208),
      ).rejects.toThrow(BadRequestException);
      await expect(adapter.findCampaignRows('   ', 7208)).rejects.toThrow(
        BadRequestException,
      );
      await expect(
        adapter.findCampaignRows('involve', { $gt: 0 } as unknown as number),
      ).rejects.toThrow(BadRequestException);
      await expect(
        adapter.findBrandsByName({ $regex: '.*' } as unknown as string),
      ).rejects.toThrow(BadRequestException);
      await expect(
        adapter.findProgrammesOfBrands({ $in: ['a'] } as unknown as string[]),
      ).rejects.toThrow(BadRequestException);
      await expect(
        adapter.findProgrammesOfBrands([{ $ne: null }]),
      ).rejects.toThrow(BadRequestException);
      expect(models.calls).toEqual([]);
    });
  });
});
