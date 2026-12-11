/**
 * READ-ONLY D5 click-log match for held untagged Involve orders (#3095 step
 * 2b, owner 20 Oct 2026; the Unclaimed list of #3108). It proposes and never
 * attaches. It runs through the read-only audit harness
 * (scripts/read-only-audit-cli.ts): a find-only facade, secondary reads,
 * maxTimeMS on every read, write flags refused, errors redacted.
 *
 * Input: --report=<path>, or --report=- for stdin. A CSV made from Involve's
 * conversion report: `conversion_id` and `click_time` columns (the click time
 * with an explicit offset, e.g. 2026-07-28T14:03:12+08:00), optional
 * `device`, `referrer` and `source` columns, and as many cells on every line
 * as in the header. Include the report's tagged orders (those that came with a
 * member tag): they check the report's clock against ours.
 *
 * Output: one JSON document. Its first line is the PostHog check a person
 * makes before any attach. Member ids are printed only on `matched` rows and
 * only when the clock check passed; otherwise every held order prints
 * `uncalibrated`, and `calibration.reason` says why. A match means the same
 * programme (offer_id): our Xtra click record does not name the shop. An
 * approver attaches a match only through the reviewed claim-attach
 * (POST /admin/money-operations/claim-attach/preview, then claim-attach),
 * which checks the order again.
 *
 * PDPA: a member id is printed only on a `matched` row, because the attach
 * needs it. A tagged order's member is never printed. No email, phone, name or
 * tracking link is read or printed.
 *
 * Usage:
 *   MONGO_URI='<read-only uri>' npm run review:unattributed-click-match -- --report=/path/to/report.csv
 */

import 'dotenv/config';
import { readFileSync } from 'node:fs';
import type { Pool } from 'pg';

import {
  calibrateClock,
  CALIBRATION_RULE,
  calibrationOrderOf,
  CLICK_MATCH_WINDOW_MS,
  type ClickReport,
  type ClickReportRow,
  type ClockReading,
  clockReadingOf,
  matchClick,
  memberClickQuery,
  NEARBY_CLICK_WINDOW_MS,
  orderQuery,
  parseClickReport,
  unattributedOrderEligibility,
  XTRA_CLICK_READ_LIMIT,
  xtraClickQuery,
} from '../src/involve/unattributed-click-match';
import {
  isPostgresScriptStore,
  openScriptPgPool,
  pgAsDate,
  pgAsNumber,
  pgReadOnlyCursor,
  pgScriptTable,
  redactPostgresSecrets,
} from './pg-script-pool';
import {
  ReadOnlyAuditUsageError,
  parseReadOnlyAuditArgs,
  runReadOnlyAuditCli,
  type ReadOnlyAuditDb,
} from './read-only-audit-cli';

const ORDER_REF_FIELDS = [
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'adv_sub5',
] as const;

const BEFORE_ANY_ATTACH =
  "Before any attach, a person checks PostHog for the proposed member: cashback_activation_started with source_section shop_detail_xtra and the order's offer_id, at the partner click time and on the same device as the partner row. This script cannot read PostHog. Without that check, or if the event is missing, do not attach.";

const SAME_PROGRAMME =
  'A match means the same programme (offer_id). Our Xtra click record does not name the shop.';

const GAP_DEFINITION =
  'our click record minus the partner click time, in seconds';

const REPORT_REQUIRED =
  '--report=<path to the CSV, or - for stdin> is required.';

type HeldOrder = {
  row: ClickReportRow;
  offer_id: number;
  partner_status: string;
  order_refs: string[];
};

function orderRefsOf(row: Record<string, unknown>): string[] {
  return ORDER_REF_FIELDS.flatMap((field) =>
    typeof row[field] === 'string' && row[field] !== ''
      ? [row[field] as string]
      : [],
  );
}

function evidenceOf(order: HeldOrder): Record<string, unknown> {
  const { conversion_id, click_at, ...partner } = order.row;
  return {
    conversion_id,
    offer_id: order.offer_id,
    partner_status: order.partner_status,
    order_refs: order.order_refs,
    click_time: click_at.toISOString(),
    ...partner,
  };
}

/**
 * Reads each report order, checks the report's clock on its tagged orders,
 * then matches each held order against the Xtra click records of its
 * programme. Exported so a test can drive it with a fake read-only database.
 */
