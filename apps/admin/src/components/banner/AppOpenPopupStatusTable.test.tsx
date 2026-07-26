// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppOpenPopup } from "@gogocash/contracts";
import { fetchAdminAppOpenPopups } from "@/lib/appOpenPopupApi";
import AppOpenPopupStatusTable from "./AppOpenPopupStatusTable";

vi.mock("@/lib/appOpenPopupApi", () => ({
  fetchAdminAppOpenPopups: vi.fn(),
}));

const fetchMock = vi.mocked(fetchAdminAppOpenPopups);

function popup(patch: Partial<AppOpenPopup> = {}): AppOpenPopup {
  return {
    id: "srv-1",
    order: 1,
    imageDesktop: "",
    imageMobile: "",
    link: "",
    duration: "5",
    startDate: "",
    endForever: true,
    endDate: "",
    enabled: true,
    ...patch,
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue([]);
});

afterEach(cleanup);

describe("AppOpenPopupStatusTable", () => {
  it("given the server has no popups configured > then shows a genuine empty state and zero rows", async () => {
    fetchMock.mockResolvedValue([]);

    render(<AppOpenPopupStatusTable />);

    await waitFor(() =>
      expect(screen.getByText(/no modal popups are configured/i)).toBeInTheDocument(),
    );
    // No fabricated sample rows may be rendered as the empty state.
    expect(screen.queryByText(/example snapshot/i)).not.toBeInTheDocument();
    expect(screen.queryByText("https://app.gogocash.co/brands")).not.toBeInTheDocument();
    expect(document.querySelectorAll("tbody tr")).toHaveLength(0);
  });

  it("given a configured set > then renders one row per server popup in order", async () => {
    fetchMock.mockResolvedValue([
      popup({ id: "a", order: 1, link: "https://app.gogocash.co/quest" }),
      popup({ id: "b", order: 2, link: "https://app.gogocash.co/brands" }),
    ]);

    render(<AppOpenPopupStatusTable />);

    await waitFor(() =>
      expect(document.querySelectorAll("tbody tr")).toHaveLength(2),
    );
    const rows = document.querySelectorAll("tbody tr");
    expect(rows[0].textContent).toContain("https://app.gogocash.co/quest");
    expect(rows[1].textContent).toContain("https://app.gogocash.co/brands");
  });

  it("given a disabled popup > then labels it Disabled rather than Showing now", async () => {
    fetchMock.mockResolvedValue([popup({ enabled: false })]);

    render(<AppOpenPopupStatusTable />);

    await waitFor(() =>
      expect(screen.getByText("Disabled")).toBeInTheDocument(),
    );
    expect(screen.queryByText("Showing now")).not.toBeInTheDocument();
  });

  it("given an enabled, in-window popup > then labels it Showing now", async () => {
    fetchMock.mockResolvedValue([popup({ enabled: true, endForever: true })]);

    render(<AppOpenPopupStatusTable />);

    await waitFor(() =>
      expect(screen.getByText("Showing now")).toBeInTheDocument(),
    );
  });

  // These two cover the only statusOf branches that "Disabled" and "Showing now"
  // cannot reach: Disabled returns before the active check, and Showing now is
  // what a broken active check returns anyway. Without them, forcing the active
  // check true leaves the whole suite green.
  it("given an enabled popup whose start date has not arrived > then labels it Scheduled, not Showing now", async () => {
    fetchMock.mockResolvedValue([
      popup({ enabled: true, startDate: "2099-01-01", endForever: true }),
    ]);

    render(<AppOpenPopupStatusTable />);

    await waitFor(() =>
      expect(screen.getByText("Scheduled")).toBeInTheDocument(),
    );
    expect(screen.queryByText("Showing now")).not.toBeInTheDocument();
  });

  it("given an enabled popup whose end date has passed > then labels it Ended, not Showing now", async () => {
    fetchMock.mockResolvedValue([
      popup({
        enabled: true,
        startDate: "2020-01-01",
        endForever: false,
        endDate: "2020-06-01",
      }),
    ]);

    render(<AppOpenPopupStatusTable />);

    await waitFor(() => expect(screen.getByText("Ended")).toBeInTheDocument());
    expect(screen.queryByText("Showing now")).not.toBeInTheDocument();
  });

  it("given the load fails > then surfaces the error instead of pretending the set is empty", async () => {
    fetchMock.mockRejectedValue({ data: { message: "Session expired." } });

    render(<AppOpenPopupStatusTable />);

    await waitFor(() =>
      expect(screen.getByText(/session expired/i)).toBeInTheDocument(),
    );
    expect(
      screen.queryByText(/no modal popups are configured/i),
    ).not.toBeInTheDocument();
  });
});
