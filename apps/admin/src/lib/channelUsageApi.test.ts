import { beforeEach, describe, expect, it, vi } from "vitest";

const http = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock("@/lib/axios/client", () => ({ default: http }));

import {
  ADMIN_CHANNEL_USAGE_PATH,
  CHANNEL_USAGE_CARD_MONTHS,
  fetchChannelUsage,
  parseChannelUsageReport,
  type ChannelUsageMonth,
} from "./channelUsageApi";
import { handleMockApiRequest } from "./mockApiCore";

function month(overrides: Partial<ChannelUsageMonth> = {}): ChannelUsageMonth {
  return {
    month: "2026-09",
    line: {
      quota_limit: 5000,
      quota_consumed: 1234,
      snapshot_at: "2026-09-26T19:00:00.000Z",
      inbox_push_sent: 40,
      reply_ack_sent: 12,
      inbound: 90,
    },
    messenger: { sent: 3, inbound: 4 },
    in_app: {
      member_messages: 20,
      staff_replies: 15,
      auto_replies: 5,
      threads_started: 6,
      self_serve_resolved: 2,
      median_first_response_s: 300,
    },
    updates: { campaigns_sent: 1, items_delivered: 800, push_sent: 120 },
    est_line_cost: { amount_satang: 123450, basis: "est", missing: [] },
    ...overrides,
  };
}

beforeEach(() => {
  http.get.mockReset();
});

describe("parseChannelUsageReport", () => {
  it("returns a well-formed report unchanged", () => {
    const report = { months: [month()] };
    expect(parseChannelUsageReport(report)).toEqual(report);
  });

  it("keeps null LINE readings null instead of turning them into 0", () => {
    const parsed = parseChannelUsageReport({
      months: [
        month({
          line: {
            quota_limit: null,
            quota_consumed: null,
            snapshot_at: null,
            inbox_push_sent: 0,
            reply_ack_sent: 0,
            inbound: 0,
          },
          est_line_cost: {
            amount_satang: null,
            basis: "est",
            missing: ["overage_price", "quota_consumed"],
          },
        }),
      ],
    });
    expect(parsed.months[0].line.quota_consumed).toBeNull();
    expect(parsed.months[0].line.quota_limit).toBeNull();
    expect(parsed.months[0].est_line_cost.amount_satang).toBeNull();
  });

  it.each([
    [
      "a missing count",
      { in_app: { ...month().in_app, staff_replies: undefined } },
    ],
    [
      "a string count",
      { updates: { ...month().updates, items_delivered: "800" } },
    ],
    ["a negative count", { messenger: { sent: -1, inbound: 0 } }],
    [
      "an unknown estimate basis",
      { est_line_cost: { amount_satang: 1, basis: "bill", missing: [] } },
    ],
    ["a malformed month key", { month: "September" }],
  ])("refuses %s rather than inventing a number", (_label, overrides) => {
    expect(() =>
      parseChannelUsageReport({ months: [{ ...month(), ...overrides }] }),
    ).toThrow(/expected shape/);
  });

  it("refuses a body without a months array", () => {
    expect(() => parseChannelUsageReport({})).toThrow(/expected shape/);
    expect(() => parseChannelUsageReport(null)).toThrow(/expected shape/);
  });
});

describe("fetchChannelUsage", () => {
  it("asks for the card's six Bangkok months and parses the body", async () => {
    http.get.mockResolvedValue({ data: { months: [month()] } });
    const report = await fetchChannelUsage();
    expect(CHANNEL_USAGE_CARD_MONTHS).toBe(6);
    expect(http.get).toHaveBeenCalledWith(
      `${ADMIN_CHANNEL_USAGE_PATH}?months=6`,
    );
    expect(report.months).toHaveLength(1);
  });

  it("rejects when the transport fails, so the card can show the API reason", async () => {
    const failure = { response: { data: { message: "Forbidden resource" } } };
    http.get.mockRejectedValue(failure);
    await expect(fetchChannelUsage()).rejects.toBe(failure);
  });
});

describe("mock /admin/channel-usage", () => {
  it("serves a parseable report, newest month first", async () => {
    const res = await handleMockApiRequest({
      method: "GET",
      path: ["admin", "channel-usage"],
      searchParams: new URLSearchParams("months=6"),
      body: undefined,
    });
    expect(res.status).toBe(200);
    const report = parseChannelUsageReport(res.body);
    expect(report.months).toHaveLength(6);
    const keys = report.months.map((row) => row.month);
    expect([...keys].sort().reverse()).toEqual(keys);
  });

  it("refuses an out-of-range months value like the API DTO does", async () => {
    const res = await handleMockApiRequest({
      method: "GET",
      path: ["admin", "channel-usage"],
      searchParams: new URLSearchParams("months=13"),
      body: undefined,
    });
    expect(res.status).toBe(400);
  });
});
