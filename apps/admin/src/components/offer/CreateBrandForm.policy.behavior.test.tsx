// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import CreateBrandForm from "./CreateBrandForm";

const mocks = vi.hoisted(() => ({
  createBrandFromAffiliate: vi.fn(),
  fetcher: vi.fn(),
  push: vi.fn(),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    canAny: () => true,
    ready: true,
    role: "editor",
    rolesLoaded: true,
  }),
}));

vi.mock("@/hooks/useDataSession", () => ({
  useDataSession: () => ({ user: { email: "admin@gogocash.co" } }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    createBrandFromAffiliate: mocks.createBrandFromAffiliate,
    getFee: vi.fn().mockResolvedValue([{ system: 30 }]),
  },
}));

vi.mock("@/lib/axios/client", () => ({
  fetcher: mocks.fetcher,
}));

vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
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

function renderForm(queryClient: QueryClient) {
  return render(
    <QueryClientProvider client={queryClient}>
      <CreateBrandForm />
    </QueryClientProvider>,
  );
}

function policyTextarea(): HTMLTextAreaElement {
  const section = document.getElementById("create-brand-section-policy");
  const textarea = section?.querySelector("textarea");
  if (!(textarea instanceof HTMLTextAreaElement)) {
    throw new Error("Expected the template policy textarea to render");
  }
  return textarea;
}

