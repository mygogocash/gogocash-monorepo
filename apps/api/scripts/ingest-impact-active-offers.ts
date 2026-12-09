/**
 * Ingest Impact My Brands Active contracts as `source=impact` Offers.
 *
 * The export's path is the one required argument: any file the portal
 * produces, not one fixed date. Columns are read by header name, and a file
 * that lacks a required column stops the run with a message naming it (see
 * impact-offer-seed.ts). A programme's currency comes from the file's currency
 * column when it has one; USD is only the stated fallback, and the summary
 * lists every row that would use it.
 *
 * Default is dry-run / seed-write. Mongo writes require `--apply --confirm`
 * and `MONGO_URI`. New rows are `pending_review` + `disabled: true` so they
 * cannot mint or appear on the customer catalogue until an admin Live toggle.
 * Re-runs never overwrite status, disabled, a rate, or an existing tracking_link.
 *
 * #3112: each row stores the partner's percent as the partner's terms
 * (`commissions`) and a member rate (`commission_store`) of the low end of
 * the first percent the payout text states, x (1 - Fee Structure system fee),
 * cut to 2 decimals. A payout whose later percent is lower, or that states a
 * non-zero fixed amount before its first percent, seeds no member rate (see
 * impact-offer-seed.ts). The dry run and --write-seed read no database and
 * use the 30% default fee; --apply reads Fee Structure first and logs the fee
 * it used.
 *
 * The dry run reads no database, so it needs no MONGO_URI. Use an absolute
 * path: a relative one resolves from the current directory, and `npm -w`
 * runs this script in apps/api.
 *
 *   npm run ingest:impact-active:dry -w gogocash-api -- /abs/path/export.csv
 *   npm run ingest:impact-active -w gogocash-api -- --write-seed /abs/path/export.csv
 *   MONGO_URI='…' npm run ingest:impact-active:apply -w gogocash-api -- /abs/path/export.csv
 *
 * `--write-seed` writes `<export name>.seed.json` next to the export.
 */

import 'dotenv/config';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import mongoose, { Model } from 'mongoose';
import type { Pool } from 'pg';

import {
  IMPACT_FALLBACK_CURRENCY,
  impactSeedsAtStoredFee,
  impactSeedUpsert,
  parseImpactIngestCliOptions,
  planImpactIntake,
  seedPathFor,
  type ImpactOfferSeedDoc,
} from '../src/impact/impact-offer-seed';
import { DEFAULT_SYSTEM_FEE_PERCENT } from '../src/offer/member-rate-rule';
import { Offer, OfferSchema } from '../src/offer/schemas/offer.schema';
import { FeeRate, FeeRateSchema } from '../src/withdraw/schemas/feeRate.schema';
import {
  isPostgresScriptStore,
  openScriptPgPool,
  pgAsNumber,
  pgNewHexId,
  pgScriptTable,
  redactPostgresSecrets,
} from './pg-script-pool';

