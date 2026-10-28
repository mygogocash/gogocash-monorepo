/**
 * READ-ONLY D5 click-log match for held untagged Involve orders (#3095 step
 * 2b, owner 20 Oct 2026; the Unclaimed list of #3108). It proposes and never
 * attaches: there is no --apply and no write call.
 *
 * Input: --report=<path>, or --report=- for stdin. A CSV made from Involve's
 * conversion report with a `conversion_id` and a `click_time` column; the
 * click time carries an explicit offset, e.g. 2026-07-28T14:03:12+08:00.
 *
 * Output: one JSON document. A `matched` row names the one member whose Xtra
 * click on that shop fell within two minutes of the partner's click time. An
 * approver attaches it only through the reviewed claim-attach
 * (POST /admin/money-operations/claim-attach/preview, then claim-attach),
 * which checks the order again. `ambiguous` and `no_click` rows stay on the
 * Unclaimed list, and the member can still file a missing-order claim.
 *
 * PDPA: a member id is printed only on a `matched` row, because the attach
 * needs it. No email, phone or name is read or printed.
 *
 * Usage:
 *   MONGO_URI='<read-only uri>' npm run review:unattributed-click-match -- --report=/path/to/report.csv
 */

import 'dotenv/config';
import { readFileSync } from 'node:fs';
import mongoose from 'mongoose';

import { XTRA_CLICK_SOURCE } from '../src/involve/schemas/deeplink.schema';
import {
  CLICK_MATCH_WINDOW_MS,
  matchClick,
  parseClickReport,
  unattributedOrderEligibility,
} from '../src/involve/unattributed-click-match';

const ORDER_REF_FIELDS = [
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'adv_sub5',
] as const;

type Eligible = {
  conversion_id: string;
  click_at: Date;
  offer_id: number;
  partner_status: string;
  order_refs: string[];
};

function reportArgument(): string {
  const flag = process.argv.find((value) => value.startsWith('--report='));
  return flag ? flag.slice('--report='.length).trim() : '';
}

async function main(): Promise<void> {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is required.');
    process.exit(2);
  }
  const report = reportArgument();
  if (!report) {
    console.error('--report=<path to the CSV, or - for stdin> is required.');
    process.exit(2);
  }
  const { rows, refused } = parseClickReport(
    readFileSync(report === '-' ? 0 : report, 'utf8'),
  );

  await mongoose.connect(uri);
  try {
    const db = mongoose.connection.db;
    const conversions = db.collection('conversions');
    const deeplinks = db.collection('deeplinks');

    const results: Record<string, unknown>[] = [];
    const byOffer = new Map<number, Eligible[]>();
    for (const row of rows) {
      const stored = (await conversions
        .find(
          { conversion_id: Number(row.conversion_id) },
          {
            projection: {
              source: 1,
              conversion_status: 1,
              flag_reason: 1,
              user_id: 1,
              aff_sub1: 1,
              attribution_source: 1,
              offer_id: 1,
              'raw.original_conversion_status': 1,
              adv_sub1: 1,
              adv_sub2: 1,
              adv_sub3: 1,
              adv_sub4: 1,
              adv_sub5: 1,
            },
          },
        )
        .limit(2)
        .toArray()) as unknown as Record<string, unknown>[];
      const eligibility = unattributedOrderEligibility(stored);
      if (eligibility.eligible === false) {
        results.push({
          conversion_id: row.conversion_id,
          outcome: 'not_eligible',
          reason: eligibility.reason,
          ...(eligibility.partner_status
            ? { partner_status: eligibility.partner_status }
            : {}),
        });
        continue;
      }
      const orderRefs = ORDER_REF_FIELDS.flatMap((field) =>
        typeof stored[0][field] === 'string' && stored[0][field] !== ''
          ? [stored[0][field] as string]
          : [],
      );
      const list = byOffer.get(eligibility.offer_id) ?? [];
      list.push({
        conversion_id: row.conversion_id,
        click_at: row.click_at,
        offer_id: eligibility.offer_id,
        partner_status: eligibility.partner_status,
        order_refs: orderRefs,
      });
      byOffer.set(eligibility.offer_id, list);
    }

    // One read per shop over the report's window, then a match per order.
    for (const [offerId, items] of byOffer) {
      const times = items.map((item) => item.click_at.getTime());
      const from = new Date(Math.min(...times) - CLICK_MATCH_WINDOW_MS);
      const to = new Date(Math.max(...times) + CLICK_MATCH_WINDOW_MS);
      const clicks = (await deeplinks
        .find(
          {
            source: XTRA_CLICK_SOURCE,
            offer_id: offerId,
            click_date: { $elemMatch: { $gte: from, $lte: to } },
          },
          { projection: { _id: 0, user_id: 1, click_date: 1 } },
        )
        .toArray()) as unknown as {
        user_id?: unknown;
        click_date?: unknown;
      }[];
      for (const item of items) {
        results.push({
          conversion_id: item.conversion_id,
          offer_id: item.offer_id,
          partner_status: item.partner_status,
          order_refs: item.order_refs,
          click_time: item.click_at.toISOString(),
          ...matchClick(item.click_at, clicks),
        });
      }
    }

    results.sort((left, right) =>
      String(left.conversion_id).localeCompare(String(right.conversion_id)),
    );
    const summary = results.reduce<Record<string, number>>((acc, result) => {
      const key =
        result.outcome === 'not_eligible'
          ? `not_eligible:${String(result.reason)}`
          : String(result.outcome);
      acc[key] = (acc[key] ?? 0) + 1;
      return acc;
    }, {});

    console.log(
      JSON.stringify(
        {
          window_seconds: CLICK_MATCH_WINDOW_MS / 1000,
          report_rows: rows.length,
          refused_lines: refused,
          summary,
          results,
          note: 'READ ONLY: nothing was attached. Attach a matched order only through the reviewed claim-attach after checking it. Never attach an ambiguous or no_click order.',
        },
        null,
        2,
      ),
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
