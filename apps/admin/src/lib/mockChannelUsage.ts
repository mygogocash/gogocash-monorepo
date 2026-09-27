/**
 * Mock-mode body for `GET /admin/channel-usage` (see `channelUsageApi.ts`).
 *
 * Mock mode only: the numbers are fixtures, and this file is never on the real
 * API path. The fixture deliberately exercises the card's honest states: the
 * current month has a LINE snapshot and an overage-only estimate (plan fee not
 * set), and older months have no snapshot, so they read "not connected" with no
 * cost, exactly as months before the daily snapshot was enabled would.
 */

const MAX_MONTHS = 12;
const DEFAULT_MONTHS = 6;
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

type MockResult = { status: number; body: unknown };

function bangkokMonthKeys(count: number, now: Date): string[] {
  const bangkok = new Date(now.getTime() + BANGKOK_OFFSET_MS);
  const keys: string[] = [];
  for (let back = 0; back < count; back += 1) {
    const at = new Date(
      Date.UTC(bangkok.getUTCFullYear(), bangkok.getUTCMonth() - back, 1),
    );
    keys.push(
      `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}`,
    );
  }
  return keys;
}

export function mockChannelUsageResponse(
  searchParams: URLSearchParams,
  now: Date = new Date(),
): MockResult {
  const raw = searchParams.get("months");
  const months = raw === null ? DEFAULT_MONTHS : Number(raw);
  if (!Number.isInteger(months) || months < 1 || months > MAX_MONTHS) {
    return {
      status: 400,
      body: {
        statusCode: 400,
        message: [`months must not be greater than ${MAX_MONTHS}`],
        error: "Bad Request",
      },
    };
  }

  const rows = bangkokMonthKeys(months, now).map((month, index) => {
    const current = index === 0;
    const inAppWeight = Math.max(0, 5 - index);
    return {
      month,
      line: {
        quota_limit: current ? 15000 : null,
        quota_consumed: current ? 18240 : null,
        snapshot_at: current
          ? new Date(now.getTime() - 6 * 60 * 60 * 1000).toISOString()
          : null,
        inbox_push_sent: 180 + index * 40,
        reply_ack_sent: current ? 64 : 0,
        inbound: 420 + index * 25,
      },
      messenger: { sent: 22 + index, inbound: 31 + index },
      in_app: {
        member_messages: 30 * inAppWeight,
        staff_replies: 18 * inAppWeight,
        auto_replies: 12 * inAppWeight,
        threads_started: 6 * inAppWeight,
        self_serve_resolved: 2 * inAppWeight,
        median_first_response_s: inAppWeight > 0 ? 540 : null,
      },
      updates: {
        campaigns_sent: current ? 2 : index < 3 ? 1 : 0,
        items_delivered: current ? 9600 : index < 3 ? 4800 : 0,
        push_sent: current ? 2100 : index < 3 ? 900 : 0,
      },
      est_line_cost: current
        ? { amount_satang: 391200, basis: "overage_est", missing: ["plan_fee"] }
        : {
            amount_satang: null,
            basis: "est",
            missing: [
              "overage_price",
              "plan_fee",
              "quota_consumed",
              "free_quota",
            ],
          },
    };
  });

  return { status: 200, body: { months: rows } };
}