function readExport(csvPath: string): string {
  try {
    return readFileSync(csvPath, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? 'unknown error';
    throw new Error(
      `Cannot read the export at ${csvPath} (${code}). Pass its absolute path: a relative path resolves from the current directory, and npm -w runs this script in apps/api.`,
    );
  }
}

async function applySeeds(
  OfferModel: Model<Offer>,
  offers: ImpactOfferSeedDoc[],
): Promise<{ inserted: number; existing: number }> {
  let inserted = 0;
  let existing = 0;
  for (const offer of offers) {
    const { filter, update } = impactSeedUpsert(offer, new Date());
    const result = await OfferModel.updateOne(filter, update, { upsert: true });
    if (result.upsertedCount && result.upsertedCount > 0) {
      inserted += 1;
    } else {
      existing += 1;
    }
  }
  return { inserted, existing };
}

export async function applyImpactSeedsPostgres(
  pool: Pool,
  csvText: string,
  now: Date = new Date(),
  schema?: string,
): Promise<{
  feePercent: number;
  storedSystemFee: number | null;
  inserted: number;
  existing: number;
}> {
  const feeRatesTable = pgScriptTable('fee_rates', schema);
  const offersTable = pgScriptTable('offers', schema);

  const { rows: feeRows } = await pool.query<{ system: unknown }>(
    `SELECT system FROM ${feeRatesTable} ORDER BY row_id ASC LIMIT 1`,
  );
  const feeDoc = feeRows[0] ?? null;
  const storedSystemFee = feeDoc ? pgAsNumber(feeDoc.system) : null;
  const { feePercent, offers } = impactSeedsAtStoredFee(
    csvText,
    storedSystemFee !== null ? { system: storedSystemFee } : null,
  );

  let inserted = 0;
  let existing = 0;
  for (const offer of offers) {
    const { update } = impactSeedUpsert(offer, now);
    const onInsert = update.$setOnInsert;
    const onUpdate = update.$set;
    const id = pgNewHexId();
    const { rows } = await pool.query<{ inserted: boolean }>(
      `INSERT INTO ${offersTable} AS target (
         id, offer_id, offer_id_kind, merchant_id, offer_name,
         source, source_kind, provider_external_id,
         sync_mode, partner_last_synced_at, partner_last_sync_state,
         partner_last_sync_error, affiliate_network_id,
         status, disabled, partner_availability, cashback_allowed,
         tracking_link, preview_url, merchant_domains, categories,
         allows_deep_linking, currency, partner_display_name,
         commissions, commission_store, commission_store_kind,
         stored_null_keys, created_at, updated_at
       )
       VALUES (
         $1, $2, 'number', $3, $4,
         'impact', 'string', $5,
         $6, $7, $8,
         $9, $10,
         $11, $12, $13, $14,
         $15, $16, $17::text[], $18,
         $19, $20, $21,
         $22::jsonb, $23, $24,
         ARRAY['cashback_allowed', 'partner_last_sync_error']::text[], $25, $25
       )
       ON CONFLICT (source, offer_id) DO UPDATE SET
         sync_mode = EXCLUDED.sync_mode,
         partner_last_synced_at = EXCLUDED.partner_last_synced_at,
         partner_last_sync_state = EXCLUDED.partner_last_sync_state,
         partner_last_sync_error = EXCLUDED.partner_last_sync_error,
         affiliate_network_id = EXCLUDED.affiliate_network_id,
         stored_null_keys = NULLIF(
           ARRAY(
             SELECT DISTINCT k
             FROM unnest(
               ARRAY(
                 SELECT k
                 FROM unnest(COALESCE(target.stored_null_keys, '{}'::text[])) AS k
                 WHERE k NOT IN (
                   'sync_mode',
                   'partner_last_synced_at',
                   'partner_last_sync_state',
                   'affiliate_network_id',
                   'updatedAt',
                   'updated_at',
                   'partner_last_sync_error'
                 )
               )
               || ARRAY['partner_last_sync_error']::text[]
             ) AS k
           ),
           '{}'::text[]
         ),
         updated_at = EXCLUDED.updated_at
       RETURNING (xmax = 0) AS inserted`,
      [
        id,
        onInsert.offer_id,
        onInsert.merchant_id,
        onInsert.offer_name,
        onInsert.provider_external_id,
        onUpdate.sync_mode,
        onUpdate.partner_last_synced_at,
        onUpdate.partner_last_sync_state,
        onUpdate.partner_last_sync_error,
        onUpdate.affiliate_network_id,
        onInsert.status,
        onInsert.disabled,
        onInsert.partner_availability,
        onInsert.cashback_allowed,
        onInsert.tracking_link,
        onInsert.preview_url ?? null,
        onInsert.merchant_domains ?? null,
        onInsert.categories ?? null,
        onInsert.allows_deep_linking ?? null,
        onInsert.currency ?? null,
        onInsert.partner_display_name ?? null,
        onInsert.commissions ? JSON.stringify(onInsert.commissions) : null,
        onInsert.commission_store ?? null,
        onInsert.commission_store != null ? 'number' : null,
        now,
      ],
    );
    if (rows[0]?.inserted) {
      inserted += 1;
    } else {
      existing += 1;
    }
  }
  return { feePercent, storedSystemFee, inserted, existing };
}

async function main(): Promise<void> {
  const opts = parseImpactIngestCliOptions(process.argv.slice(2));
  const csvPath = resolve(opts.file);
  const csvText = readExport(csvPath);
  const plan = planImpactIntake(csvText, DEFAULT_SYSTEM_FEE_PERCENT);
  if (plan.rows.length === 0) {
    throw new Error(`${csvPath} has a header but no data rows.`);
  }

  const offers: ImpactOfferSeedDoc[] = [];
  const skippedReasons: Record<string, number> = {};
  const fallbackRows: {
    row: number;
    programId: string;
    programName: string;
  }[] = [];
  for (const { row, programId, programName, decision } of plan.rows) {
    if (decision.kind !== 'candidate') {
      skippedReasons[decision.reason] =
        (skippedReasons[decision.reason] ?? 0) + 1;
      continue;
    }
    offers.push(decision.offer);
    if (decision.currencySource === 'fallback') {
      fallbackRows.push({ row, programId, programName });
    }
  }

  console.log(
    JSON.stringify(
      {
        csv: csvPath,
        rowCount: plan.rows.length,
        offerCount: offers.length,
        skippedCount: plan.rows.length - offers.length,
        skippedReasons,
        sample: offers[0] ?? null,
        columns: { found: plan.headers },
        currency: {
          column: plan.currencyColumn,
          fallback: IMPACT_FALLBACK_CURRENCY,
          note:
            plan.currencyColumn === null
              ? `no currency column in this file: every row to be written uses the ${IMPACT_FALLBACK_CURRENCY} fallback`
              : `a row with a blank currency cell uses the ${IMPACT_FALLBACK_CURRENCY} fallback`,
          fallbackRowCount: fallbackRows.length,
          ...(plan.currencyColumn === null ? {} : { fallbackRows }),
        },
        memberRate: {
          rule: 'low end of the first percent x (1 - fee), cut to 2 decimals; none when a later percent is lower or a fixed amount comes first (#3112)',
          feePercent: DEFAULT_SYSTEM_FEE_PERCENT,
          feeSource:
            'preview at the 30% default: this summary reads no database. --apply reads Fee Structure and logs the fee it uses before writing',
        },
        liveGate: {
          status: 'pending_review',
          disabled: true,
          note: 'Admin approve + Live toggle required before customer mint',
        },
      },
      null,
      2,
    ),
  );

  if (opts.writeSeed) {
    const seedPath = seedPathFor(csvPath);
    writeFileSync(seedPath, `${JSON.stringify(offers, null, 2)}\n`);
    console.error(`[ingest-impact-active] wrote seed ${seedPath}`);
  }

  if (!opts.apply) {
    console.error(
      '[ingest-impact-active] dry-run — no DB writes. Re-run with --apply --confirm after review.',
    );
    return;
  }

  if (!opts.confirm) {
    console.error('Refusing --apply without --confirm');
    process.exit(1);
  }

  if (isPostgresScriptStore(process.env)) {
    const opened = openScriptPgPool(process.env);
    try {
      const result = await applyImpactSeedsPostgres(opened.pool, csvText);
      console.error(
        `[ingest-impact-active] member rate fee ${result.feePercent}% (Fee Structure system: ${String(result.storedSystemFee)}) target=${opened.target.label}`,
      );
      console.error(
        `[ingest-impact-active] apply inserted=${result.inserted} existing=${result.existing}`,
      );
      return;
    } finally {
      await opened.pool.end().catch(() => undefined);
    }
  }

  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    process.exit(1);
  }

  await mongoose.connect(mongoUri);
  const OfferModel = (mongoose.models[Offer.name] ??
    mongoose.model(Offer.name, OfferSchema)) as Model<Offer>;
  const FeeRateModel = (mongoose.models[FeeRate.name] ??
    mongoose.model(FeeRate.name, FeeRateSchema)) as Model<FeeRate>;
  try {
    // #3112: the member rate uses Fee Structure's system fee, as payouts do.
    // Read-only; the 30% default applies when no usable fee is stored.
    const fee = (await FeeRateModel.findOne().select('system').lean()) as {
      system?: unknown;
    } | null;
    const { feePercent, offers: seedsAtFee } = impactSeedsAtStoredFee(
      csvText,
      fee,
    );
    console.error(
      `[ingest-impact-active] member rate fee ${feePercent}% (Fee Structure system: ${String(fee?.system)})`,
    );
    const result = await applySeeds(OfferModel, seedsAtFee);
    console.error(
      `[ingest-impact-active] apply inserted=${result.inserted} existing=${result.existing}`,
    );
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        process.env.POSTGRES_URL,
      ),
    );
    process.exit(1);
  });
}
