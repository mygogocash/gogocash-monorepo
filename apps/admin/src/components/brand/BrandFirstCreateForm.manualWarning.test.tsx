// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * A pasted tracking URL creates a `source: 'manual'` integration. The API
 * 404s those shops and refuses to mint them (#2156), so customers can never
 * shop there. The form must say so before the admin saves, and point to the
 * paths that do launch a brand (#2885).
 */
const mocks = vi.hoisted(() => ({
  attachAffiliateIntegration: vi.fn(),
  createCanonicalBrand: vi.fn(),
  getFeatureStatus: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("react-hot-toast", () => ({
  default: { error: mocks.toastError, success: mocks.toastSuccess },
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
  apiClient: {
    attachAffiliateIntegration: mocks.attachAffiliateIntegration,
    createCanonicalBrand: mocks.createCanonicalBrand,
    getAffiliateIntegrationCandidates: vi.fn(async () => []),
  },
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

const WARNING = /Customers cannot shop or earn cashback/;

async function renderLinkingOn() {
  mocks.getFeatureStatus.mockResolvedValue([
    {
      key: "brand_affiliate_linking",
      label: "Link a brand to Involve or a tracking URL",
      enabled: true,
      whenOff: "Linking is off.",
    },
  ]);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <BrandFirstCreateForm />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(
      (screen.getByLabelText("Paste tracking URL") as HTMLInputElement)
        .disabled,
    ).toBe(false),
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("BrandFirstCreateForm paste-URL warning (#2885)", () => {
  it("warns that a pasted-link shop is not shoppable and links to the Brands list", async () => {
    await renderLinkingOn();
    fireEvent.click(screen.getByLabelText("Paste tracking URL"));

    const warning = screen.getByText(WARNING).closest('[role="note"]');
    expect(warning).toBeTruthy();
    expect(warning?.textContent).toMatch(/Import one brand from Involve/);
    expect(warning?.textContent).toMatch(/Attach discovered campaign/);
    expect(
      screen.getByRole("link", { name: "Brands list" }).getAttribute("href"),
    ).toBe("/brands");
  });

  it("shows no warning for a discovered campaign or a brand without a link", async () => {
    await renderLinkingOn();
    expect(screen.queryByText(WARNING)).toBeNull();

    fireEvent.click(screen.getByLabelText("Attach discovered campaign"));
    expect(screen.queryByText(WARNING)).toBeNull();

    fireEvent.click(screen.getByLabelText("Create Brand only"));
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it("shows no warning for a pasted Impact link, which saves an Impact offer", async () => {
    await renderLinkingOn();
    fireEvent.click(screen.getByLabelText("Paste tracking URL"));
    expect(screen.getByText(WARNING)).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Partner/), {
      target: { value: "impact" },
    });
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it("does not call a pasted-link brand ready after it saves", async () => {
    mocks.createCanonicalBrand.mockResolvedValue({ _id: "brand-1" });
    mocks.attachAffiliateIntegration.mockResolvedValue({});
    await renderLinkingOn();

    fireEvent.change(screen.getByPlaceholderText("e.g. Shopee"), {
      target: { value: "Big C" },
    });
    const logo = new File(["x"], "logo.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText(/Square logo/), {
      target: { files: [logo] },
    });
    fireEvent.click(screen.getByLabelText("Paste tracking URL"));
    fireEvent.change(screen.getByPlaceholderText("https://…"), {
      target: { value: "https://invol.co/abc" },
    });
    fireEvent.submit(
      screen.getByRole("button", { name: "Create Brand" }).closest("form")!,
    );

    await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalledTimes(1));
    const message = String(mocks.toastSuccess.mock.calls[0]?.[0]);
    expect(message).toMatch(/Big C/);
    expect(message).toMatch(/customers cannot shop/i);
    expect(message).not.toMatch(/ready/);
  });
});
