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
 * #3112 S4: attaching a discovered campaign puts it live, and the API refuses
 * (409 MEMBER_RATE_MISSING) a programme with no member rate. The candidate
 * list says whether each campaign has one, so the form refuses before it
 * creates a Brand that would be left without its campaign.
 */
const mocks = vi.hoisted(() => ({
  attachAffiliateIntegration: vi.fn(),
  createCanonicalBrand: vi.fn(),
  getAffiliateIntegrationCandidates: vi.fn(),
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
    getAffiliateIntegrationCandidates: mocks.getAffiliateIntegrationCandidates,
  },
}));
// #2886: the form reads the server switches. Report linking on so the
// campaign flow under test is offered, without a network call.
vi.mock("@/lib/api/featureStatusApi", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/featureStatusApi")>();
  return {
    ...actual,
    useFeatureStatus: () => ({
      data: [
        {
          key: "brand_affiliate_linking",
          label: "Link a brand to Involve or a tracking URL",
          enabled: true,
          whenOff: "",
        },
      ],
    }),
  };
});

import BrandFirstCreateForm from "./BrandFirstCreateForm";

const MEMBER_RATE_REASON =
  "This campaign has no member rate yet. Set its Cashback first (Ready for review → Open brand setup), then attach it.";

function candidate(hasMemberRate?: boolean) {
  return {
    _id: "cand-1",
    source: "involve",
    offer_id: 5030,
    merchant_id: 5030,
    partner_display_name: "Shopee TH",
    partner_availability: "available",
    status: "pending_review",
    disabled: true,
    cashback_allowed: true,
    ...(hasMemberRate === undefined ? {} : { has_member_rate: hasMemberRate }),
  };
}

async function renderManaged(hasMemberRate?: boolean) {
  mocks.getAffiliateIntegrationCandidates.mockResolvedValue([
    candidate(hasMemberRate),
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
      (screen.getByLabelText("Attach discovered campaign") as HTMLInputElement)
        .disabled,
    ).toBe(false),
  );
  fireEvent.change(screen.getByPlaceholderText("e.g. Shopee"), {
    target: { value: "Shopee" },
  });
  fireEvent.change(screen.getByLabelText(/Square logo/), {
    target: { files: [new File(["x"], "logo.png", { type: "image/png" })] },
  });
  fireEvent.click(screen.getByLabelText("Attach discovered campaign"));
  const campaign = await screen.findByRole("option", { name: /Shopee TH/ });
  fireEvent.change(campaign.closest("select")!, {
    target: { value: "cand-1" },
  });
}

function submit() {
  fireEvent.submit(
    screen.getByRole("button", { name: "Create Brand" }).closest("form")!,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("BrandFirstCreateForm member rate (#3112 S4)", () => {
  it("given a campaign with no member rate > then the reason shows and nothing is created", async () => {
    await renderManaged(false);

    expect(screen.getByText(MEMBER_RATE_REASON)).toBeInTheDocument();

    submit();

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(MEMBER_RATE_REASON),
    );
    expect(mocks.createCanonicalBrand).not.toHaveBeenCalled();
    expect(mocks.attachAffiliateIntegration).not.toHaveBeenCalled();
  });

  it.each([
    ["has a member rate", true],
    ["comes from an API that does not say", undefined],
  ])(
    "given a campaign that %s > then it is attached",
    async (_label, hasMemberRate) => {
      mocks.createCanonicalBrand.mockResolvedValue({ _id: "brand-1" });
      mocks.attachAffiliateIntegration.mockResolvedValue({});
      await renderManaged(hasMemberRate);

      expect(screen.queryByText(MEMBER_RATE_REASON)).toBeNull();
      submit();

      await waitFor(() =>
        expect(mocks.attachAffiliateIntegration).toHaveBeenCalledTimes(1),
      );
      expect(mocks.attachAffiliateIntegration).toHaveBeenCalledWith(
        "brand-1",
        expect.objectContaining({
          sync_mode: "managed",
          integration_id: "cand-1",
        }),
      );
    },
  );
});
