import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Types } from 'mongoose';

import {
  mainLinkAutoPickMode,
  MainLinkAutoPickCron,
} from './main-link-auto-pick.cron';

/**
 * #3883: once a day, after the 05:00 multi-link rate refresh, the system sets
 * the Primary of each brand-country nobody has chosen one for. Fail-closed
 * behind MAIN_LINK_AUTO_PICK_ENABLED: `dry-run` logs what it would pick, `1`
 * saves it; anything else does nothing.
 */

const SHOPEE = new Types.ObjectId();
const LAZADA = new Types.ObjectId();
const AGODA = new Types.ObjectId();

const LIVE = { cashback_allowed: true };
const CANDIDATES = [
  // Shopee: two live Involve links in TH, one in SG.
  {
    _id: new Types.ObjectId(),
    brand_id: SHOPEE,
    source: 'involve',
    offer_name: 'Shopee TH - CPS',
    countries_iso: ['TH'],
    ...LIVE,
  },
  {
    _id: new Types.ObjectId(),
    brand_id: SHOPEE,
    source: 'involve',
    offer_name: 'Shopee TH - App',
    countries_iso: ['TH'],
    ...LIVE,
  },
  {
    _id: new Types.ObjectId(),
    brand_id: SHOPEE,
    source: 'involve',
    offer_name: 'Shopee SG - CPS',
    countries_iso: ['SG'],
    ...LIVE,
  },
  // Lazada: Involve and AccessTrade in TH.
  {
    _id: new Types.ObjectId(),
    brand_id: LAZADA,
    source: 'involve',
    offer_name: 'Lazada TH - CPS',
    countries_iso: ['TH'],
    ...LIVE,
  },
  {
    _id: new Types.ObjectId(),
    brand_id: LAZADA,
    source: 'accesstrade',
    offer_name: 'Lazada TH - App',
    countries_iso: ['TH'],
    ...LIVE,
  },
  // Agoda: one live link only, so nothing to choose.
  {
    _id: new Types.ObjectId(),
    brand_id: AGODA,
    source: 'involve',
    offer_name: 'Agoda',
    countries_iso: ['TH'],
    ...LIVE,
  },
];

const NOW = new Date('2026-11-06T22:30:00.000Z');

describe('mainLinkAutoPickMode (#3883)', () => {
  it.each([
    undefined,
    '',
    '0',
    'false',
    'true',
    'TRUE',
    ' 1 ',
    'yes',
    'apply',
    'DRY-RUN',
  ])('given %p > then it is off (fail-closed)', (raw) => {
    expect(mainLinkAutoPickMode(raw)).toBe('off');
  });

  it('given the literal dry-run > then it only reports', () => {
    expect(mainLinkAutoPickMode('dry-run')).toBe('dry-run');
  });

  it('given the literal 1 > then it saves', () => {
    expect(mainLinkAutoPickMode('1')).toBe('apply');
  });
});