export async function runUnattributedClickMatch(
  db: ReadOnlyAuditDb,
  report: ClickReport,
): Promise<Record<string, unknown>> {
  const conversions = db.collection('conversions');
  const deeplinks = db.collection('deeplinks');

  const results: Record<string, unknown>[] = [];
  const heldByOffer = new Map<number, HeldOrder[]>();
  const readings: ClockReading[] = [];
  let taggedOrders = 0;

  for (const row of report.rows) {
    const orderRead = orderQuery(row.conversion_id);
    const stored = await conversions
      .find(orderRead.filter, orderRead.projection, { limit: orderRead.limit })
      .toArray();
    const eligibility = unattributedOrderEligibility(stored);
    if (eligibility.eligible === true) {
      const list = heldByOffer.get(eligibility.offer_id) ?? [];
      list.push({
        row,
        offer_id: eligibility.offer_id,
        partner_status: eligibility.partner_status,
        order_refs: orderRefsOf(stored[0]),
      });
      heldByOffer.set(eligibility.offer_id, list);
      continue;
    }
    results.push({
      conversion_id: row.conversion_id,
      outcome: 'not_eligible',
      reason: eligibility.reason,
      ...(eligibility.partner_status
        ? { partner_status: eligibility.partner_status }
        : {}),
    });
    // A tagged order checks the clock. Its member is never printed.
    const tagged = calibrationOrderOf(stored);
    if (tagged === null) continue;
    taggedOrders += 1;
    const memberRead = memberClickQuery(tagged, row.click_at);
    const memberClicks = await deeplinks
      .find(memberRead.filter, memberRead.projection, {
        limit: memberRead.limit,
      })
      .toArray();
    readings.push(clockReadingOf(row.click_at, tagged, memberClicks));
  }

  const calibration = calibrateClock(taggedOrders, readings);

  for (const [offerId, orders] of heldByOffer) {
    if (calibration.calibrated === false) {
      // No click read and no member id until the clock check passes.
      for (const order of orders) {
        results.push({ ...evidenceOf(order), outcome: 'uncalibrated' });
      }
      continue;
    }
    const clickRead = xtraClickQuery(
      offerId,
      orders.map((order) => order.row.click_at),
    );
    const clicks = await deeplinks
      .find(clickRead.filter, clickRead.projection, { limit: clickRead.limit })
      .toArray();
    const overLimit = clicks.length > XTRA_CLICK_READ_LIMIT;
    for (const order of orders) {
      results.push(
        overLimit
          ? {
              ...evidenceOf(order),
              outcome: 'refused',
              reason: 'too_many_click_records',
            }
          : {
              ...evidenceOf(order),
              ...matchClick(order.row.click_at, offerId, clicks),
            },
      );
    }
  }

  results.sort((left, right) =>
    String(left.conversion_id).localeCompare(String(right.conversion_id)),
  );
  const summary = results.reduce<Record<string, number>>((acc, result) => {
    const key =
      result.reason === undefined
        ? String(result.outcome)
        : `${String(result.outcome)}:${String(result.reason)}`;
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});

  return {
    before_any_attach: BEFORE_ANY_ATTACH,
    same_programme: SAME_PROGRAMME,
    match_window_seconds: CLICK_MATCH_WINDOW_MS / 1000,
    nearby_window_seconds: NEARBY_CLICK_WINDOW_MS / 1000,
    calibration: {
      rule: CALIBRATION_RULE,
      gap: GAP_DEFINITION,
      ...calibration,
    },
    report_rows: report.rows.length,
    refused_lines: report.refused,
    summary,
    results,
    note: 'READ ONLY: nothing was attached. Attach a matched order only through the reviewed claim-attach, after the PostHog check above. Never attach an ambiguous, no_click, uncalibrated or refused order.',
  };
}

const USAGE = `Usage: MONGO_URI='<read-only uri>' npm run review:unattributed-click-match -- --report=<path, or - for stdin>

Read-only D5 click-log match (#3095 step 2b, #3108). For each held untagged
Involve order in the report it prints matched (one member id), ambiguous (a
count), no_click, uncalibrated, refused or not_eligible with the reason.
Member ids are printed only when the report's tagged orders agree with our
clock. Never writes.

The CSV needs conversion_id and click_time columns (an explicit offset on
every click time), may add device, referrer and source columns, and should
carry the report's tagged orders too. Requires MONGO_URI (use a read-only
user). Exit codes: 0 ok, 1 runtime error, 2 usage/config.`;

