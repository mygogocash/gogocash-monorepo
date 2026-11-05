// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppOpenPopup } from "@gogocash/contracts";
import { fetchAdminAppOpenPopups } from "@/lib/appOpenPopupApi";
import AppOpenPopupStatusTable from "./AppOpenPopupStatusTable";

vi.mock("@/lib/appOpenPopupApi", () => ({
  fetchAdminAppOpenPopups: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/banner/popup-history",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

const fetchMock = vi.mocked(fetchAdminAppOpenPopups);

function popup(patch: Partial<AppOpenPopup> = {}): AppOpenPopup {
  return {
    id: "srv-1",
    order: 1,
    imageDesktop: "https://cdn.gogocash.co/a.webp",
    imageMobile: "https://cdn.gogocash.co/b.webp",
    link: "",
    duration: "5",
    startDate: "",
    endForever: true,
    endDate: "",
    enabled: true,
    platforms: ["web", "ios", "android"],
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
      expect(
        screen.getByText(/no modal popups are configured/i),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByText(/example snapshot/i)).not.toBeInTheDocument();
    expect(
      screen.queryByText("https://app.gogocash.co/brands"),
    ).not.toBeInTheDocument();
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

  it("given a web-only popup > then its row says it shows on Web only (#5117)", async () => {
    fetchMock.mockResolvedValue([
      popup({ id: "download", order: 1, platforms: ["web"] }),
      popup({ id: "everywhere", order: 2 }),
    ]);

    render(<AppOpenPopupStatusTable />);

    await waitFor(() =>
      expect(
        screen.getByRole("columnheader", { name: "Shows on" }),
      ).toBeInTheDocument(),
    );
    const rows = document.querySelectorAll("tbody tr");
    expect(rows[0].textContent).toContain("Web");
    expect(rows[0].textContent).not.toContain("iOS");
    expect(rows[1].textContent).toContain("Web, iOS, Android");
  });

  it("styles the Shows on heading like every other column heading (#5117)", async () => {
    fetchMock.mockResolvedValue([popup()]);

    render(<AppOpenPopupStatusTable />);

    const showsOn = await screen.findByRole("columnheader", {
      name: "Shows on",
    });
    const headings = screen.getAllByRole("columnheader");
    expect(headings.length).toBeGreaterThan(1);
    for (const heading of headings) {
      expect(heading.className).toBe(showsOn.className);
    }
    expect(showsOn.className).toContain("text-xs");
    expect(showsOn.className).toContain("text-gray-500");
  });

  it("given a disabled popup > then labels it Disabled rather than Active", async () => {
    fetchMock.mockResolvedValue([popup({ enabled: false })]);

    render(<AppOpenPopupStatusTable />);

    await waitFor(() =>
      expect(screen.getByText("Disabled")).toBeInTheDocument(),
    );
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
  });

  it("given an enabled popup without artwork > then labels it Needs image, not Active", async () => {
    fetchMock.mockResolvedValue([
      popup({ imageDesktop: "", imageMobile: "", enabled: true }),
    ]);

    render(<AppOpenPopupStatusTable />);

    await waitFor(() =>
      expect(screen.getByText("Needs image")).toBeInTheDocument(),
    );
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
  });

  it("given an enabled, in-window popup with artwork > then labels it Active", async () => {
    fetchMock.mockResolvedValue([popup({ enabled: true, endForever: true })]);

    render(<AppOpenPopupStatusTable />);

    await waitFor(() => expect(screen.getByText("Active")).toBeInTheDocument());
  });

  it("given an enabled popup whose start date has not arrived > then labels it Scheduled, not Active", async () => {
    fetchMock.mockResolvedValue([
      popup({ enabled: true, startDate: "2099-01-01", endForever: true }),
    ]);

    render(<AppOpenPopupStatusTable />);

    await waitFor(() =>
      expect(screen.getByText("Scheduled")).toBeInTheDocument(),
    );
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
  });

  it("given an enabled popup whose end date has passed > then labels it Ended, not Active", async () => {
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
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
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