describe('MainLinkAutoPickCron (#3883)', () => {
  const OLD = process.env.CRON_ENABLED;
  const OLD_JOB = process.env.MAIN_LINK_AUTO_PICK_ENABLED;
  afterEach(() => {
    if (OLD === undefined) delete process.env.CRON_ENABLED;
    else process.env.CRON_ENABLED = OLD;
    if (OLD_JOB === undefined) delete process.env.MAIN_LINK_AUTO_PICK_ENABLED;
    else process.env.MAIN_LINK_AUTO_PICK_ENABLED = OLD_JOB;
  });

  let port: { multiLinkAutoPickCandidates: jest.Mock };
  let brandPages: { autoPickMainLinks: jest.Mock };
  let cron: MainLinkAutoPickCron;

  beforeEach(() => {
    port = {
      multiLinkAutoPickCandidates: jest.fn(() =>
        Promise.resolve(
          CANDIDATES.map((row) => ({
            ...row,
            _id: String(row._id),
            brand_id: String(row.brand_id),
          })),
        ),
      ),
    };
    brandPages = {
      autoPickMainLinks: jest.fn(
        async (
          brandId: string,
          countries: string[],
          options: { apply: boolean },
        ) =>
          countries.map((country) =>
            brandId === String(LAZADA)
              ? {
                  country,
                  offer_id: null,
                  skipped: 'several_partners',
                  applied: false,
                }
              : {
                  country,
                  offer_id: 'picked',
                  reason: 'highest_rate',
                  skipped: null,
                  applied: options.apply,
                },
          ),
      ),
    };
    cron = new MainLinkAutoPickCron(port as never, brandPages as never);
  });

  it('runs at 05:30 pinned to Bangkok, after the 05:00 rate refresh and before the 06:00 report', () => {
    const source = readFileSync(
      join(__dirname, 'main-link-auto-pick.cron.ts'),
      'utf8',
    );
    expect(source).toContain(
      "@Cron('0 30 5 * * *', { timeZone: 'Asia/Bangkok' })",
    );
    expect(
      Reflect.getMetadata(
        'SCHEDULE_CRON_OPTIONS',
        MainLinkAutoPickCron.prototype.run,
      ),
    ).toMatchObject({ cronTime: '0 30 5 * * *', timeZone: 'Asia/Bangkok' });
  });

  it.each([undefined, '0', 'true', ' 1 '])(
    'given the switch %p on the cron owner > then it reads and writes nothing',
    async (value) => {
      process.env.CRON_ENABLED = 'true';
      if (value === undefined) delete process.env.MAIN_LINK_AUTO_PICK_ENABLED;
      else process.env.MAIN_LINK_AUTO_PICK_ENABLED = value;

      await cron.run();

      expect(port.multiLinkAutoPickCandidates).not.toHaveBeenCalled();
      expect(brandPages.autoPickMainLinks).not.toHaveBeenCalled();
    },
  );

  it('given a stack that does not own the crons > then nothing runs, even with the switch on', async () => {
    process.env.CRON_ENABLED = 'false';
    process.env.MAIN_LINK_AUTO_PICK_ENABLED = '1';

    await cron.run();

    expect(port.multiLinkAutoPickCandidates).not.toHaveBeenCalled();
    expect(brandPages.autoPickMainLinks).not.toHaveBeenCalled();
  });

  it('given the switch at 1 > then every brand-country with two or more live partner links is checked, and the picks are saved', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.MAIN_LINK_AUTO_PICK_ENABLED = '1';

    await cron.run();

    expect(port.multiLinkAutoPickCandidates).toHaveBeenCalledTimes(1);
    expect(brandPages.autoPickMainLinks.mock.calls).toEqual(
      expect.arrayContaining([
        [String(SHOPEE), ['TH'], { apply: true, now: expect.any(Date) }],
        [String(LAZADA), ['TH'], { apply: true, now: expect.any(Date) }],
      ]),
    );
    // Agoda has one live link, and Shopee SG one: no choice to make.
    expect(brandPages.autoPickMainLinks).toHaveBeenCalledTimes(2);
  });

  it('given dry-run > then it asks for picks without saving them, and reports what it would pick', async () => {
    const report = await cron.pickAll('dry-run', NOW);

    expect(brandPages.autoPickMainLinks).toHaveBeenCalledWith(
      String(SHOPEE),
      ['TH'],
      { apply: false, now: NOW },
    );
    expect(report).toMatchObject({
      mode: 'dry-run',
      brands: 2,
      countries: 2,
      picked: [
        {
          brand_id: String(SHOPEE),
          country: 'TH',
          offer_id: 'picked',
          reason: 'highest_rate',
        },
      ],
      skipped: { several_partners: 1 },
      failed: [],
    });
  });

  it('given apply > then the report counts only the picks that were saved, and a pick someone beat is counted apart', async () => {
    brandPages.autoPickMainLinks.mockImplementation(async (brandId: string) =>
      brandId === String(SHOPEE)
        ? [
            {
              country: 'TH',
              offer_id: 'picked',
              reason: 'highest_rate',
              skipped: null,
              applied: false,
            },
          ]
        : [
            {
              country: 'TH',
              offer_id: null,
              skipped: 'several_partners',
              applied: false,
            },
          ],
    );

    const report = await cron.pickAll('apply', NOW);

    expect(report.picked).toEqual([]);
    expect(report.skipped).toEqual({
      several_partners: 1,
      changed_meanwhile: 1,
    });
  });

  it('given one brand fails > then the others still run, and the run never throws', async () => {
    process.env.CRON_ENABLED = 'true';
    process.env.MAIN_LINK_AUTO_PICK_ENABLED = '1';
    brandPages.autoPickMainLinks.mockRejectedValueOnce(new Error('mongo down'));

    const report = await cron.pickAll('apply', NOW);

    expect(brandPages.autoPickMainLinks).toHaveBeenCalledTimes(2);
    expect(report.failed).toHaveLength(1);
    port.multiLinkAutoPickCandidates.mockRejectedValueOnce(
      new Error('mongo down'),
    );
    await expect(cron.run()).resolves.toBeUndefined();
  });

  it('given Option A replacements and new skip reasons > then report records previous_offer_id, replaced_reason, already_best, within_close_call and logs replacement arrow', async () => {
    const logSpy = jest.spyOn(
      (cron as unknown as { logger: { log: (m: string) => void } }).logger,
      'log',
    );
    port.multiLinkAutoPickCandidates.mockResolvedValueOnce([
      ...CANDIDATES.map((row) => ({
        ...row,
        _id: String(row._id),
        brand_id: String(row.brand_id),
      })),
      {
        _id: String(new Types.ObjectId()),
        brand_id: String(SHOPEE),
        source: 'involve',
        offer_name: 'Shopee SG - App',
        countries_iso: ['SG'],
        ...LIVE,
      },
    ]);
    brandPages.autoPickMainLinks.mockImplementation(
      async (brandId: string, countries: string[]) =>
        brandId === String(SHOPEE)
          ? countries.map((country) =>
              country === 'TH'
                ? {
                    country: 'TH',
                    offer_id: 'new-pick',
                    reason: 'highest_rate',
                    replaced: {
                      offer_id: 'old-pick',
                      name: 'Shopee TH - Old',
                      by: 'system',
                      reason: 'better_link',
                    },
                    skipped: null,
                    applied: true,
                  }
                : {
                    country: 'SG',
                    offer_id: null,
                    reason: null,
                    candidate: null,
                    replaced: null,
                    skipped: 'already_best',
                    applied: false,
                  },
            )
          : [
              {
                country: 'TH',
                offer_id: null,
                reason: null,
                candidate: null,
                replaced: null,
                skipped: 'within_close_call',
                applied: false,
              },
            ],
    );

    const report = await cron.pickAll('apply', NOW);

    expect(report.picked).toEqual([
      {
        brand_id: String(SHOPEE),
        country: 'TH',
        offer_id: 'new-pick',
        reason: 'highest_rate',
        previous_offer_id: 'old-pick',
        replaced_reason: 'better_link',
      },
    ]);
    expect(report.skipped).toEqual({
      already_best: 1,
      within_close_call: 1,
    });
    expect(logSpy).toHaveBeenCalledWith(
      `Main link auto-pick (apply) picked: ${String(SHOPEE)}:TH:old-pick->new-pick(better_link)`,
    );
  });
});