export function createUnattributedClickMatchPostgresDb(
  pool: Pool,
  schema?: string,
): ReadOnlyAuditDb {
  const conversionsTable = pgScriptTable('conversions', schema);
  const deeplinksTable = pgScriptTable('deeplinks', schema);

  function mapConversionRow(row: Record<string, unknown>) {
    return {
      source: row.source,
      conversion_status: row.conversion_status,
      flag_reason: row.flag_reason,
      user_id: row.user_id,
      aff_sub1: row.aff_sub1,
      attribution_source: row.attribution_source,
      offer_id: pgAsNumber(row.offer_id) ?? row.offer_id,
      offer_name: row.offer_name,
      payout: pgAsNumber(row.payout) ?? row.payout,
      sale_amount: pgAsNumber(row.sale_amount) ?? row.sale_amount,
      add_point: row.add_point,
      ingest_fx_pending: row.ingest_fx_pending,
      legacy_point_payout_key: row.legacy_point_payout_key,
      legacy_point_reconciled_at: pgAsDate(row.legacy_point_reconciled_at),
      quest_payout_key: row.quest_payout_key,
      referral_bonus_payout_key: row.referral_bonus_payout_key,
      raw: row.raw,
      adv_sub1: row.adv_sub1,
      adv_sub2: row.adv_sub2,
      adv_sub3: row.adv_sub3,
      adv_sub4: row.adv_sub4,
      adv_sub5: row.adv_sub5,
    };
  }

  function mapDeeplinkRow(row: Record<string, unknown>) {
    let clickDate: Date[] = [];
    if (Array.isArray(row.click_date)) {
      clickDate = row.click_date
        .map((v) => pgAsDate(v))
        .filter((d): d is Date => d !== null);
    } else if (row.click_date_scalar) {
      const d = pgAsDate(row.click_date_scalar);
      if (d) clickDate = [d];
    }
    return {
      user_id: row.user_id,
      offer_id: pgAsNumber(row.offer_id) ?? row.offer_id,
      source: row.source,
      click_date: clickDate,
    };
  }

  return {
    collection(name: string) {
      return {
        find(
          filter: Record<string, unknown>,
          _projection?: Record<string, 0 | 1>,
          options?: { limit?: number },
        ) {
          return pgReadOnlyCursor(async () => {
            const limit = options?.limit ?? 1000;
            if (name === 'conversions') {
              const conversionId = Number(filter.conversion_id);
              const { rows } = await pool.query<Record<string, unknown>>(
                `SELECT source, conversion_status, flag_reason, user_id, aff_sub1,
                        attribution_source, offer_id, offer_name, payout, sale_amount,
                        add_point, ingest_fx_pending, legacy_point_payout_key,
                        legacy_point_reconciled_at, quest_payout_key,
                        referral_bonus_payout_key, raw, adv_sub1, adv_sub2,
                        adv_sub3, adv_sub4, adv_sub5
                 FROM ${conversionsTable}
                 WHERE conversion_id = $1
                 LIMIT $2`,
                [conversionId, limit],
              );
              return rows.map(mapConversionRow);
            }
            if (name === 'deeplinks') {
              const offerId = Number(filter.offer_id);
              const elemMatch = (
                filter.click_date as {
                  $elemMatch?: { $gte?: Date; $lte?: Date };
                }
              )?.$elemMatch;
              const minAt = elemMatch?.$gte ?? new Date(0);
              const maxAt = elemMatch?.$lte ?? new Date(8640000000000000);
              if (typeof filter.source === 'string') {
                const { rows } = await pool.query<Record<string, unknown>>(
                  `SELECT user_id, offer_id, source, click_date, click_date_scalar
                   FROM ${deeplinksTable}
                   WHERE source = $1
                     AND offer_id = $2
                     AND COALESCE(offer_id_kind, 'number') = 'number'
                     AND (
                       EXISTS (
                         SELECT 1 FROM unnest(COALESCE(click_date, ARRAY[]::timestamptz[])) AS t
                         WHERE t >= $3 AND t <= $4
                       )
                       OR (
                         click_date_kind = 'date'
                         AND click_date_scalar::timestamptz >= $3
                         AND click_date_scalar::timestamptz <= $4
                       )
                     )
                   LIMIT $5`,
                  [filter.source, offerId, minAt, maxAt, limit],
                );
                return rows.map(mapDeeplinkRow);
              }
              const sources = (
                (filter.source as { $in?: unknown[] } | undefined)?.$in ?? []
              ).map(String);
              const userId = String(filter.user_id ?? '');
              const { rows } = await pool.query<Record<string, unknown>>(
                `SELECT user_id, offer_id, source, click_date, click_date_scalar
                 FROM ${deeplinksTable}
                 WHERE user_id = $1
                   AND offer_id = $2
                   AND COALESCE(offer_id_kind, 'number') = 'number'
                   AND source = ANY($3::text[])
                   AND (
                     EXISTS (
                       SELECT 1 FROM unnest(COALESCE(click_date, ARRAY[]::timestamptz[])) AS t
                       WHERE t >= $4 AND t <= $5
                     )
                     OR (
                       click_date_kind = 'date'
                       AND click_date_scalar::timestamptz >= $4
                       AND click_date_scalar::timestamptz <= $5
                     )
                   )
                 LIMIT $6`,
                [userId, offerId, sources, minAt, maxAt, limit],
              );
              return rows.map(mapDeeplinkRow);
            }
            throw new Error(
              `Unsupported Postgres unattributed-click collection: "${name}"`,
            );
          });
        },
        async countDocuments() {
          throw new Error(
            'countDocuments is not supported in unattributed-click match PG DB',
          );
        },
      };
    },
  };
}

