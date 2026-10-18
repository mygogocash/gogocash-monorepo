import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * Notifications in the design guide (owner picked plan B, then A+B+C,
 * 2026-10-18): Activity and Updates on one switch, grouped by the member's
 * Bangkok day, a row opens its page, unread updates carry a dot.
 */
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { NotificationsGuide, type NotificationRow, type NotificationsGuideProps } from "@mobile/screens/guide/notifications/NotificationsGuide";

const NOW = Date.parse("2026-10-18T05:00:00.000Z");
const ACTIVITY: NotificationRow[] = [
  { at: "2026-10-18T04:00:00.000Z", body: "120.00 THB from Glow Theory is ready to withdraw.", id: "a1", path: "/wallet", title: "Cashback confirmed", tone: "money" },
  { at: "2026-10-17T03:00:00.000Z", body: "A new sign-in on iPhone.", id: "a2", path: "/language", title: "New sign-in", tone: "security" },
];
const UPDATES: NotificationRow[] = [
  { at: "2026-10-18T02:00:00.000Z", body: "Double cashback this weekend.", id: "u1", path: "/brand", title: "Weekend deal", tone: "news", unread: true },
  { at: "2026-10-18T01:00:00.000Z", body: "New brands joined.", id: "u2", path: null, title: "New brands", tone: "news", unread: false },
];

function renderPage(over: Partial<NotificationsGuideProps> = {}) {
  const props: NotificationsGuideProps = {
    activity: { rows: ACTIVITY, state: "ready" },
    animateTab: false,
    nowMs: NOW,
    onBack: vi.fn(),
    onOpen: vi.fn(),
    onRetry: vi.fn(),
    onTab: vi.fn(),
    tab: "activity",
    updates: { hasMore: false, loadingMore: false, onLoadMore: vi.fn(), rows: UPDATES, state: "ready" },
    ...over,
  };
  render(createElement(NotificationsGuide, props));
  return props;
}

describe("Notifications in the design guide", () => {
  it("activity > given rows over two days > Today then Yesterday, each row with its time; a tap opens its page", () => {
    const props = renderPage();
    expect(screen.getByRole("heading", { name: "Notifications" })).toBeTruthy();
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getByText("Yesterday")).toBeTruthy();
    expect(screen.getByText("11:00")).toBeTruthy(); // 04:00 UTC in Bangkok
    fireEvent.click(screen.getByText("Cashback confirmed"));
    expect(props.onOpen).toHaveBeenCalledWith("/wallet");
  });

  it("tabs > given the switch > Updates asks for its tab; Back goes back", () => {
    const props = renderPage();
    fireEvent.click(screen.getByRole("tab", { name: "Updates" }));
    expect(props.onTab).toHaveBeenCalledWith("updates");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  it("updates > given one unread and one read > only the unread carries a dot; a row with nowhere to go stays still", () => {
    renderPage({ tab: "updates" });
    expect(screen.getAllByTestId("notification-unread")).toHaveLength(1);
    const rows = screen.getAllByTestId("notification-row");
    expect(rows).toHaveLength(1);
    expect(within(rows[0]!).getByText("Weekend deal")).toBeTruthy();
  });

  it("updates > given more to load > Show older loads the next page", () => {
    const props = renderPage({ tab: "updates", updates: { hasMore: true, loadingMore: false, onLoadMore: vi.fn(), rows: UPDATES, state: "ready" } });
    fireEvent.click(screen.getByRole("button", { name: "Show older" }));
    expect(props.updates.onLoadMore).toHaveBeenCalledTimes(1);
  });

  it("empty > given no rows > each tab says what will show there", () => {
    renderPage({ activity: { rows: [], state: "ready" } });
    expect(screen.getByText("No notifications yet")).toBeTruthy();
    expect(screen.getByText("Your cashback, withdrawals and quest points show up here.")).toBeTruthy();
  });

  it("error > given a failed load > says so and Try again retries that tab", () => {
    const props = renderPage({ activity: { rows: [], state: "error" } });
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(props.onRetry).toHaveBeenCalledWith("activity");
  });
});
