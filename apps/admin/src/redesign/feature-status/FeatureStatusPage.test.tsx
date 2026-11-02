// @vitest-environment happy-dom
/**
 * Page 74 (#4266): one render test per drawn state — 1A Feature status, 1B
 * With the other server switches, 1C Could not load — plus the viewer gate.
 */
import type { ComponentProps } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const hook = vi.hoisted(() => ({ useFeatureStatus: vi.fn() }));
vi.mock("@/lib/api/featureStatusApi", () => hook);

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: ComponentProps<"a"> & { href: string }) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import FeatureStatusPage from "./FeatureStatusPage";

/** The four 1A switches from the live admin write-up (27 Oct). */
const CORE_FOUR = [
  {
    key: "notification_campaign_sending",
    label: "Send notification campaigns",
    enabled: false,
    whenOff:
      "Campaigns can be written, previewed and saved, but not sent. Engineering turns sending on after a dry run.",
  },
  {
    key: "quest_revisions",
    label: "Change a running quest's rewards (future revisions)",
    enabled: false,
    whenOff:
      "A quest that has started keeps its rewards. To offer different rewards, create a new quest.",
  },
  {
    key: "brand_affiliate_linking",
    label: "Link a brand to Involve or a tracking URL",
    enabled: true,
    whenOff:
      "Brands can be created without a link. Engineering must finish a one-time database step before linking can be turned on.",
  },
  {
    key: "missing_order_evidence",
    label: "Customer proof on missing-order claims",
    enabled: false,
    whenOff:
      "Customers cannot attach proof yet, so claims arrive without it. This turns on once the app can upload proof.",
  },
] as const;

/** The six further switches #4362 added (board 1B examples plus the rest). */
const OTHER_SWITCHES = [
  {
    key: "floating_widget",
    label: "Floating bubble on the app home",
    enabled: true,
    whenOff: "Members see no floating bubble. Engineering turns it on.",
  },
  {
    key: "quest_tasks_v2",
    label: "New quest tasks",
    enabled: true,
    whenOff:
      "Quests keep the old task list; the new task types cannot be saved.",
  },
  {
    key: "partner_reread",
    label: "Nightly partner re-read",
    enabled: true,
    whenOff: "Partner changes are not read again at night until it is back on.",
  },
  {
    key: "support_chat",
    label: "In-app chat",
    enabled: true,
    whenOff:
      "Members cannot start a chat in the app. Chats already open stay readable here.",
  },
  {
    key: "gogopass",
    label: "GoGoPass purchases",
    enabled: false,
    whenOff:
      "Members cannot buy GoGoPass. Renewals are still charged, but current members' benefits stop within a day, because their membership is no longer checked.",
  },
  {
    key: "mycashback_adjudication",
    label: "Link a MyCashback account to its owner",
    enabled: false,
    whenOff:
      "Link owner answers that it is switched off. The contested list still works.",
  },
] as const;

const ALL_TEN = [...CORE_FOUR, ...OTHER_SWITCHES];

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("FeatureStatusPage: drawn states (#4266)", () => {
  it("1A Feature status — four rows, On/Off, how many are on, each when-off line", () => {
    hook.useFeatureStatus.mockReturnValue({
      isLoading: false,
      isError: false,
      data: CORE_FOUR,
      refetch: vi.fn(),
    });
    render(<FeatureStatusPage />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Feature status" }),
    ).toBeTruthy();
    expect(screen.getByText("1 on")).toBeTruthy();

    const list = screen.getByRole("list");
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(
      within(rows[0]!).getByText("Send notification campaigns"),
    ).toBeTruthy();
    expect(
      screen.getByText(/Campaigns can be written, previewed and saved/),
    ).toBeTruthy();
    expect(
      screen.getByText("Link a brand to Involve or a tracking URL"),
    ).toBeTruthy();
    // On is on the right of the linked brand; Off for the others.
    expect(screen.getAllByText("On")).toHaveLength(1);
    expect(screen.getAllByText("Off")).toHaveLength(3);
    // Classic "Available" / "Not available yet" words stay off the redesign.
    expect(screen.queryByText("Available")).toBeNull();
    expect(screen.queryByText("Not available yet")).toBeNull();
  });

  it("1B With the other server switches — every switch the server sends, in order", () => {
    hook.useFeatureStatus.mockReturnValue({
      isLoading: false,
      isError: false,
      data: ALL_TEN,
      refetch: vi.fn(),
    });
    render(<FeatureStatusPage />);

    const list = screen.getByRole("list");
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(10);
    // One from 1A plus four of the other six.
    expect(screen.getByText("5 on")).toBeTruthy();

    expect(
      within(rows[0]!).getByText("Send notification campaigns"),
    ).toBeTruthy();
    expect(
      within(rows[4]!).getByText("Floating bubble on the app home"),
    ).toBeTruthy();
    expect(within(rows[5]!).getByText("New quest tasks")).toBeTruthy();
    expect(within(rows[6]!).getByText("Nightly partner re-read")).toBeTruthy();
    expect(
      within(rows[9]!).getByText("Link a MyCashback account to its owner"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Members see no floating bubble. Engineering turns it on.",
      ),
    ).toBeTruthy();
  });

  it("1C Could not load — dashed error with the server's words and Try again", () => {
    const refetch = vi.fn();
    hook.useFeatureStatus.mockReturnValue({
      isLoading: false,
      isError: true,
      error: { message: "Feature status is temporarily unavailable." },
      data: undefined,
      refetch,
    });
    render(<FeatureStatusPage />);

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("Could not load feature status")).toBeTruthy();
    expect(
      screen.getByText("Feature status is temporarily unavailable."),
    ).toBeTruthy();
    const retry = screen.getByRole("button", { name: "Try again" });
    expect(retry).toBeTruthy();
    retry.click();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("a viewer sees no edit or decision control; the list still loads", () => {
    hook.useFeatureStatus.mockReturnValue({
      isLoading: false,
      isError: false,
      data: ALL_TEN,
      refetch: vi.fn(),
    });
    render(<FeatureStatusPage />);

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByRole("list").querySelectorAll("li")).toHaveLength(10);
  });
});
