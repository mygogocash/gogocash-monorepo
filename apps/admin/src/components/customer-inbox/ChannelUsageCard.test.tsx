// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ChannelUsageMonth,
  ChannelUsageReport,
} from "@/lib/channelUsageApi";

import ChannelUsageCard from "./ChannelUsageCard";

const api = vi.hoisted(() => ({ fetchChannelUsage: vi.fn() }));

vi.mock("@/lib/channelUsageApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/channelUsageApi")>()),
  fetchChannelUsage: api.fetchChannelUsage,
}));

vi.mock("@/context/ThemeContext", () => ({
  useTheme: () => ({ theme: "light", toggleTheme: () => undefined }),
}));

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

const NOT_CONNECTED_LINE: ChannelUsageMonth["line"] = {
  quota_limit: null,
  quota_consumed: null,
  snapshot_at: null,
  inbox_push_sent: 40,
  reply_ack_sent: 0,
  inbound: 90,
};

function report(...months: ChannelUsageMonth[]): ChannelUsageReport {
  return { months };
}

function tile(label: string): HTMLElement {
  const term = screen.getByText(label, { selector: "dt" });
  const box = term.closest("[data-tile]");
  if (!(box instanceof HTMLElement)) throw new Error(`no tile for ${label}`);
  return box;
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ChannelUsageCard", () => {
  it("announces loading while the report is on its way", () => {
    api.fetchChannelUsage.mockReturnValue(new Promise(() => undefined));
    render(<ChannelUsageCard />);
    const region = screen.getByRole("region", { name: "Channel cost" });
    expect(region).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("Loading channel usage…")).toBeInTheDocument();
  });

  it("shows this month's LINE count against its quota, as of the snapshot", async () => {
    api.fetchChannelUsage.mockResolvedValue(report(month()));
    render(<ChannelUsageCard />);

    const line = await screen.findByText("LINE billable messages", {
      selector: "dt",
    });
    const box = line.closest("[data-tile]") as HTMLElement;
    expect(within(box).getByText("1,234 / 5,000")).toBeInTheDocument();
    // 19:00Z is 02:00 the next day in Bangkok.
    expect(within(box).getByText(/27\/09\/2026 02:00 ICT/)).toBeInTheDocument();

    expect(within(tile("Inbox pushes (paid)")).getByText("40")).toBeVisible();
    expect(within(tile("LINE reply-acks")).getByText("12")).toBeVisible();
    // 15 staff replies + 5 auto-replies.
    expect(
      within(tile("In-app support messages")).getByText("20"),
    ).toBeVisible();
    expect(
      within(tile("In-app updates delivered")).getByText("800"),
    ).toBeVisible();
    // (20 + 800) / (20 + 800 + 1234) = 39.9%
    expect(within(tile("In-app share")).getByText("40%")).toBeVisible();
    expect(screen.getByText("September 2026", { exact: false })).toBeVisible();
  });

  it("labels a full estimate as est and never as a bill", async () => {
    api.fetchChannelUsage.mockResolvedValue(report(month()));
    render(<ChannelUsageCard />);
    const cost = await screen.findByText("Est. LINE cost", { selector: "dt" });
    const box = cost.closest("[data-tile]") as HTMLElement;
    expect(within(box).getByText("1,234.50 THB")).toBeVisible();
    expect(within(box).getByText("est")).toBeVisible();
    expect(within(box).getByText(/not a bill/i)).toBeVisible();
  });

  it("labels an overage-only amount as an overage estimate", async () => {
    api.fetchChannelUsage.mockResolvedValue(
      report(
        month({
          est_line_cost: {
            amount_satang: 4000,
            basis: "overage_est",
            missing: ["plan_fee"],
          },
        }),
      ),
    );
    render(<ChannelUsageCard />);
    const cost = await screen.findByText("Est. LINE cost", { selector: "dt" });
    const box = cost.closest("[data-tile]") as HTMLElement;
    expect(within(box).getByText("40.00 THB")).toBeVisible();
    expect(within(box).getByText("overage estimate")).toBeVisible();
    expect(within(box).getByText(/plan fee is not set/i)).toBeVisible();
    expect(within(box).queryByText("est")).not.toBeInTheDocument();
  });

  it("shows an unconnected LINE quota as not connected and invents no cost", async () => {
    api.fetchChannelUsage.mockResolvedValue(
      report(
        month({
          line: NOT_CONNECTED_LINE,
          est_line_cost: {
            amount_satang: null,
            basis: "est",
            missing: [
              "overage_price",
              "plan_fee",
              "quota_consumed",
              "free_quota",
            ],
          },
        }),
      ),
    );
    render(<ChannelUsageCard />);

    const line = await screen.findByText("LINE billable messages", {
      selector: "dt",
    });
    const lineBox = line.closest("[data-tile]") as HTMLElement;
    expect(within(lineBox).getByText("Not connected")).toBeVisible();

    const costBox = tile("Est. LINE cost");
    expect(within(costBox).queryByText(/THB/)).not.toBeInTheDocument();
    expect(within(costBox).getByText("No estimate")).toBeVisible();
    expect(
      within(costBox).getByText(/overage price per message/i),
    ).toBeVisible();
    expect(within(costBox).getByText(/LINE quota snapshot/i)).toBeVisible();

    const shareBox = tile("In-app share");
    expect(within(shareBox).queryByText(/%/)).not.toBeInTheDocument();
    expect(
      within(shareBox).getByText(/needs the LINE quota snapshot/i),
    ).toBeVisible();

    expect(
      screen.getByRole("note", { name: "LINE quota not connected" }),
    ).toBeVisible();
    // Our own database counts still show.
    expect(within(tile("Inbox pushes (paid)")).getByText("40")).toBeVisible();
  });

  it("says no limit is set when LINE reports a count without a target limit", async () => {
    api.fetchChannelUsage.mockResolvedValue(
      report(month({ line: { ...month().line, quota_limit: null } })),
    );
    render(<ChannelUsageCard />);
    const line = await screen.findByText("LINE billable messages", {
      selector: "dt",
    });
    const box = line.closest("[data-tile]") as HTMLElement;
    expect(within(box).getByText("1,234")).toBeVisible();
    expect(within(box).getByText(/no monthly limit set/i)).toBeVisible();
    expect(within(box).queryByText("Not connected")).not.toBeInTheDocument();
  });

  it("lists every month in the table view, with gaps kept as gaps", async () => {
    api.fetchChannelUsage.mockResolvedValue(
      report(
        month(),
        month({
          month: "2026-08",
          line: NOT_CONNECTED_LINE,
          est_line_cost: {
            amount_satang: null,
            basis: "est",
            missing: ["quota_consumed"],
          },
        }),
      ),
    );
    render(<ChannelUsageCard />);
    const table = await screen.findByRole("table", {
      name: /LINE and in-app messages by month/,
    });
    const rows = within(table).getAllByRole("row");
    // header + 2 months, oldest first like the chart
    expect(rows).toHaveLength(3);
    expect(within(rows[1]).getByText("Aug 2026")).toBeInTheDocument();
    expect(within(rows[1]).getByText("Not connected")).toBeInTheDocument();
    expect(within(rows[1]).queryByText(/THB/)).not.toBeInTheDocument();
    expect(within(rows[2]).getByText("Sep 2026")).toBeInTheDocument();
    expect(within(rows[2]).getByText("1,234 / 5,000")).toBeInTheDocument();
    expect(within(rows[2]).getByText("1,234.50 THB est")).toBeInTheDocument();
    expect(
      screen.getByRole("figure", { name: /LINE vs in-app messages/ }),
    ).toBeInTheDocument();
  });

  it("shows an empty state when the API returns no months", async () => {
    api.fetchChannelUsage.mockResolvedValue(report());
    render(<ChannelUsageCard />);
    expect(
      await screen.findByText(/No channel usage recorded yet/),
    ).toBeVisible();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("shows the API reason on failure and recovers on retry", async () => {
    api.fetchChannelUsage
      .mockRejectedValueOnce({
        response: { data: { message: "Forbidden resource" } },
      })
      .mockResolvedValueOnce(report(month()));
    render(<ChannelUsageCard />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Forbidden resource");

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByText("LINE billable messages", { selector: "dt" }),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(api.fetchChannelUsage).toHaveBeenCalledTimes(2);
  });
});
