// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Brand linking is refused by the API until a one-time index migration ran
 * (BRAND_AFFILIATE_INDEXES_READY). The form must say so and offer "Create
 * Brand only", not a live option that answers 503 (#2886).
 */
const mocks = vi.hoisted(() => ({ getFeatureStatus: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: "superadmin",
    can: () => true,
    canMutateGlobal: true,
    countrySet: "all",
  }),
}));
// #4365: the form reads the category list; keep it off the network.
vi.mock("@/lib/axios/client", () => ({ fetcher: vi.fn(async () => []) }));
vi.mock("@/lib/api", () => ({
  apiClient: { getAffiliateIntegrationCandidates: vi.fn(async () => []) },
}));
vi.mock("@/lib/api/featureStatusApi", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/featureStatusApi")>();
  const { useQuery } = await import("@tanstack/react-query");
  return {
    ...actual,
    useFeatureStatus: () =>
      useQuery({
        queryKey: actual.FEATURE_STATUS_QUERY_KEY,
        queryFn: mocks.getFeatureStatus,
      }),
  };
});

import BrandFirstCreateForm from "./BrandFirstCreateForm";

function renderForm() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <BrandFirstCreateForm />
    </QueryClientProvider>,
  );
}

function linkingStatus(enabled: boolean) {
  return [
    {
      key: "brand_affiliate_linking",
      label: "Link a brand to Involve or a tracking URL",
      enabled,
      whenOff:
        "Brands can be created without a link. Engineering must finish a one-time database step before linking can be turned on.",
    },
  ];
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("BrandFirstCreateForm linking switch (#2886)", () => {
  it("disables linking with the reason when the API reports it off", async () => {
    mocks.getFeatureStatus.mockResolvedValue(linkingStatus(false));
    renderForm();

    expect(
      await screen.findByText(/Linking a brand is not available yet/),
    ).toBeTruthy();
    expect(
      (screen.getByLabelText("Paste tracking URL") as HTMLInputElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByLabelText("Create Brand only") as HTMLInputElement).disabled,
    ).toBe(false);
    // A Super Admin starts on a linking option; once linking is reported off
    // the form falls back to the one option the API accepts.
    expect(
      (screen.getByLabelText("Create Brand only") as HTMLInputElement).checked,
    ).toBe(true);
  });

  it("offers linking to a Super Admin when the API reports it on", async () => {
    mocks.getFeatureStatus.mockResolvedValue(linkingStatus(true));
    renderForm();

    await waitFor(() => expect(mocks.getFeatureStatus).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        (screen.getByLabelText("Paste tracking URL") as HTMLInputElement)
          .disabled,
      ).toBe(false),
    );
    expect(screen.queryByText(/not available yet/)).toBeNull();
  });

  it("does not block linking when the status cannot be read", async () => {
    mocks.getFeatureStatus.mockRejectedValue(new Error("404"));
    renderForm();

    await waitFor(() => expect(mocks.getFeatureStatus).toHaveBeenCalled());
    expect(
      (screen.getByLabelText("Paste tracking URL") as HTMLInputElement)
        .disabled,
    ).toBe(false);
  });
});
