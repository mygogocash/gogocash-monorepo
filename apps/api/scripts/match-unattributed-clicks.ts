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

import {
  calibrateClock,
  CALIBRATION_RULE,
  calibrationOrderOf,
  CLICK_MATCH_WINDOW_MS,
  type ClickReport,
  type ClickReportRow,
  matchClick,
  memberClickQuery,
  NEARBY_CLICK_WINDOW_MS,
  nearestClickGap,
  orderQuery,
  parseClickReport,
  unattributedOrderEligibility,
  XTRA_CLICK_READ_LIMIT,
  xtraClickQuery,
} from '../src/involve/unattributed-click-match';
import {
  ReadOnlyAuditUsageError,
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
  'Before any attach, a person checks PostHog for the proposed member: cashback_activation_started with source_section shop_detail_xtra and this programme offer_id, then affiliate_link_opened (inventory_kind xtra_shop; shop_id names the shop), at the partner click time and on the same device as the partner row. This script cannot read PostHog. Without that check, do not attach.';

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
  const gaps: number[] = [];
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
    const gap = nearestClickGap(row.click_at, tagged, memberClicks);
    if (gap !== null) gaps.push(gap);
  }

  const calibration = calibrateClock(taggedOrders, gaps);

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

if (require.main === module) {
  let report: ClickReport | undefined;
  void runReadOnlyAuditCli({
    name: 'match-unattributed-clicks',
    argv: process.argv.slice(2),
    usage: USAGE,
    valueOptions: ['report'],
    // The report is read and checked before any connection is opened.
    validate: (parsed) => {
      const paths = parsed.values.report ?? [];
      if (paths.length !== 1 || paths[0].trim() === '') {
        throw new ReadOnlyAuditUsageError(REPORT_REQUIRED);
      }
      const path = paths[0].trim();
      report = parseClickReport(readFileSync(path === '-' ? 0 : path, 'utf8'));
    },
    run: async (db) =>
      JSON.stringify(await runUnattributedClickMatch(db, report), null, 2),
  });
}
