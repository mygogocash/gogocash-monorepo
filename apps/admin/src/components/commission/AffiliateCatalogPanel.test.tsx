// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AffiliateCatalogPanel from "./AffiliateCatalogPanel";

const api = vi.hoisted(() => ({
  getAffiliateCatalogCoverage: vi.fn(),
  postAffiliateSyncOffers: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => api);

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock("react-hot-toast", () => ({ default: toast }));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    className,
  }: {
    href: string;
    children: ReactNode;
    className?: string;
  }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

const permissions = vi.hoisted(() => ({
  apiRole: "superadmin" as string | undefined,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: permissions.apiRole }),
}));

function sources() {
  return [
    {
      source: "involve",
      enabled: true,
      total: 191,
      approved: 191,
      pending_review: 0,
      rejected: 0,
      last_synced_at: "2026-09-01T12:00:44.000Z",
    },
    {
      source: "accesstrade",
      enabled: true,
      total: 0,
      approved: 0,
      pending_review: 0,
      rejected: 0,
      last_synced_at: null,
    },
  ];
}

function renderPanel() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <AffiliateCatalogPanel />
    </QueryClientProvider>,
  );
}

describe("AffiliateCatalogPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    permissions.apiRole = "superadmin";
  });

  afterEach(() => cleanup());

  it("renders coverage from the real API", async () => {
    api.getAffiliateCatalogCoverage.mockResolvedValue(sources());

    renderPanel();

    expect(await screen.findByText("involve")).toBeInTheDocument();
    expect(screen.getAllByText("191").length).toBeGreaterThan(0);
    expect(
      screen.getByRole("button", { name: /sync catalogues/i }),
    ).toBeInTheDocument();
  });

  it("hides the sync button for viewers", async () => {
    permissions.apiRole = "viewer";
    api.getAffiliateCatalogCoverage.mockResolvedValue(sources());

    renderPanel();

    expect(await screen.findByText("involve")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /sync catalogues/i }),
    ).not.toBeInTheDocument();
  });

  it("surfaces a load failure instead of a fake empty table", async () => {
    api.getAffiliateCatalogCoverage.mockRejectedValue({
      status: 503,
      data: { message: "catalog coverage unavailable" },
    });

    renderPanel();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("HTTP 503");
    expect(alert).toHaveTextContent("catalog coverage unavailable");
  });

  it("toasts a failed network instead of a bare success", async () => {
    api.getAffiliateCatalogCoverage.mockResolvedValue(sources());
    api.postAffiliateSyncOffers.mockResolvedValue({
      providers: [
        { source: "involve", status: "upserted", upserted: 268 },
        {
          source: "optimise",
          status: "failed",
          error: "OPTIMISE_CONTACT_ID is not configured.",
        },
      ],
      pendingReviewAlerted: 0,
      coverage: sources(),
    });

    renderPanel();
    fireEvent.click(
      await screen.findByRole("button", { name: /sync catalogues/i }),
    );

    expect(
      await screen.findByRole("button", { name: /sync catalogues/i }),
    ).toBeEnabled();
    expect(toast.error).toHaveBeenCalled();
    expect(String(toast.error.mock.calls[0]?.[0])).toContain(
      "OPTIMISE_CONTACT_ID is not configured.",
    );
    expect(toast.success).not.toHaveBeenCalled();
  });
});
