// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppOpenPopup } from "@gogocash/contracts";
import { fetchAdminAppOpenPopups } from "@/lib/appOpenPopupApi";
import AppOpenPopupLiveStrip from "./AppOpenPopupLiveStrip";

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
    link: "https://gogocash.co/quest",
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

describe("AppOpenPopupLiveStrip", () => {
  it("given an enabled popup without artwork > then shows Needs image and zero customer-visible", async () => {
    fetchMock.mockResolvedValue([popup()]);

    render(<AppOpenPopupLiveStrip />);

    await waitFor(() =>
      expect(screen.getByText("Needs image")).toBeInTheDocument(),
    );
    expect(
      screen.getByText(/0 customer-visible · 1 needs image/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Won.t show until artwork is uploaded/i),
    ).toBeInTheDocument();
  });

  it("given artwork in window > then counts as customer-visible Active", async () => {
    fetchMock.mockResolvedValue([
      popup({
        imageDesktop: "https://cdn.gogocash.co/a.webp",
        imageMobile: "https://cdn.gogocash.co/b.webp",
      }),
    ]);

    render(<AppOpenPopupLiveStrip />);

    await waitFor(() =>
      expect(screen.getByText("Active")).toBeInTheDocument(),
    );
    expect(
      screen.getByText(/1 customer-visible · 0 needs image/i),
    ).toBeInTheDocument();
  });
});
