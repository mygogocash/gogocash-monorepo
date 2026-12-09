import { HttpException } from '@nestjs/common';
import type { Pool } from 'pg';

import type { TestPostgres } from 'src/test-support/local-postgres';

import { PostgresBrandNameLookupAdapter } from './brand-name-lookup.postgres.adapter';
import {
  assertInvolveCardAllowsCashback,
  assertInvolveProgrammeAllowsCashback,
  assertInvolveWrappedProgrammeAllowsCashback,
  involveProgrammeForbidsCashback,
  programmeForbidsCashbackFor,
} from './cashback-allowed';
import {
  loadLinkedBrandNamesFrom,
  type LinkedBrandNames,
} from './customer-offer-names';
import { PostgresOfferCashbackAllowedAdapter } from './offer-cashback-allowed.postgres.adapter';
import {
  bootPgOfferSchema,
  describePgOfferRecorded,
  insertPgBrand,
  insertPgCashbackOffer,
  pgOfferRecordedServiceCalls,
  withBrokenPgTable,
} from './testing/postgres-offer-recording-kit';

const BRAND_SHOWN = '64b0a0000000000000000001';
const BRAND_SECOND = '64b0a0000000000000000002';
const BRAND_DISABLED = '64b0a0000000000000000003';
const BRAND_BLANK = '64b0a0000000000000000004';
const BRAND_NULL_DISABLED = '64b0a0000000000000000005';
const BRAND_UNLINKED = '64b0a0000000000000000006';
const BRAND_NO_NAME = '64b0a0000000000000000007';
const BRAND_UNKNOWN = '64b0a0000000000000000099';