describe("CreateBrandForm policy behavior", () => {
  beforeEach(() => {
    mocks.createBrandFromAffiliate.mockReset().mockResolvedValue(undefined);
    mocks.fetcher.mockReset();
    mocks.push.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  // 63 typed characters re-render the whole form per keystroke; with the
  // default per-event macrotask delay this hit vitest's 5s cap on slow
  // Cloud Build runners (build 99f519fb, 5085ms) while passing locally.
  // delay: null removes the per-keystroke wait; the raised timeout is
  // headroom for CI machines ~14x slower than a dev laptop.
  it(
    "adopts a delayed template, preserves an authored edit across refresh, and submits that exact text",
    { timeout: 15_000 },
    async () => {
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
        return Promise.resolve([]);
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const user = userEvent.setup({ delay: null });

      renderForm(queryClient);

      expect(
        screen.getByText(/No T&C configured for this category yet/i),
      ).toBeInTheDocument();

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

      await user.clear(policyTextarea());
      await user.type(policyTextarea(), "Admin-authored policy");

      const refreshPromise = queryClient.invalidateQueries({
        queryKey: ["policyList", "create-brand"],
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

      await user.type(screen.getByLabelText(/Brand name/i), "Policy Brand");
      await user.type(
        screen.getByLabelText(/Affiliate tracking URL/i),
        "https://merchant.example/track",
      );
      await user.click(screen.getByRole("button", { name: "Create brand" }));

      await waitFor(() => {
        expect(mocks.createBrandFromAffiliate).toHaveBeenCalledTimes(1);
      });
      const submitted = mocks.createBrandFromAffiliate.mock.calls[0]?.[0];
      expect(submitted).toBeInstanceOf(FormData);
      expect((submitted as FormData).get("custom_terms")).toBe(
        "Admin-authored policy",
      );
      expect((submitted as FormData).get("policy_category_id")).toBe("");
      // #503 PR-B — brand-type flag is wired into the create payload (default single brand).
      expect((submitted as FormData).get("is_platform")).toBe("false");
    },
  );

  // #4968 (founder decision, 1 Nov 2026): a new brand on a category's terms
  // follows the category, so the create stores no copy of the category text.
  it(
    "creates a brand on an unedited template with no stored copy",
    { timeout: 15_000 },
    async () => {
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
          return Promise.resolve([
            {
              category_id: "shopping",
              terms: {
                primary_locale: "en",
                translations: { en: "Configured policy" },
              },
            },
          ]);
        }
        return Promise.resolve([]);
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const user = userEvent.setup({ delay: null });

      renderForm(queryClient);
      await waitFor(() => {
        expect(policyTextarea()).toHaveValue("Configured policy");
      });
      await user.type(screen.getByLabelText(/Brand name/i), "Follow Brand");
      await user.type(
        screen.getByLabelText(/Affiliate tracking URL/i),
        "https://merchant.example/track",
      );
      await user.click(screen.getByRole("button", { name: "Create brand" }));

      await waitFor(() => {
        expect(mocks.createBrandFromAffiliate).toHaveBeenCalledTimes(1);
      });
      const submitted = mocks.createBrandFromAffiliate.mock
        .calls[0]?.[0] as FormData;
      expect(submitted.get("policy_category_id")).toBe("");
      expect(submitted.get("custom_terms")).toBe("");
    },
  );

  async function listsLoaded(queryClient: QueryClient) {
    await waitFor(() => {
      expect(
        queryClient.getQueryState(["policyList", "create-brand"])?.status,
      ).toBe("success");
      expect(
        queryClient.getQueryState(["getCategory", "create-brand-policy"])
          ?.status,
      ).toBe("success");
    });
  }

  async function createBrand(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByLabelText(/Brand name/i), "Terms Brand");
    await user.type(
      screen.getByLabelText(/Affiliate tracking URL/i),
      "https://merchant.example/track",
    );
    await user.click(screen.getByRole("button", { name: "Create brand" }));
    await waitFor(() => {
      expect(mocks.createBrandFromAffiliate).toHaveBeenCalledTimes(1);
    });
    return mocks.createBrandFromAffiliate.mock.calls[0]?.[0] as FormData;
  }

  // #4968 H1: the member app shows a category's English text first and never
  // its extra terms. A Thai-first preview with extra terms is what members
  // read only when it is stored, so it is.
  it(
    "creates a brand on an untouched template the app would show differently with that text stored (H1)",
    { timeout: 15_000 },
    async () => {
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
          return Promise.resolve([
            {
              category_id: "shopping",
              terms: {
                primary_locale: "th",
                translations: { th: "ข้อกำหนดช้อปปิ้ง", en: "Shopping terms" },
                additional_terms: { th: "ไม่รวมค่าส่ง" },
              },
            },
          ]);
        }
        return Promise.resolve([]);
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const user = userEvent.setup({ delay: null });

      renderForm(queryClient);
      await waitFor(() => {
        expect(policyTextarea()).toHaveValue(
          "ข้อกำหนดช้อปปิ้ง\n\nไม่รวมค่าส่ง",
        );
      });
      const submitted = await createBrand(user);

      expect(submitted.get("policy_category_id")).toBe("");
      expect(submitted.get("custom_terms")).toBe(
        "ข้อกำหนดช้อปปิ้ง\n\nไม่รวมค่าส่ง",
      );
    },
  );

  // #4968 F5: with no pick, a new brand follows its brand-category label's
  // category, so the preview and the comparison use that category.
  it(
    "previews and follows the brand-category label's category, not Shopping (F5)",
    { timeout: 15_000 },
    async () => {
      mocks.fetcher.mockImplementation((path: string) => {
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
        return Promise.resolve([]);
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const user = userEvent.setup({ delay: null });

      renderForm(queryClient);
      await waitFor(() => {
        expect(policyTextarea()).toHaveValue("Shopping terms");
      });
      await user.click(screen.getByRole("switch", { name: "Brand category" }));
      const label = await waitFor(() => {
        const select = document.getElementById(
          "create-brand-tag-brand-category",
        );
        if (!(select instanceof HTMLSelectElement)) {
          throw new Error("Expected the brand category tag select");
        }
        expect(select).not.toBeDisabled();
        return select;
      });
      await user.selectOptions(label, "Travel");
      await waitFor(() => {
        expect(policyTextarea()).toHaveValue("Travel terms");
      });
      const submitted = await createBrand(user);

      expect(submitted.get("policy_category_id")).toBe("");
      expect(submitted.get("custom_terms")).toBe("");
      expect(JSON.parse(String(submitted.get("offer_display_tags")))).toEqual(
        expect.objectContaining({
          brand_category_enabled: true,
          brand_category_label: "Travel",
        }),
      );
    },
  );

  // #4968 F3 (founder invariant): a brand on its own custom terms never loses
  // them, even when they equal its category's text.
  it(
    "creates a Custom Writing brand with its text as typed, even when it equals the category's text (F3)",
    { timeout: 15_000 },
    async () => {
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
          return Promise.resolve([
            {
              category_id: "shopping",
              terms: {
                primary_locale: "en",
                translations: { en: "Configured policy" },
              },
            },
          ]);
        }
        return Promise.resolve([]);
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const user = userEvent.setup({ delay: null });

      renderForm(queryClient);
      await listsLoaded(queryClient);
      await user.click(screen.getByRole("button", { name: "Custom Writing" }));
      await user.type(policyTextarea(), "Configured policy");
      const submitted = await createBrand(user);

      expect(submitted.get("policy_category_id")).toBe("custom");
      expect(submitted.get("custom_terms")).toBe("Configured policy");
    },
  );
});
