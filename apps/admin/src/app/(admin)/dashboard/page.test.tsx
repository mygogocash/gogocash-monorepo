// @vitest-environment happy-dom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/redesign/dashboard/PlatformDashboard", () => ({
  default: () => <div data-testid="redesign-dashboard" />,
}));
vi.mock("@/components/ecommerce/DashboardWelcome", () => ({
  DashboardWelcome: () => <div data-testid="legacy-welcome" />,
}));
vi.mock("@/components/ecommerce/DashboardInsightsAnalytics", () => ({
  DashboardInsightsAnalytics: () => <div data-testid="legacy-insights" />,
}));
vi.mock("@/components/ecommerce/RecentActivity", () => ({
  default: () => <div data-testid="legacy-activity" />,
}));

import DashboardPage from "./page";

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("/dashboard", () => {
  it("keeps the old dashboard, untouched, with the design mix unset", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    render(await DashboardPage(props));

    expect(screen.getByTestId("legacy-welcome")).toBeTruthy();
    expect(screen.getByTestId("legacy-insights")).toBeTruthy();
    expect(screen.getByTestId("legacy-activity")).toBeTruthy();
    expect(screen.queryByTestId("redesign-dashboard")).toBeNull();
  });

  it("keeps the old dashboard while the dashboard piece is off", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    render(await DashboardPage(props));

    expect(screen.getByTestId("legacy-insights")).toBeTruthy();
    expect(screen.queryByTestId("redesign-dashboard")).toBeNull();
  });

  it("shows the redesigned Platform dashboard when the piece is on", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,dashboard");
    render(await DashboardPage(props));

    expect(screen.getByTestId("redesign-dashboard")).toBeTruthy();
    expect(screen.queryByTestId("legacy-insights")).toBeNull();
  });
});