export async function runUnattributedClickMatchPostgres(
  pool: Pool,
  report: ClickReport,
  schema?: string,
) {
  return runUnattributedClickMatch(
    createUnattributedClickMatchPostgresDb(pool, schema),
    report,
  );
}

export async function runUnattributedClickMatchCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  let report: ClickReport | undefined;
  const validateReport = (
    parsed: ReturnType<typeof parseReadOnlyAuditArgs>,
  ) => {
    const paths = parsed.values.report ?? [];
    if (paths.length !== 1 || paths[0].trim() === '') {
      throw new ReadOnlyAuditUsageError(REPORT_REQUIRED);
    }
    const path = paths[0].trim();
    report = parseClickReport(readFileSync(path === '-' ? 0 : path, 'utf8'));
  };

  let usePostgres = false;
  try {
    usePostgres = isPostgresScriptStore(env);
  } catch (error) {
    console.error(
      redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        env.POSTGRES_URL,
      ),
    );
    return 2;
  }

  if (!usePostgres) {
    let code = 0;
    const prevExit = process.exitCode;
    await runReadOnlyAuditCli({
      name: 'match-unattributed-clicks',
      argv: [...argv],
      usage: USAGE,
      valueOptions: ['report'],
      validate: validateReport,
      run: async (db) =>
        JSON.stringify(await runUnattributedClickMatch(db, report), null, 2),
    });
    if (typeof process.exitCode === 'number') code = process.exitCode;
    process.exitCode = prevExit;
    return code;
  }

  let parsed: ReturnType<typeof parseReadOnlyAuditArgs>;
  try {
    parsed = parseReadOnlyAuditArgs(argv, ['report']);
    if (!parsed.help) validateReport(parsed);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  if (parsed.help) {
    console.log(USAGE);
    return 0;
  }

  let opened: ReturnType<typeof openScriptPgPool>;
  try {
    opened = openScriptPgPool(env);
  } catch (error) {
    console.error(
      redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        env.POSTGRES_URL,
      ),
    );
    return 2;
  }
  console.error(
    `match-unattributed-clicks: target ${opened.target.label} (read-only)`,
  );
  try {
    const result = await runUnattributedClickMatchPostgres(
      opened.pool,
      report!,
    );
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (error) {
    console.error(
      `match-unattributed-clicks failed: ${redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        opened.url,
      )}`,
    );
    return 1;
  } finally {
    await opened.pool.end().catch(() => undefined);
  }
}

if (require.main === module) {
  void runUnattributedClickMatchCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
