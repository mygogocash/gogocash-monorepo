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
 * #3112: attaching a discovered campaign approves it and switches it on, so
 * the API refuses (409) until "Partner allows cashback" is answered. New
 * partner campaigns are born unanswered, so the Create Brand form must ask
 * before it creates anything, send the answer with the attach, and show an
 * answer that is already stored read only (only the brand page changes it).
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

const ATTACH_REASON =
  "Answer “Partner allows cashback” before attaching this campaign.";
const CHANGE_ON_BRAND_PAGE =
  "Already answered. Change “Partner allows cashback” on the brand page.";

function candidate(cashbackAllowed?: boolean | null) {
  return {
    _id: "cand-1",
    source: "involve",
    offer_id: 5030,
    merchant_id: 5030,
    partner_display_name: "Shopee TH",
    partner_availability: "available",
    status: "pending_review",
    disabled: true,
    ...(cashbackAllowed === undefined
      ? {}
      : { cashback_allowed: cashbackAllowed }),
  };
}

async function renderManaged(cashbackAllowed?: boolean | null) {
  mocks.getAffiliateIntegrationCandidates.mockResolvedValue([
    candidate(cashbackAllowed),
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

describe("BrandFirstCreateForm partner allows cashback (#3112)", () => {
  it.each([
    ["a new partner campaign (null)", null],
    ["a campaign from before the question (missing)", undefined],
  ])(
    "given %s > then nothing is selected, the reason shows, and nothing is created until it is answered",
    async (_label, value) => {
      await renderManaged(value);

      expect(
        screen.getByRole("group", { name: "Partner allows cashback" }),
      ).toBeInTheDocument();
      expect(screen.getByRole("radio", { name: "Yes" })).not.toBeChecked();
      expect(screen.getByRole("radio", { name: "No" })).not.toBeChecked();
      expect(screen.getByText(ATTACH_REASON)).toBeInTheDocument();

      submit();

      await waitFor(() =>
        expect(mocks.toastError).toHaveBeenCalledWith(ATTACH_REASON),
      );
      expect(mocks.createCanonicalBrand).not.toHaveBeenCalled();
      expect(mocks.attachAffiliateIntegration).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["Yes", true],
    ["No", false],
  ])(
    "given the admin answers %s > then the attach sends that answer",
    async (label, value) => {
      mocks.createCanonicalBrand.mockResolvedValue({ _id: "brand-1" });
      mocks.attachAffiliateIntegration.mockResolvedValue({});
      await renderManaged(null);

      fireEvent.click(screen.getByRole("radio", { name: label }));
      expect(screen.queryByText(ATTACH_REASON)).toBeNull();
      submit();

      await waitFor(() =>
        expect(mocks.attachAffiliateIntegration).toHaveBeenCalledTimes(1),
      );
      expect(mocks.attachAffiliateIntegration).toHaveBeenCalledWith(
        "brand-1",
        expect.objectContaining({
          sync_mode: "managed",
          integration_id: "cand-1",
          cashback_allowed: value,
        }),
      );
    },
  );

  it("given a campaign already answered No > then it shows read only, points to the brand page, and the attach does not resend it", async () => {
    mocks.createCanonicalBrand.mockResolvedValue({ _id: "brand-1" });
    mocks.attachAffiliateIntegration.mockResolvedValue({});
    await renderManaged(false);

    expect(screen.getByRole("radio", { name: "No" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Yes" })).toBeDisabled();
    expect(screen.getByText(CHANGE_ON_BRAND_PAGE)).toBeInTheDocument();
    expect(screen.queryByText(ATTACH_REASON)).toBeNull();

    submit();

    await waitFor(() =>
      expect(mocks.attachAffiliateIntegration).toHaveBeenCalledTimes(1),
    );
    const input = mocks.attachAffiliateIntegration.mock.calls[0]?.[1];
    expect(input).not.toHaveProperty("cashback_allowed");
  });
});