function entries(names: LinkedBrandNames): [string, string][] {
  return [...names.entries()].sort((left, right) => {
    if (left[0] < right[0]) return -1;
    if (left[0] > right[0]) return 1;
    return 0;
  });
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return { ok: true, value: value === undefined ? null : value };
  } catch (error) {
    if (error instanceof HttpException) {
      return {
        ok: false,
        name: error.constructor.name,
        status: error.getStatus(),
        response: error.getResponse(),
      };
    }
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

describePgOfferRecorded(
  'offer cashback-allowed and brand-name reads PG19 recorded parity (#6463 Part 5)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let server: TestPostgres;
    let pool: Pool;
    let offersPort: PostgresOfferCashbackAllowedAdapter;
    let brandsPort: PostgresBrandNameLookupAdapter;

    const replay = pgOfferRecordedServiceCalls(
      `${__dirname}/../test-support/recorded/offer-cashback-allowed`,
    );

    beforeAll(async () => {
      ({ server, pool } = await bootPgOfferSchema(schema));
      offersPort = new PostgresOfferCashbackAllowedAdapter(pool, schema);
      brandsPort = new PostgresBrandNameLookupAdapter(pool);

      const offerSeeds: Array<Record<string, unknown>> = [
        { offer_id: 1001, source: 'involve', cashback_allowed: false },
        { offer_id: 1001, cashback_allowed: false },
        { offer_id: 1002, source: 'involve', cashback_allowed: true },
        { offer_id: 1003, source: 'involve' },
        { offer_id: 1004, source: 'involve', cashback_allowed: null },
        { offer_id: 1005, source: 'manual', cashback_allowed: false },
        { offer_id: 1005, source: 'optimise', cashback_allowed: false },
        { offer_id: 2001, source: 'involve', provider_offer_id: 1001 },
        { offer_id: 2001, provider_offer_id: 2001, cashback_allowed: true },
        {
          offer_id: 3001,
          source: 'involve',
          provider_offer_id: 4635,
          cashback_allowed: false,
        },
        {
          offer_id: 5002,
          source: 'involve',
          provider_offer_id: 9100,
          cashback_allowed: false,
        },
        {
          offer_id: 6001,
          source: 'involve',
          provider_offer_id: '6100',
          cashback_allowed: false,
        },
        { offer_id: 1732, source: 'involve', cashback_allowed: false },
        { offer_id: 1732, source: null, cashback_allowed: false },
        { offer_id: 777, source: 'accesstrade', cashback_allowed: false },
        { offer_id: 4648, source: 'involve', cashback_allowed: true },
        {
          offer_id: 5555,
          source: 'involve',
          provider_offer_id: 4648,
          cashback_allowed: false,
        },
        { offer_id: 3337, cashback_allowed: false },
        { offer_id: 7001, source: 'involve', provider_offer_id: '7100' },
        { offer_id: 7100, source: 'involve', cashback_allowed: false },
      ];
      for (const row of offerSeeds) {
        await insertPgCashbackOffer(pool, schema, row);
      }

      const brandSeeds: Array<Record<string, unknown>> = [
        {
          _id: BRAND_SHOWN,
          brand_name: '  Shopee Official  ',
          brand_slug: 'shopee-official',
        },
        {
          _id: BRAND_SECOND,
          brand_name: 'Lazada',
          brand_slug: 'lazada',
          disabled: false,
        },
        {
          _id: BRAND_DISABLED,
          brand_name: 'Hidden Shop',
          brand_slug: 'hidden-shop',
          disabled: true,
        },
        {
          _id: BRAND_BLANK,
          brand_name: '   ',
          brand_slug: 'blank-name',
          disabled: false,
        },
        {
          _id: BRAND_NULL_DISABLED,
          brand_name: 'Watsons',
          brand_slug: 'watsons',
          disabled: null,
        },
        {
          _id: BRAND_UNLINKED,
          brand_name: 'Not Linked',
          brand_slug: 'not-linked',
          disabled: false,
        },
        {
          _id: BRAND_NO_NAME,
          brand_slug: 'no-name',
        },
      ];
      for (const row of brandSeeds) {
        await insertPgBrand(pool, schema, row);
      }
    }, 60_000);

    afterAll(async () => {
      try {
        const orphans = replay.unreplayed();
        if (orphans.length > 0) {
          throw new Error(`No step replayed ${orphans.join(', ')}`);
        }
      } finally {
        await server?.stop();
      }
    });

    it('records the cashback answers and the brand names', async () => {
      const storeDownOffer = new PostgresOfferCashbackAllowedAdapter(
        pool,
        'missing_schema_does_not_exist',
      );

      await replay(
        '01-programme-missing',
        'assertInvolveProgrammeAllowsCashback:9999',
        () =>
          caught(() => assertInvolveProgrammeAllowsCashback(offersPort, 9999)),
      );
      await replay(
        '02-programme-flagged',
        'assertInvolveProgrammeAllowsCashback:1001',
        () =>
          caught(() => assertInvolveProgrammeAllowsCashback(offersPort, 1001)),
      );
      await replay(
        '03-programme-yes',
        'assertInvolveProgrammeAllowsCashback:1002',
        () =>
          caught(() => assertInvolveProgrammeAllowsCashback(offersPort, 1002)),
      );
      await replay(
        '04-programme-unanswered',
        'assertInvolveProgrammeAllowsCashback:1003',
        () =>
          caught(() => assertInvolveProgrammeAllowsCashback(offersPort, 1003)),
      );
      await replay(
        '05-programme-null',
        'assertInvolveProgrammeAllowsCashback:1004',
        () =>
          caught(() => assertInvolveProgrammeAllowsCashback(offersPort, 1004)),
      );
      await replay(
        '06-programme-other-networks',
        'assertInvolveProgrammeAllowsCashback:1005',
        () =>
          caught(() => assertInvolveProgrammeAllowsCashback(offersPort, 1005)),
      );
      await replay(
        '07-card-wraps-flagged-programme',
        'assertInvolveCardAllowsCashback:2001',
        () => caught(() => assertInvolveCardAllowsCashback(offersPort, 2001)),
      );
      await replay(
        '08-card-own-row-flagged',
        'assertInvolveCardAllowsCashback:3001',
        () => caught(() => assertInvolveCardAllowsCashback(offersPort, 3001)),
      );
      await replay(
        '09-wrapped-programme-forbids',
        'assertInvolveWrappedProgrammeAllowsCashback:9100',
        () =>
          caught(() =>
            assertInvolveWrappedProgrammeAllowsCashback(offersPort, 9100),
          ),
      );
      await replay(
        '10-programme-forbids-by-offer-id',
        'involveProgrammeForbidsCashback:1001',
        () => caught(() => involveProgrammeForbidsCashback(offersPort, 1001)),
      );
      await replay(
        '11-programme-forbids-by-provider-id',
        'involveProgrammeForbidsCashback:9100',
        () => caught(() => involveProgrammeForbidsCashback(offersPort, 9100)),
      );
      await replay(
        '12-text-provider-id-does-not-forbid',
        'involveProgrammeForbidsCashback:6100',
        () => caught(() => involveProgrammeForbidsCashback(offersPort, 6100)),
      );
      await replay(
        '13-forbids-for-involve',
        'programmeForbidsCashbackFor:involve:1732',
        () =>
          caught(() =>
            programmeForbidsCashbackFor(
              offersPort as unknown as Parameters<
                typeof programmeForbidsCashbackFor
              >[0],
              'involve',
              1732,
            ),
          ),
      );
      await replay(
        '14-forbids-for-accesstrade',
        'programmeForbidsCashbackFor:accesstrade:777',
        () =>
          caught(() =>
            programmeForbidsCashbackFor(
              offersPort as unknown as Parameters<
                typeof programmeForbidsCashbackFor
              >[0],
              'accesstrade',
              777,
            ),
          ),
      );
      await replay(
        '15-relinked-card-does-not-forbid-programme',
        'programmeForbidsCashbackFor:involve:4648',
        () =>
          caught(() =>
            programmeForbidsCashbackFor(
              offersPort as unknown as Parameters<
                typeof programmeForbidsCashbackFor
              >[0],
              'involve',
              4648,
            ),
          ),
      );
      await replay(
        '16-other-network-does-not-count',
        'programmeForbidsCashbackFor:optimise:1732',
        () =>
          caught(() =>
            programmeForbidsCashbackFor(
              offersPort as unknown as Parameters<
                typeof programmeForbidsCashbackFor
              >[0],
              'optimise',
              1732,
            ),
          ),
      );
      await replay(
        '17-invalid-id-reads-nothing',
        'programmeForbidsCashbackFor:involve:abc',
        () =>
          caught(() =>
            programmeForbidsCashbackFor(
              offersPort as unknown as Parameters<
                typeof programmeForbidsCashbackFor
              >[0],
              'involve',
              'abc',
            ),
          ),
      );
      await replay(
        '18-store-down-exists',
        'involveProgrammeForbidsCashback:store-down',
        () =>
          caught(() => involveProgrammeForbidsCashback(storeDownOffer, 1001)),
      );
      await replay('19-brand-names', 'loadLinkedBrandNames', () =>
        caught(async () =>
          entries(
            await loadLinkedBrandNamesFrom(brandsPort, [
              { brand_id: BRAND_SHOWN },
              { brand_id: BRAND_SECOND },
              { brand_id: BRAND_DISABLED },
              { brand_id: BRAND_BLANK },
              { brand_id: BRAND_NULL_DISABLED },
              { brand_id: BRAND_NO_NAME },
              { brand_id: 'not-an-id' },
              { brand_id: null },
              null,
            ]),
          ),
        ),
      );
      await replay(
        '20-brand-names-no-query',
        'loadLinkedBrandNames:empty',
        () =>
          caught(async () =>
            entries(await loadLinkedBrandNamesFrom(brandsPort, [{}])),
          ),
      );
      await replay(
        '21-brand-names-store-down',
        'loadLinkedBrandNames:store-down',
        () =>
          withBrokenPgTable(pool, schema, 'brands', () =>
            caught(async () =>
              entries(
                await loadLinkedBrandNamesFrom(brandsPort, [
                  { brand_id: BRAND_SHOWN },
                ]),
              ),
            ),
          ),
      );
      await replay(
        '22-brand-names-none-found',
        'loadLinkedBrandNames:unknown',
        () =>
          caught(async () =>
            entries(
              await loadLinkedBrandNamesFrom(brandsPort, [
                { brand_id: BRAND_UNKNOWN },
              ]),
            ),
          ),
      );
      await replay(
        '23-card-wraps-flagged-programme-stored-as-text',
        'assertInvolveCardAllowsCashback:7001',
        () => caught(() => assertInvolveCardAllowsCashback(offersPort, 7001)),
      );
      await replay(
        '24-card-allowed',
        'assertInvolveCardAllowsCashback:1002',
        () => caught(() => assertInvolveCardAllowsCashback(offersPort, 1002)),
      );
      await replay(
        '25-id-as-numeric-text-reads',
        'programmeForbidsCashbackFor:involve:text-1732',
        () =>
          caught(() =>
            programmeForbidsCashbackFor(
              offersPort as unknown as Parameters<
                typeof programmeForbidsCashbackFor
              >[0],
              'involve',
              ' 1732 ',
            ),
          ),
      );
      await replay(
        '26-legacy-row-counts-for-involve-only',
        'programmeForbidsCashbackFor:3337',
        async () => ({
          involve: await caught(() =>
            programmeForbidsCashbackFor(
              offersPort as unknown as Parameters<
                typeof programmeForbidsCashbackFor
              >[0],
              'involve',
              3337,
            ),
          ),
          manual: await caught(() =>
            programmeForbidsCashbackFor(
              offersPort as unknown as Parameters<
                typeof programmeForbidsCashbackFor
              >[0],
              'manual',
              3337,
            ),
          ),
        }),
      );
      await replay(
        '27-non-positive-and-fractional-ids-read-nothing',
        'programmeForbidsCashbackFor:0,-5,1.5',
        async () => ({
          zero: await caught(() =>
            programmeForbidsCashbackFor(
              offersPort as unknown as Parameters<
                typeof programmeForbidsCashbackFor
              >[0],
              'involve',
              0,
            ),
          ),
          negative: await caught(() =>
            programmeForbidsCashbackFor(
              offersPort as unknown as Parameters<
                typeof programmeForbidsCashbackFor
              >[0],
              'involve',
              -5,
            ),
          ),
          fractional: await caught(() =>
            programmeForbidsCashbackFor(
              offersPort as unknown as Parameters<
                typeof programmeForbidsCashbackFor
              >[0],
              'involve',
              1.5,
            ),
          ),
        }),
      );
    });
  },
);
