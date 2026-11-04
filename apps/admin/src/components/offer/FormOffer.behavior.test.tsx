// @vitest-environment happy-dom
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import toast from "react-hot-toast";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Offer, OfferRequestForm } from "@/types/api";
import { offerToEditForm } from "@/lib/offerEditForm";
import FormOffer from "./FormOffer";

const mocks = vi.hoisted(() => ({
  fetcher: vi.fn(),
  get: vi.fn(),
  patch: vi.fn(),
  post: vi.fn(),
  fetchOffers: vi.fn(),
  fee: { feePercent: 30, isFallback: true },
}));

vi.mock("@/lib/axios/client", () => ({
  default: {
    get: mocks.get,
    patch: mocks.patch,
    post: mocks.post,
  },
  fetcher: mocks.fetcher,
}));

vi.mock("@/hooks/useSystemFeePercent", () => ({
  useSystemFeePercent: () => ({ ...mocks.fee }),
}));

vi.mock("@/hooks/useObjectUrl", () => ({
  useObjectUrl: () => null,
}));

vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: (props: { alt: string; src: string }) => (
    <span data-image-src={props.src}>{props.alt}</span>
  ),
}));

// Callable as well: the on-file fallback calls `toast(message, { icon })`.
vi.mock("react-hot-toast", () => ({
  default: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function offer(id = "offer-1", categories = "Shopping"): Offer {
  return {
    _id: id,
    offer_id: 1,
    __v: 0,
    categories,
    commission_tracking: "",
    commissions: [],
    countries: "Thailand",
    currency: "THB",
    datetime_created: new Date("2026-01-01"),
    datetime_updated: new Date("2026-01-01"),
    description: "",
    directory_page: "",
    is_require_approval: 0,
    logo: "",
    lookup_value: id,
    marketplace_store_offer: false,
    merchant_id: 1,
    merchant_domains: ["merchant.example"],
    offer_name: `Offer ${id}`,
    payment_terms: 0,
    preview_url: "",
    special_commissions: [],
    tracking_link: "https://merchant.example/track",
    tracking_type: "",
    validation_terms: 30,
    logo_desktop: "",
    logo_mobile: "",
    banner: "",
    logo_circle: "",
    disabled: false,
    offer_name_display: `Offer ${id}`,
    commission_store: 7,
    max_cap: null,
    banner_mobile: "",
    extra_store: false,
  };
}

function form(id = "offer-1", commissionStore = 7): OfferRequestForm {
  return {
    logo_desktop: null,
    logo_mobile: null,
    banner: null,
    logo_circle: null,
    offer_name_display: `Offer ${id}`,
    lookup_value: id,
    disabled: false,
    max_cap: null,
    commission_store: commissionStore,
    competitor_rates: [],
    commission_entry_mode: "auto",
    id,
    banner_mobile: null,
    extra_store: false,
    upsize_start_date: null,
    upsize_end_date: null,
    upsize_start_time: null,
    upsize_end_time: null,
    upsize_special_commission: null,
    upsize_max_cap: null,
    upsize_all_product_types: true,
    upsize_product_types: [],
    product_types: [],
    all_product_types: true,
    admin_commission_info: [],
    policy_category_id: "",
    custom_terms: "",
    note_to_user: "",
    affiliate_network_id: "involve_asia",
    deeplink_store_id: "",
    offer_display_tags: {
      brand_category_enabled: false,
      brand_category_label: "",
      extra_cashback_tag: false,
      grab_coupon_tag: false,
      expire_in_days_enabled: false,
      expire_in_days: null,
    },
    tracking_period_mode: "auto",
    tracking_mode: "auto",
    confirm_mode: "auto",
    tracking_days: null,
    confirm_days: null,
    flow_type: "three_step",
    tracking_subtitle: null,
    confirm_subtitle: null,
  };
}

function Harness({
  loadedForm,
  loadedOffer,
  canEdit,
}: {
  loadedForm: OfferRequestForm;
  loadedOffer: Offer;
  canEdit?: boolean;
}) {
  const [currentForm, setCurrentForm] = useState(loadedForm);
  const [loadedFormId, setLoadedFormId] = useState(loadedForm.id);
  if (loadedFormId !== loadedForm.id) {
    setLoadedFormId(loadedForm.id);
    setCurrentForm(loadedForm);
  }

  return (
    <>
      <output data-testid="custom-terms">{currentForm.custom_terms}</output>
      <output data-testid="commission-store">
        {String(currentForm.commission_store)}
      </output>
      <FormOffer
        fetchOffers={mocks.fetchOffers}
        openModal={loadedOffer}
        setOpenModal={vi.fn()}
        form={currentForm}
        setForm={setCurrentForm}
        isLoading={false}
        setIsLoading={vi.fn()}
        canEdit={canEdit}
      />
    </>
  );
}

function root(
  queryClient: QueryClient,
  loadedForm: OfferRequestForm,
  loadedOffer: Offer,
  canEdit?: boolean,
) {
  return (
    <QueryClientProvider client={queryClient}>
      <Harness
        loadedForm={loadedForm}
        loadedOffer={loadedOffer}
        canEdit={canEdit}
      />
    </QueryClientProvider>
  );
}

function section(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Expected #${id} to render`);
  return element;
}

function policyTextarea(): HTMLTextAreaElement {
  const textarea = section("offer-section-policy").querySelector("textarea");
  if (!(textarea instanceof HTMLTextAreaElement)) {
    throw new Error("Expected the template policy textarea to render");
  }
  return textarea;
}

function rawCommissionInput(): HTMLInputElement {
  const input = section("offer-section-cashback").querySelector(
    'input[name="commission_raw"]',
  );
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("Expected the raw commission input to render");
  }
  return input;
}

describe("FormOffer behavior", () => {
  it("lets an admin save the suggested partner name without retyping it", async () => {
    mocks.fetcher.mockResolvedValue([]);
    const loadedOffer = {
      ...offer(),
      offer_name: undefined,
      offer_name_display: undefined,
      partner_display_name: "Big C (TH)",
      disabled: true,
    } as unknown as Offer;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(root(queryClient, offerToEditForm(loadedOffer), loadedOffer));
    const brand = within(section("offer-section-brand"));
    await userEvent.click(brand.getByRole("button", { name: "Edit" }));
    await userEvent.click(brand.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
    expect(mocks.patch.mock.calls[0][1].get("offer_name_display")).toBe(
      "Big C (TH)",
    );
  });

  it.each(["Big C (TH)", undefined])(
    "lets an unnamed synced draft be opened, named and saved (partner name: %s)",
    async (partnerName) => {
      mocks.fetcher.mockResolvedValue([]);
      const loadedOffer = {
        ...offer(),
        offer_name: undefined,
        offer_name_display: undefined,
        partner_display_name: partnerName,
        disabled: true,
        status: "approved",
      } as unknown as Offer;
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(root(queryClient, offerToEditForm(loadedOffer), loadedOffer));
      const user = userEvent.setup();
      const brand = section("offer-section-brand");
      await user.click(within(brand).getByRole("button", { name: "Edit" }));
      const name = brand.querySelector('input[name="offer_name_display"]')!;
      expect(name).toHaveValue(partnerName ?? "");
      fireEvent.change(name, { target: { value: "Big C" } });
      await user.click(
        within(brand).getByRole("button", { name: "Save changes" }),
      );
      await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
      const [path, payload] = mocks.patch.mock.calls[0] as [string, FormData];
      expect(path).toBe("/admin/update-offer/offer-1");
      expect(payload.get("offer_name_display")).toBe("Big C");
      expect(payload.get("disabled")).toBe("true");
    },
  );

  beforeEach(() => {
    mocks.fetcher.mockReset().mockResolvedValue({});
    mocks.get.mockReset().mockResolvedValue({ data: { data: [] } });
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
    mocks.post.mockReset().mockResolvedValue({ data: {} });
    mocks.fetchOffers.mockReset();
    mocks.fee.feePercent = 30;
    mocks.fee.isFallback = true;
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("derives configured terms from the raw policy-list cache shared with Policy Management", async () => {
    mocks.fetcher.mockImplementation((path: string) => {
      if (path === "/offer/admin/category/list") {
        return Promise.resolve([
          {
            _id: "shopping",
            name: "Shopping",
            createdAt: "2026-01-01",
            updatedAt: "2026-01-01",
          },
        ]);
      }
      return Promise.resolve([]);
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(
      ["policyList"],
      [
        {
          category_id: "shopping",
          terms: {
            primary_locale: "en",
            translations: { en: "Terms cached by Policy Management" },
          },
        },
      ],
    );
    const user = userEvent.setup();

    render(root(queryClient, form(), offer()));
    await user.click(
      within(section("offer-section-policy")).getByRole("button", {
        name: "Edit",
      }),
    );

    await waitFor(() => {
      expect(policyTextarea()).toHaveValue("Terms cached by Policy Management");
    });
  });

  it("shows the GoGoCash brand category as a linked override of the partner feed (#734)", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    // TikTok-shaped: partner feed "Marketplace", GoGoCash override "Shopping Platform".
    const loadedOffer = offer("offer-1", "Marketplace");
    const baseForm = form();
    const loadedForm = {
      ...baseForm,
      offer_display_tags: {
        ...baseForm.offer_display_tags,
        brand_category_enabled: true,
        brand_category_label: "Shopping Platform",
      },
    };

    render(root(queryClient, loadedForm, loadedOffer));

    const summary = screen.getByLabelText("Brand Info summary");
    // Linked pair: the GoGoCash value plus its partner-feed reference.
    expect(summary).toHaveTextContent("Shopping Platform");
    expect(summary).toHaveTextContent(
      "GoGoCash override — partner feed: Marketplace",
    );
  });

  it("policy Automatic follows the GoGoCash brand category, not the partner feed (#724 pt3)", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    // Partner feed "Marketplace" but GoGoCash brand category "Shopping Platform".
    const loadedOffer = offer("offer-1", "Marketplace");
    const baseForm = form();
    const loadedForm = {
      ...baseForm,
      policy_category_id: "", // automatic
      offer_display_tags: {
        ...baseForm.offer_display_tags,
        brand_category_enabled: true,
        brand_category_label: "Shopping Platform",
      },
    };

    render(root(queryClient, loadedForm, loadedOffer));

    const policy = section("offer-section-policy");
    // Single source: the automatic policy names the GoGoCash brand category.
    expect(policy).toHaveTextContent(
      "Automatic — follows the GoGoCash brand category (Shopping Platform)",
    );
    // The disconnected partner category no longer drives the policy label.
    expect(policy).not.toHaveTextContent("Marketplace");
  });

  it("derives delayed template terms, preserves an edit across refresh, and saves exact FormData plus local state", async () => {
    const firstPolicy = deferred<unknown>();
    const refreshedPolicy = deferred<unknown>();
    let policyRequest = 0;
    mocks.fetcher.mockImplementation((path: string) => {
      if (path === "/offer/admin/category/list") {
        return Promise.resolve([
          {
            _id: "shopping",
            name: "Shopping",
            createdAt: "2026-01-01",
            updatedAt: "2026-01-01",
          },
        ]);
      }
      if (path === "/policy/category-list") {
        policyRequest += 1;
        return policyRequest === 1
          ? firstPolicy.promise
          : refreshedPolicy.promise;
      }
      return Promise.resolve({});
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const loadedForm = form();
    const loadedOffer = offer();
    const user = userEvent.setup();

    render(root(queryClient, loadedForm, loadedOffer));
    await user.click(
      within(section("offer-section-policy")).getByRole("button", {
        name: "Edit",
      }),
    );

    await act(async () => {
      firstPolicy.resolve([
        {
          category_id: "shopping",
          terms: {
            primary_locale: "en",
            translations: { en: "Configured policy v1" },
          },
        },
      ]);
      await firstPolicy.promise;
    });

    await waitFor(() => {
      expect(policyTextarea()).toHaveValue("Configured policy v1");
    });
    expect(screen.getByTestId("custom-terms")).toHaveTextContent("");

    await user.clear(policyTextarea());
    await user.type(policyTextarea(), "Admin-authored policy");

    const refreshPromise = queryClient.invalidateQueries({
      queryKey: ["policyList"],
    });
    await act(async () => {
      refreshedPolicy.resolve([
        {
          category_id: "shopping",
          terms: {
            primary_locale: "en",
            translations: { en: "Configured policy v2" },
          },
        },
      ]);
      await refreshedPolicy.promise;
      await refreshPromise;
    });

    expect(policyTextarea()).toHaveValue("Admin-authored policy");
    await user.click(
      within(section("offer-section-policy")).getByRole("button", {
        name: "Save changes",
      }),
    );

    await waitFor(() => {
      expect(mocks.patch).toHaveBeenCalledWith(
        "/admin/update-offer/offer-1",
        expect.any(FormData),
        expect.objectContaining({
          headers: { "Content-Type": "multipart/form-data" },
        }),
      );
    });
    const submitted = mocks.patch.mock.calls[0]?.[1] as FormData;
    expect(submitted.get("policy_category_id")).toBe("");
    expect(submitted.get("custom_terms")).toBe("Admin-authored policy");
    expect(submitted.get("note_to_user")).toBe("");
    expect(screen.getByTestId("custom-terms")).toHaveTextContent(
      "Admin-authored policy",
    );
    expect(mocks.fetchOffers).toHaveBeenCalledTimes(1);
  });

  // #4968 (founder decision, 1 Nov 2026): a brand on a category's terms
  // follows the category, so a save stores no copy of the category's text.
  describe("category terms are followed, not copied (#4968)", () => {
    function categoriesAndPolicies(path: string) {
      if (path === "/offer/admin/category/list") {
        return Promise.resolve([
          {
            _id: "shopping",
            name: "Shopping",
            createdAt: "2026-01-01",
            updatedAt: "2026-01-01",
          },
          {
            _id: "travel",
            name: "Travel",
            createdAt: "2026-01-02",
            updatedAt: "2026-01-02",
          },
        ]);
      }
      if (path === "/policy/category-list") {
        return Promise.resolve([
          {
            category_id: "shopping",
            terms: {
              primary_locale: "en",
              translations: { en: "Shopping terms" },
            },
          },
          {
            category_id: "travel",
            terms: {
              primary_locale: "en",
              translations: { en: "Travel terms" },
            },
          },
        ]);
      }
      return Promise.resolve({});
    }

    async function openPolicyEditor() {
      const user = userEvent.setup();
      await user.click(
        within(section("offer-section-policy")).getByRole("button", {
          name: "Edit",
        }),
      );
      return user;
    }

    async function savePolicy(user: ReturnType<typeof userEvent.setup>) {
      await user.click(
        within(section("offer-section-policy")).getByRole("button", {
          name: "Save changes",
        }),
      );
      await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
      return mocks.patch.mock.calls[0]?.[1] as FormData;
    }

    it("saves an unedited brand-category template with no stored copy", async () => {
      mocks.fetcher.mockImplementation(categoriesAndPolicies);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(root(queryClient, form(), offer()));
      const user = await openPolicyEditor();
      await waitFor(() => {
        expect(policyTextarea()).toHaveValue("Shopping terms");
      });

      const submitted = await savePolicy(user);

      expect(submitted.get("policy_category_id")).toBe("");
      expect(submitted.get("custom_terms")).toBe("");
      await waitFor(() => {
        expect(screen.getByTestId("custom-terms")).toHaveTextContent("");
      });
      // The read view still shows the category's current terms.
      expect(section("offer-section-policy")).toHaveTextContent(
        "Shopping terms",
      );
    });

    it("saves a picked category with no stored copy", async () => {
      mocks.fetcher.mockImplementation(categoriesAndPolicies);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(root(queryClient, form(), offer()));
      const user = await openPolicyEditor();
      const picker = await waitFor(() => {
        const select = document.getElementById("offer-policy-category");
        if (!(select instanceof HTMLSelectElement)) {
          throw new Error("Expected the terms template picker");
        }
        expect(
          within(select).getByRole("option", { name: /Travel/ }),
        ).toBeInTheDocument();
        return select;
      });
      await user.selectOptions(picker, "travel");
      await waitFor(() => {
        expect(policyTextarea()).toHaveValue("Travel terms");
      });

      const submitted = await savePolicy(user);

      expect(submitted.get("policy_category_id")).toBe("travel");
      expect(submitted.get("custom_terms")).toBe("");
    });

    it("clears an old stored copy when the brand is saved unedited", async () => {
      mocks.fetcher.mockImplementation(categoriesAndPolicies);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        root(
          queryClient,
          {
            ...form(),
            policy_category_id: "travel",
            custom_terms: "Travel terms",
          },
          offer(),
        ),
      );
      const user = await openPolicyEditor();
      await waitFor(() => {
        expect(policyTextarea()).toHaveValue("Travel terms");
      });

      const submitted = await savePolicy(user);

      expect(submitted.get("policy_category_id")).toBe("travel");
      expect(submitted.get("custom_terms")).toBe("");
    });

    // #4968 H1: the member app shows a category's English text first and
    // never its extra terms, so a Thai-first copy with extra terms is what
    // members read only while it is stored.
    const THAI_COPY = "ข้อกำหนดท่องเที่ยว\n\nไม่รวมค่าธรรมเนียม";

    function thaiFirstTravel(path: string) {
      if (path === "/policy/category-list") {
        return Promise.resolve([
          {
            category_id: "shopping",
            terms: {
              primary_locale: "en",
              translations: { en: "Shopping terms" },
            },
          },
          {
            category_id: "travel",
            terms: {
              primary_locale: "th",
              translations: { th: "ข้อกำหนดท่องเที่ยว", en: "Travel terms" },
              additional_terms: { th: "ไม่รวมค่าธรรมเนียม" },
            },
          },
        ]);
      }
      return categoriesAndPolicies(path);
    }

    async function listsLoaded(queryClient: QueryClient) {
      await waitFor(() => {
        expect(queryClient.getQueryState(["policyList"])?.status).toBe(
          "success",
        );
        expect(
          queryClient.getQueryState(["getCategory", "form-offer-policy"])
            ?.status,
        ).toBe("success");
      });
    }

    it("keeps a stored copy the app would show in another language and without its extra terms (H1)", async () => {
      mocks.fetcher.mockImplementation(thaiFirstTravel);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        root(
          queryClient,
          { ...form(), policy_category_id: "travel", custom_terms: THAI_COPY },
          offer(),
        ),
      );
      const user = await openPolicyEditor();
      await listsLoaded(queryClient);
      expect(policyTextarea()).toHaveValue(THAI_COPY);

      const submitted = await savePolicy(user);

      expect(submitted.get("policy_category_id")).toBe("travel");
      expect(submitted.get("custom_terms")).toBe(THAI_COPY);
    });

    it("leaves a brand with no text of its own following when it is saved untouched, whatever the preview shows (H1)", async () => {
      mocks.fetcher.mockImplementation(thaiFirstTravel);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        root(
          queryClient,
          { ...form(), policy_category_id: "travel", custom_terms: "" },
          offer(),
        ),
      );
      const user = await openPolicyEditor();
      await waitFor(() => {
        expect(policyTextarea()).toHaveValue(THAI_COPY);
      });

      const submitted = await savePolicy(user);

      expect(submitted.get("policy_category_id")).toBe("travel");
      expect(submitted.get("custom_terms")).toBe("");
    });

    it("keeps an untouched brand following when the category text changes while Terms is open (F4)", async () => {
      let shoppingTerms = "Shopping terms v1";
      mocks.fetcher.mockImplementation((path: string) => {
        if (path === "/policy/category-list") {
          return Promise.resolve([
            {
              category_id: "shopping",
              terms: {
                primary_locale: "en",
                translations: { en: shoppingTerms },
              },
            },
          ]);
        }
        return categoriesAndPolicies(path);
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(root(queryClient, form(), offer()));
      // Both lists are in once the read view shows the category's text.
      await waitFor(() => {
        expect(section("offer-section-policy")).toHaveTextContent(
          "Shopping terms v1",
        );
      });
      const user = await openPolicyEditor();
      // Opening the editor pre-fills the category text into the form.
      await waitFor(() => {
        expect(screen.getByTestId("custom-terms")).toHaveTextContent(
          "Shopping terms v1",
        );
      });
      shoppingTerms = "Shopping terms v2";
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: ["policyList"] });
      });
      await waitFor(() => {
        expect(
          JSON.stringify(queryClient.getQueryData(["policyList"])),
        ).toContain("Shopping terms v2");
      });

      const submitted = await savePolicy(user);

      expect(submitted.get("policy_category_id")).toBe("");
      expect(submitted.get("custom_terms")).toBe("");
    });

    it("compares against the saved brand category, not one still being edited in Brand info (F4)", async () => {
      mocks.fetcher.mockImplementation(categoriesAndPolicies);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      // No pick, no saved label, partner feed "Shopping": the brand follows
      // Shopping, so its stored copy of Travel's text is its own terms.
      render(
        root(queryClient, { ...form(), custom_terms: "Travel terms" }, offer()),
      );
      const user = userEvent.setup();
      await user.click(
        within(section("offer-section-brand")).getByRole("button", {
          name: "Edit",
        }),
      );
      const label = await waitFor(() => {
        const select = document.getElementById("offer_tag_brand_category");
        if (!(select instanceof HTMLSelectElement)) {
          throw new Error("Expected the brand category select");
        }
        expect(select).not.toBeDisabled();
        expect(
          within(select).getByRole("option", { name: "Travel" }),
        ).toBeInTheDocument();
        return select;
      });
      // Picked in Brand info, never saved.
      await user.selectOptions(label, "Travel");
      await user.click(
        within(section("offer-section-policy")).getByRole("button", {
          name: "Edit",
        }),
      );
      await listsLoaded(queryClient);

      const submitted = await savePolicy(user);

      expect(submitted.get("policy_category_id")).toBe("");
      expect(submitted.get("custom_terms")).toBe("Travel terms");
    });

    // #4968 F3 (founder invariant): a brand on its own custom terms never
    // loses them, even when they equal its category's text.
    it("saves Custom Writing text as typed, even when it equals the category's text (F3)", async () => {
      mocks.fetcher.mockImplementation(categoriesAndPolicies);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        root(
          queryClient,
          {
            ...form(),
            policy_category_id: "custom",
            custom_terms: "Shopping terms",
          },
          offer(),
        ),
      );
      const user = await openPolicyEditor();
      await listsLoaded(queryClient);
      expect(
        within(section("offer-section-policy")).getByRole("button", {
          name: "Custom Writing",
        }),
      ).toHaveAttribute("aria-pressed", "true");
      expect(policyTextarea()).toHaveValue("Shopping terms");

      const submitted = await savePolicy(user);

      expect(submitted.get("policy_category_id")).toBe("custom");
      expect(submitted.get("custom_terms")).toBe("Shopping terms");
    });
  });

  it("surfaces the media API error inline and preserves the saved banner after a failed replacement", async () => {
    mocks.fetcher.mockResolvedValue([]);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const loadedOffer = {
      ...offer(),
      banner: "https://media.example/brand-banners/existing.webp",
      banner_mobile: "https://media.example/brand-banners/existing.webp",
    };
    const user = userEvent.setup();
    mocks.patch.mockRejectedValueOnce({
      response: {
        data: {
          message: "Media storage is unavailable for brand-banners.",
        },
      },
    });

    render(root(queryClient, form(), loadedOffer));
    const mediaSection = section("offer-section-media");
    await user.click(
      within(mediaSection).getByRole("button", { name: "Edit" }),
    );

    expect(mediaSection).toHaveTextContent(
      "Requested size: 1,200 × 410 px (W × H).",
    );
    const bannerInput = mediaSection.querySelector('input[name="banner"]');
    if (!(bannerInput instanceof HTMLInputElement)) {
      throw new Error("Expected the banner upload input to render");
    }
    const replacement = new File(["new-banner"], "replacement.webp", {
      type: "image/webp",
    });
    fireEvent.change(bannerInput, { target: { files: [replacement] } });
    await user.click(
      within(mediaSection).getByRole("button", { name: "Save" }),
    );

    const expectedError = "Media storage is unavailable for brand-banners.";
    await waitFor(() => {
      expect(within(mediaSection).getByRole("alert")).toHaveTextContent(
        expectedError,
      );
    });
    expect(toast.error).toHaveBeenCalledWith(expectedError);
    expect(mocks.fetchOffers).not.toHaveBeenCalled();
    expect(loadedOffer.banner).toBe(
      "https://media.example/brand-banners/existing.webp",
    );
    const submitted = mocks.patch.mock.calls[0]?.[1] as FormData;
    expect(submitted.get("banner")).toBe(replacement);
    expect(mocks.patch).toHaveBeenCalledWith(
      "/admin/update-offer/offer-1",
      submitted,
      {
        timeout: 120_000,
        headers: {},
      },
    );

    await user.click(
      within(mediaSection).getByRole("button", { name: "Cancel" }),
    );
    expect(within(mediaSection).queryByRole("alert")).not.toBeInTheDocument();
    expect(
      mediaSection.querySelector(
        '[data-image-src="https://media.example/brand-banners/existing.webp"]',
      ),
    ).not.toBeNull();
  });

  it("reconciles fallback/configured fees and clears authored-raw ownership when the offer id changes", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const firstForm = form("offer-1", 7);
    const firstOffer = offer("offer-1");
    const view = render(root(queryClient, firstForm, firstOffer));
    const user = userEvent.setup();

    await user.click(
      within(section("offer-section-cashback")).getByRole("button", {
        name: "Edit",
      }),
    );
    expect(rawCommissionInput()).toHaveValue("10");

    mocks.fee.feePercent = 20;
    mocks.fee.isFallback = false;
    view.rerender(root(queryClient, firstForm, firstOffer));
    await waitFor(() => {
      expect(rawCommissionInput()).toHaveValue("8.75");
    });
    expect(screen.getByTestId("commission-store")).toHaveTextContent("7");

    fireEvent.change(rawCommissionInput(), { target: { value: "12" } });
    await waitFor(() => {
      expect(screen.getByTestId("commission-store")).toHaveTextContent("9.6");
    });

    mocks.fee.feePercent = 10;
    view.rerender(root(queryClient, firstForm, firstOffer));
    await waitFor(() => {
      expect(rawCommissionInput()).toHaveValue("12");
      expect(screen.getByTestId("commission-store")).toHaveTextContent("10.8");
    });

    const secondForm = form("offer-2", 8);
    const secondOffer = offer("offer-2");
    view.rerender(root(queryClient, secondForm, secondOffer));
    await waitFor(() => {
      expect(rawCommissionInput()).toHaveValue("8.89");
      expect(screen.getByTestId("commission-store")).toHaveTextContent("8");
    });

    mocks.fee.feePercent = 20;
    view.rerender(root(queryClient, secondForm, secondOffer));
    await waitFor(() => {
      expect(rawCommissionInput()).toHaveValue("10");
      expect(screen.getByTestId("commission-store")).toHaveTextContent("8");
    });
  });

  // #5125: a Create Brand row stores no partner rate (`commissions: []`) and
  // its member rate in `commission_store`. Fetch-best answers 0 for it, never
  // the member rate, so Auto must leave the member rate alone instead of
  // taking the fee off it (5, then 3.5 on Save, then 2.45 on the next Auto).
  it("Auto on a manual brand with no partner rate keeps the member rate and says no partner rate was found (#5125)", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    mocks.post.mockImplementation((path: string) =>
      Promise.resolve(
        path === "/admin/commission-management/fetch-best"
          ? {
              data: {
                bestRatePercent: 0,
                partnerRates: [],
                currency: "THB",
                suggestedDeeplink: "",
                trackingModel: "CPS",
                offerName: "Manual Five",
                affiliateNetworkId: "involve_asia",
                affiliateNetworkName: "Involve Asia",
                partnerMaxCap: null,
                adminMaxCap: null,
              },
            }
          : { data: {} },
      ),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const manualOffer: Offer = {
      ...offer("manual-5"),
      source: "manual",
      commissions: [],
      commission_store: 5,
    };
    render(root(queryClient, form("manual-5", 5), manualOffer));
    const user = userEvent.setup();

    await user.click(
      within(section("offer-section-cashback")).getByRole("button", {
        name: "Edit",
      }),
    );
    await user.click(
      within(section("offer-section-cashback")).getByRole("button", {
        name: "Auto applying with 30% fee",
      }),
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "No partner rate found. Set commission in Commission Management or switch to Manual.",
      );
    });
    expect(mocks.post).toHaveBeenCalledWith(
      "/admin/commission-management/fetch-best",
      { offerId: "manual-5", affiliateNetworkId: "involve_asia" },
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByTestId("commission-store")).toHaveTextContent("5");
  });

  // #5491: Get best rate answers the partner rate exactly as the member-rate
  // limit reads it (1.4286% here). Auto takes the fee off it once and cuts:
  // 1.4286 x 0.7 = 1.00002 is 1.00, the limit. It used to cut the answer to
  // 1.42 first, and 1.42 x 0.7 = 0.994 saved 0.99.
  it("Auto takes the fee off Get best rate's exact answer once, so it saves the member-rate limit (#5491)", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    mocks.post.mockImplementation((path: string) =>
      Promise.resolve(
        path === "/admin/commission-management/fetch-best"
          ? {
              data: {
                bestRatePercent: 1.4286,
                partnerRates: ["1.4286%"],
                currency: "THB",
                suggestedDeeplink: "",
                trackingModel: "CPS",
                offerName: "Offer partner-7",
                affiliateNetworkId: "involve_asia",
                affiliateNetworkName: "Involve Asia",
                partnerMaxCap: null,
                adminMaxCap: null,
              },
            }
          : { data: {} },
      ),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const partnerOffer: Offer = {
      ...offer("partner-7"),
      commissions: [{ Commission: "1.4286%" }],
    };
    render(root(queryClient, form("partner-7", 0.5), partnerOffer));
    const user = userEvent.setup();

    await user.click(
      within(section("offer-section-cashback")).getByRole("button", {
        name: "Edit",
      }),
    );
    await user.click(
      within(section("offer-section-cashback")).getByRole("button", {
        name: "Auto applying with 30% fee",
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("commission-store")).toHaveTextContent(/^1$/);
    });
    expect(rawCommissionInput()).toHaveValue("1.4286");
    expect(toast.success).toHaveBeenCalledWith(
      "Loaded partner rate 1.4286% (user-facing 1% after 30% fee)",
    );
  });

  // #5491: when the partner cannot be reached, Auto falls back to the rows on
  // file and reads them as the member-rate limit does. "Up to 12%" is not a
  // rate the limit reads, so Auto saves 2.99 from 4.2857%, never 8.4 from 12.
  it("Auto on the rows on file reads them as the member-rate limit does when the partner cannot be reached (#5491)", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    mocks.post.mockImplementation((path: string) =>
      path === "/admin/commission-management/fetch-best"
        ? Promise.reject(new Error("Network Error"))
        : Promise.resolve({ data: {} }),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const partnerOffer: Offer = {
      ...offer("partner-12"),
      commissions: [{ Commission: "4.2857%" }, { "New users": "Up to 12%" }],
    };
    render(root(queryClient, form("partner-12", 0.5), partnerOffer));
    const user = userEvent.setup();

    await user.click(
      within(section("offer-section-cashback")).getByRole("button", {
        name: "Edit",
      }),
    );
    await user.click(
      within(section("offer-section-cashback")).getByRole("button", {
        name: "Auto applying with 30% fee",
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("commission-store")).toHaveTextContent(
        /^2\.99$/,
      );
    });
    expect(rawCommissionInput()).toHaveValue("4.2857");
    expect(toast).toHaveBeenCalledWith(
      "Showing the rate on file 4.2857% — live partner sync unavailable, this is not a fresh partner rate",
      { icon: "⚠️" },
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  // #5491 review (H1): an AccessTrade program synced before the API wrote a
  // fixed reward as an amount holds it bare (`{ CPC: "100" }`, a THB amount
  // per click). On the rows on file Auto reads it as no percent, as the API
  // does, so it saves 3.5 from the partner's 5%, never 70 from "100".
  it("Auto on an AccessTrade program's rows on file never reads a fixed reward as a percent (#5491 review)", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    mocks.post.mockImplementation((path: string) =>
      path === "/admin/commission-management/fetch-best"
        ? Promise.reject(new Error("Network Error"))
        : Promise.resolve({ data: {} }),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const partnerOffer: Offer = {
      ...offer("partner-at"),
      source: "accesstrade",
      commissions: [{ CPA_SALES: "5%" }, { CPC: "100" }],
    };
    render(
      root(
        queryClient,
        { ...form("partner-at", 0.5), affiliate_network_id: "accesstrade" },
        partnerOffer,
      ),
    );
    const user = userEvent.setup();

    await user.click(
      within(section("offer-section-cashback")).getByRole("button", {
        name: "Edit",
      }),
    );
    await user.click(
      within(section("offer-section-cashback")).getByRole("button", {
        name: "Auto applying with 30% fee",
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("commission-store")).toHaveTextContent(
        /^3\.5$/,
      );
    });
    expect(rawCommissionInput()).toHaveValue("5");
    expect(toast).toHaveBeenCalledWith(
      "Showing the rate on file 5% — live partner sync unavailable, this is not a fresh partner rate",
      { icon: "⚠️" },
    );
  });

  // #5491 review round 2 (M1): before #5176 the Impact bulk import stored a
  // flat amount with no currency bare (`{ Commission: "5" }`), and those rows
  // keep it. Impact writes a percent with its sign, so Get best rate answers
  // 0 for that row, and Auto on the rows on file reads it as no percent too:
  // it says no partner rate was found, never 3.5 from a flat amount.
  it("Auto on an Impact program whose rows on file hold a bare flat amount finds no partner rate (#5491 review round 2)", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    mocks.post.mockImplementation((path: string) =>
      Promise.resolve(
        path === "/admin/commission-management/fetch-best"
          ? {
              data: {
                bestRatePercent: 0,
                partnerRates: ["5"],
                currency: "USD",
                suggestedDeeplink: "",
                trackingModel: "impact",
                offerName: "OPPO",
                affiliateNetworkId: "impact",
                affiliateNetworkName: "Impact",
                partnerMaxCap: null,
                adminMaxCap: null,
              },
            }
          : { data: {} },
      ),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const partnerOffer: Offer = {
      ...offer("partner-impact"),
      source: "impact",
      commissions: [{ Commission: "5" }],
    };
    render(
      root(
        queryClient,
        { ...form("partner-impact", 0.5), affiliate_network_id: "impact" },
        partnerOffer,
      ),
    );
    const user = userEvent.setup();

    await user.click(
      within(section("offer-section-cashback")).getByRole("button", {
        name: "Edit",
      }),
    );
    await user.click(
      within(section("offer-section-cashback")).getByRole("button", {
        name: "Auto applying with 30% fee",
      }),
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "No partner rate found. Set commission in Commission Management or switch to Manual.",
      );
    });
    expect(mocks.post).toHaveBeenCalledWith(
      "/admin/commission-management/fetch-best",
      { offerId: "partner-impact", affiliateNetworkId: "impact" },
    );
    expect(toast).not.toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByTestId("commission-store")).toHaveTextContent(/^0\.5$/);
  });

  // #518 — Edit Brand exposes the raw affiliate URL and auto-generates the app
  // link, replacing the old hand-editable app-deeplink input.
  function trackingInput(name: string): HTMLInputElement | null {
    return section("offer-section-tracking").querySelector(
      `input[name="${name}"]`,
    ) as HTMLInputElement | null;
  }

  // #746 — the collapsed (non-edit) summary used to show a single "Tracking
  // link" holding the GoGoCash app deeplink, so an admin could not see the raw
  // partner URL without entering Edit. Both must be surfaced in this state.
  it("read-only summary shows the raw Affiliate tracking URL alongside the GoGoCash app tracking link", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(root(queryClient, form(), offer()));

    const tracking = within(section("offer-section-tracking"));
    // Not in edit mode — no inputs, just the summary.
    expect(tracking.getByText("Affiliate tracking URL")).toBeInTheDocument();
    expect(
      tracking.getByText("GoGoCash app tracking link"),
    ).toBeInTheDocument();
    // The raw partner URL is visible without clicking Edit.
    expect(
      tracking.getByText("https://merchant.example/track"),
    ).toBeInTheDocument();
    // The old single ambiguous label is gone.
    expect(tracking.queryByText("Tracking link")).toBeNull();
  });

  // The Affiliate brand name picker used to be a hardcoded 9-item list, so an
  // advertiser added on the network was unselectable and silently keyword-guessed
  // to `global`. It now derives the live ids from the `store=` param of our own
  // brand deeplinks, and accepts a custom id (input + datalist, not a <select>).
  it("Affiliate brand name offers store ids derived from our brand deeplinks", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    // The brands endpoint that backs `brandsRes`.
    mocks.get.mockResolvedValue({
      data: {
        data: [
          {
            id: "o1",
            appDeeplink:
              "https://gogocash.app/open/offer/klook?bestRate=7&store=klook_travel",
          },
        ],
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    render(root(queryClient, form(), offer()));

    await user.click(
      within(section("offer-section-tracking")).getByRole("button", {
        name: "Edit",
      }),
    );

    const input = section("offer-section-tracking").querySelector(
      'input[name="offer-deeplink-advertiser"]',
    ) as HTMLInputElement | null;
    expect(input).not.toBeNull();
    // Free text is possible — the API writes `store=` through verbatim.
    expect(input?.tagName).toBe("INPUT");
    expect(input?.getAttribute("list")).toBe(
      "offer-deeplink-advertiser-options",
    );

    const list = document.getElementById("offer-deeplink-advertiser-options");
    const values = Array.from(list?.querySelectorAll("option") ?? []).map(
      (o) => (o as HTMLOptionElement).value,
    );
    // Curated ids remain...
    expect(values).toContain("shopee_cps");
    // ...plus the id discovered in our own brand deeplink.
    await waitFor(() => {
      expect(
        Array.from(
          document
            .getElementById("offer-deeplink-advertiser-options")
            ?.querySelectorAll("option") ?? [],
        ).map((o) => (o as HTMLOptionElement).value),
      ).toContain("klook_travel");
    });
  });

  it("edit mode prefills the raw tracking URL and reviewed merchant domains, and shows the app link read-only", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    render(root(queryClient, form(), offer()));

    await user.click(
      within(section("offer-section-tracking")).getByRole("button", {
        name: "Edit",
      }),
    );

    const raw = trackingInput("offer_affiliate_tracking_url");
    expect(raw).not.toBeNull();
    expect(raw).toHaveValue("https://merchant.example/track");
    expect(trackingInput("offer_merchant_domains")).toHaveValue(
      "merchant.example",
    );

    // The app link is a read-only auto-generated preview — the old editable
    // app-deeplink input must be gone in single-link mode.
    expect(trackingInput("offer_deeplink")).toBeNull();
    const preview = trackingInput("offer_deeplink_preview");
    expect(preview).not.toBeNull();
    expect(preview).toHaveAttribute("readonly");
  });

  it("saves the raw tracking_link via update-offer without a manual deeplink mutation", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    render(root(queryClient, form(), offer()));

    await user.click(
      within(section("offer-section-tracking")).getByRole("button", {
        name: "Edit",
      }),
    );

    const raw = trackingInput("offer_affiliate_tracking_url");
    if (!raw) throw new Error("Expected the raw affiliate URL input to render");
    fireEvent.change(raw, {
      target: { value: "https://partner.example/new?aff=42" },
    });
    const domains = trackingInput("offer_merchant_domains");
    if (!domains) throw new Error("Expected merchant domains input to render");
    fireEvent.change(domains, {
      target: { value: "merchant.example, shop.merchant.example" },
    });

    await user.click(
      within(section("offer-section-tracking")).getByRole("button", {
        name: "Save changes",
      }),
    );

    await waitFor(() => {
      expect(mocks.patch).toHaveBeenCalledWith(
        "/admin/update-offer/offer-1",
        expect.any(FormData),
        expect.objectContaining({
          headers: { "Content-Type": "multipart/form-data" },
        }),
      );
    });
    const submitted = mocks.patch.mock.calls[0]?.[1] as FormData;
    expect(submitted.get("tracking_link")).toBe(
      "https://partner.example/new?aff=42",
    );
    expect(submitted.get("merchant_domains")).toBe(
      "merchant.example, shop.merchant.example",
    );
    // #516 regression guard: the whitelisted partner fields must still be sent.
    expect(submitted.get("affiliate_network_id")).toBe("involve_asia");
    expect(submitted.get("deeplink_store_id")).toBe("global");
    // #3054: an untouched Shop now page is not sent, so this save keeps it.
    expect(submitted.get("shop_now_url")).toBeNull();
    // Single-link mode carries no product_types.
    expect(submitted.get("product_types")).toBeNull();
    // The manual commission-deeplink mutation is gone — the app link is
    // auto-generated server-side.
    const deeplinkCall = mocks.patch.mock.calls.find(
      (c) => c[0] === "/admin/commission-management/deeplink",
    );
    expect(deeplinkCall).toBeUndefined();
    expect(mocks.fetchOffers).toHaveBeenCalledTimes(1);
  });

  // #3054: the Shop now page sits under the merchant domains. It shows in the
  // summary, is edited in the editor, and is sent with the same save only when
  // the admin edits it.
  it("shows the saved Shop now page, and saves an edit or a clear through update-offer", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    const saved = "https://merchant.example/view/product/1729384756";
    render(root(queryClient, form(), { ...offer(), shop_now_url: saved }));

    const tracking = within(section("offer-section-tracking"));
    expect(tracking.getByText(saved)).toBeInTheDocument();

    await user.click(tracking.getByRole("button", { name: "Edit" }));
    const page = trackingInput("offer_shop_now_url");
    if (!page) throw new Error("Expected the Shop now page input to render");
    expect(page).toHaveValue(saved);
    expect(page).toHaveAccessibleName("Shop Now page");

    fireEvent.change(page, {
      target: { value: "https://merchant.example/view/product/42" },
    });
    await user.click(tracking.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    const edited = mocks.patch.mock.calls[0]?.[1] as FormData;
    expect(edited.get("shop_now_url")).toBe(
      "https://merchant.example/view/product/42",
    );

    await user.click(tracking.getByRole("button", { name: "Edit" }));
    const again = trackingInput("offer_shop_now_url");
    if (!again) throw new Error("Expected the Shop now page input to render");
    fireEvent.change(again, { target: { value: "   " } });
    await user.click(tracking.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(2));
    const cleared = mocks.patch.mock.calls[1]?.[1] as FormData;
    // An empty value is what clears it; the API turns "" into null.
    expect(cleared.get("shop_now_url")).toBe("");
  });

  // #3054: the API refuses a page that is not a merchant page, here a page after
  // the # in the link. The reason shows beside the field, and the field is
  // described by it.
  it("shows the API's Shop now refusal beside the field", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    const reason =
      "This page lives after the # in the link, which is not stored. Paste the page's own link.";
    // The API client rejects with the response, so the body sits on `data`.
    mocks.patch.mockRejectedValueOnce({
      status: 400,
      data: { code: "SHOP_NOW_PAGE_REFUSED", message: reason },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    render(root(queryClient, form(), offer()));

    const tracking = within(section("offer-section-tracking"));
    await user.click(tracking.getByRole("button", { name: "Edit" }));
    const page = trackingInput("offer_shop_now_url");
    if (!page) throw new Error("Expected the Shop now page input to render");
    fireEvent.change(page, {
      target: { value: "https://merchant.example/#/view/product/42" },
    });
    await user.click(tracking.getByRole("button", { name: "Save changes" }));

    expect(await tracking.findByText(reason)).toBeInTheDocument();
    expect(page).toHaveAccessibleDescription(reason);
    // The refusal moves focus to the field it names.
    expect(page).toHaveFocus();
  });

  // #3054: checkShopNowUrl refuses every page on a manual programme,
  // so the field and its summary row are not offered there.
  it("hides the Shop now page on a manual programme, and an untouched save sends none", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    render(root(queryClient, form(), { ...offer(), source: "manual" }));

    const tracking = within(section("offer-section-tracking"));
    expect(tracking.queryByText("Shop Now page")).toBeNull();

    await user.click(tracking.getByRole("button", { name: "Edit" }));
    expect(trackingInput("offer_shop_now_url")).toBeNull();
    expect(tracking.queryByText("Shop Now page (optional)")).toBeNull();

    await user.click(tracking.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));
    const submitted = mocks.patch.mock.calls[0]?.[1] as FormData;
    expect(submitted.get("shop_now_url")).toBeNull();
  });

  // #3054: once a save succeeds, the page it saved stays on show but
  // is not sent again, so a later save in the same editor does not re-check it.
  it("does not send the Shop now page again on a later untouched save", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    const saved = "https://merchant.example/view/product/42";
    render(root(queryClient, form(), offer()));

    const tracking = within(section("offer-section-tracking"));
    await user.click(tracking.getByRole("button", { name: "Edit" }));
    const page = trackingInput("offer_shop_now_url");
    if (!page) throw new Error("Expected the Shop now page input to render");
    fireEvent.change(page, { target: { value: saved } });
    await user.click(tracking.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(1));

    await user.click(tracking.getByRole("button", { name: "Edit" }));
    expect(trackingInput("offer_shop_now_url")).toHaveValue(saved);
    await user.click(tracking.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.patch).toHaveBeenCalledTimes(2));
    const again = mocks.patch.mock.calls[1]?.[1] as FormData;
    expect(again.get("shop_now_url")).toBeNull();
  });

  // #3054: a paste over the 2048-character cap is refused by the DTO
  // before the service runs, with no code. Its message goes beside the field.
  it("shows an over-long Shop now link's message beside the field, not in the banner", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    const message =
      "shop_now_url must be shorter than or equal to 2048 characters";
    // The sanitised filter joins the validator's messages into one string.
    mocks.patch.mockRejectedValueOnce({
      status: 400,
      data: { statusCode: 400, message, path: "/admin/update-offer/offer-1" },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    render(root(queryClient, form(), offer()));

    const tracking = within(section("offer-section-tracking"));
    await user.click(tracking.getByRole("button", { name: "Edit" }));
    const page = trackingInput("offer_shop_now_url");
    if (!page) throw new Error("Expected the Shop now page input to render");
    fireEvent.change(page, {
      target: { value: `https://merchant.example/${"a".repeat(2100)}` },
    });
    await user.click(tracking.getByRole("button", { name: "Save changes" }));

    expect(await tracking.findByText(message)).toBeInTheDocument();
    expect(page).toHaveAccessibleDescription(message);
    expect(tracking.getAllByText(message)).toHaveLength(1);
  });

  // #1203 / #1204 — product-type rows only differ by rate; tracking is brand-
  // level. Per-product "Tracking link — …" rows hid the real affiliate URL
  // save and cluttered the UI with identical links.
  it("with product types > Info from partner stays brand-level and saves tracking_link", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const perProductForm: OfferRequestForm = {
      // Seed commission_store to the per-row max, as a saved per-row brand
      // normally holds it.
      ...form("offer-1", 2.8),
      all_product_types: false,
      product_types: [
        {
          name: "OPPO Find X9",
          commission_info: "2.8",
          deeplink: "https://invl.us/clnovxc",
          is_tagline: false,
        },
        {
          name: "OPPO A6T",
          commission_info: "2.1",
          deeplink: "https://invl.us/clnovxc",
          is_tagline: false,
        },
      ],
    };
    const user = userEvent.setup();
    render(root(queryClient, perProductForm, offer()));

    const tracking = within(section("offer-section-tracking"));
    expect(tracking.getByText("Affiliate tracking URL")).toBeInTheDocument();
    expect(tracking.queryByText(/Tracking link —/i)).toBeNull();

    await user.click(tracking.getByRole("button", { name: "Edit" }));

    expect(trackingInput("offer_affiliate_tracking_url")).not.toBeNull();
    expect(trackingInput("product_type_deeplink_0")).toBeNull();
    expect(tracking.queryByText(/Tracking link —/i)).toBeNull();

    const raw = trackingInput("offer_affiliate_tracking_url");
    if (!raw) throw new Error("Expected brand-level affiliate URL input");
    fireEvent.change(raw, {
      target: { value: "https://invl.me/clnovxq" },
    });

    await user.click(tracking.getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(mocks.patch).toHaveBeenCalledWith(
        "/admin/update-offer/offer-1",
        expect.any(FormData),
        expect.objectContaining({
          headers: { "Content-Type": "multipart/form-data" },
        }),
      );
    });
    const submitted = mocks.patch.mock.calls[0]?.[1] as FormData;
    expect(submitted.get("tracking_link")).toBe("https://invl.me/clnovxq");
    expect(submitted.get("affiliate_network_id")).toBe("involve_asia");
    expect(submitted.get("deeplink_store_id")).toBe("global");
    // Partner-info save must not rewrite product_types just to carry deeplinks.
    expect(submitted.get("product_types")).toBeNull();
  });

  it("saveBrandEdit > given API 400 with message > then surfaces the real API message instead of generic fallback", async () => {
    mocks.fetcher.mockImplementation((path: string) =>
      Promise.resolve(path === "/offer/admin/category/list" ? [] : {}),
    );
    mocks.patch.mockRejectedValueOnce({
      isAxiosError: true,
      response: {
        status: 400,
        data: {
          message:
            "Top brands is limited to 30 offers. Remove one from Top brands setup before enabling Top Brand.",
        },
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const user = userEvent.setup();
    render(root(queryClient, form("offer-1"), offer("offer-1")));

    const brandSection = within(section("offer-section-brand"));
    await user.click(brandSection.getByRole("button", { name: "Edit" }));

    const nameInput = brandSection.getByDisplayValue("Offer offer-1");
    fireEvent.change(nameInput, { target: { value: "Central" } });

    await user.click(
      brandSection.getByRole("button", { name: "Save changes" }),
    );

    expect(
      await brandSection.findByText(
        "Top brands is limited to 30 offers. Remove one from Top brands setup before enabling Top Brand.",
      ),
    ).toBeInTheDocument();
  });
});

// #3112: "Partner allows cashback" has no default. Brand info shows Yes/No
// with nothing pre-selected, and an Off programme cannot be switched on until
// it is answered. The answer saves with Brand info.
describe("FormOffer partner allows cashback", () => {
  const SWITCH_REASON =
    "Answer “Partner allows cashback” before switching this on.";

  beforeEach(() => {
    mocks.fetcher.mockReset().mockResolvedValue([]);
    mocks.get.mockReset().mockResolvedValue({ data: { data: [] } });
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
    mocks.fetchOffers.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  function renderOffer(overrides: Partial<Offer>) {
    const loadedOffer = { ...offer(), ...overrides } as Offer;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(root(queryClient, offerToEditForm(loadedOffer), loadedOffer));
    return within(section("offer-section-brand"));
  }

  it("given an unanswered Off programme > then nothing is selected and switching on waits for an answer", async () => {
    const user = userEvent.setup();
    const brand = renderOffer({ disabled: true, cashback_allowed: null });

    expect(brand.getByText("Not answered")).toBeInTheDocument();
    await user.click(brand.getByRole("button", { name: "Edit" }));

    expect(brand.getByRole("radio", { name: "Yes" })).not.toBeChecked();
    expect(brand.getByRole("radio", { name: "No" })).not.toBeChecked();
    expect(brand.getByRole("switch", { name: "Active offer" })).toBeDisabled();
    expect(brand.getByText(SWITCH_REASON)).toBeInTheDocument();

    await user.click(brand.getByRole("radio", { name: "Yes" }));
    expect(brand.queryByText(SWITCH_REASON)).toBeNull();
    const live = brand.getByRole("switch", { name: "Active offer" });
    expect(live).toBeEnabled();
    await user.click(live);
    await user.click(brand.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
    const payload = mocks.patch.mock.calls[0][1] as FormData;
    expect(payload.get("cashback_allowed")).toBe("true");
    expect(payload.get("disabled")).toBe("false");
  });

  it("given only the answer changes > then Save is offered and sends it", async () => {
    const user = userEvent.setup();
    const brand = renderOffer({ disabled: true, cashback_allowed: null });

    await user.click(brand.getByRole("button", { name: "Edit" }));
    await user.click(brand.getByRole("radio", { name: "No" }));
    await user.click(brand.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
    const payload = mocks.patch.mock.calls[0][1] as FormData;
    expect(payload.get("cashback_allowed")).toBe("false");
    expect(payload.get("disabled")).toBe("true");
  });

  it("given a live programme from before the question > then it can still be saved or switched off, and no answer is invented", async () => {
    const user = userEvent.setup();
    const brand = renderOffer({ disabled: false });

    await user.click(brand.getByRole("button", { name: "Edit" }));
    expect(brand.getByRole("radio", { name: "Yes" })).not.toBeChecked();
    const live = brand.getByRole("switch", { name: "Active offer" });
    expect(live).toBeEnabled();
    await user.click(live);
    await user.click(brand.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(mocks.patch).toHaveBeenCalled());
    const payload = mocks.patch.mock.calls[0][1] as FormData;
    expect(payload.get("disabled")).toBe("true");
    expect(payload.get("cashback_allowed")).toBeNull();
  });

  it("given a programme answered No > then the summary says so", () => {
    const brand = renderOffer({ cashback_allowed: false });

    expect(brand.getByText("Partner allows cashback")).toBeInTheDocument();
    expect(brand.getByText("No")).toBeInTheDocument();
  });
});

// #2890: every section saves through PATCH /admin/update-offer/:id, which only
// a Super Admin may call. Without canEdit no section offers Edit.
describe("FormOffer role gate (#2890)", () => {
  const NOTICE_EDIT = "Only a Super Admin can change this brand's details.";

  function renderOffer(canEdit?: boolean) {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(root(queryClient, form(), offer(), canEdit));
  }

  function editButtons() {
    return screen.queryAllByRole("button", { name: /^Edit$/ });
  }

  beforeEach(() => {
    cleanup();
    mocks.fetcher.mockReset().mockResolvedValue([]);
    mocks.get.mockReset().mockResolvedValue({ data: { data: [] } });
    mocks.patch.mockReset().mockResolvedValue({ data: {} });
    mocks.fetchOffers.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("given canEdit false > then no section offers Edit, one line says who can, and nothing is saved", () => {
    renderOffer(false);

    expect(editButtons()).toHaveLength(0);
    expect(screen.getByText(NOTICE_EDIT)).toBeInTheDocument();
    expect(mocks.patch).not.toHaveBeenCalled();
  });

  it("given canEdit omitted > then all seven sections offer Edit and no notice shows", () => {
    renderOffer();

    expect(editButtons()).toHaveLength(7);
    expect(screen.queryByText(NOTICE_EDIT)).toBeNull();
  });

  it("given canEdit true > then all seven sections offer Edit", () => {
    renderOffer(true);

    expect(editButtons()).toHaveLength(7);
  });

  it("given canEdit false > then the header says View offer and who edits, with no Editable fields chip", () => {
    renderOffer(false);

    expect(screen.queryByText("Edit offer")).toBeNull();
    expect(screen.getByText("View offer")).toBeInTheDocument();
    expect(screen.getByText("A Super Admin edits")).toBeInTheDocument();
    expect(screen.queryByText("Editable fields below")).toBeNull();
  });

  it("PIN: given canEdit omitted > then the header keeps Edit offer, You edit and the Editable fields chip", () => {
    renderOffer();

    expect(screen.getByText("Edit offer")).toBeInTheDocument();
    expect(screen.getByText("You edit")).toBeInTheDocument();
    expect(screen.getByText("Editable fields below")).toBeInTheDocument();
  });
});
