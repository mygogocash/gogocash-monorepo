// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * #4365 (BE-26): the API takes a brand's categories from the category list
 * and refuses any other with "Pick a category from the list.". The classic
 * Create Brand form used to send free text ("Shopping" by default), so it
 * now offers the list's categories to pick and sends only those.
 */
const mocks = vi.hoisted(() => ({
  createCanonicalBrand: vi.fn(),
  fetcher: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("react-hot-toast", () => ({
  default: { error: mocks.toastError, success: mocks.toastSuccess },
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: "admin",
    can: () => true,
    canMutateGlobal: true,
    countrySet: "all",
  }),
}));
vi.mock("@/lib/api", () => ({
  apiClient: {
    createCanonicalBrand: mocks.createCanonicalBrand,
    getAffiliateIntegrationCandidates: vi.fn(async () => []),
  },
}));
vi.mock("@/lib/axios/client", () => ({ fetcher: mocks.fetcher }));
vi.mock("@/lib/api/featureStatusApi", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/featureStatusApi")>();
  return { ...actual, useFeatureStatus: () => ({ data: [] }) };
});

import BrandFirstCreateForm from "./BrandFirstCreateForm";

function category(id: string, name: string) {
  return {
    _id: id,
    name,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

const LIST = [
  category("c1", "Fashion"),
  category("c2", "Shopping"),
  category("c3", "Travel"),
];

function renderForm() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <BrandFirstCreateForm />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByPlaceholderText("e.g. Shopee"), {
    target: { value: "Shopee" },
  });
  fireEvent.change(screen.getByLabelText(/Square logo/), {
    target: { files: [new File(["x"], "logo.png", { type: "image/png" })] },
  });
}

function categoryPicker() {
  return within(screen.getByRole("group", { name: "Categories" }));
}

async function submitAndReadCategories(): Promise<unknown> {
  fireEvent.submit(
    screen.getByRole("button", { name: "Create Brand" }).closest("form")!,
  );
  await waitFor(() => expect(mocks.createCanonicalBrand).toHaveBeenCalled());
  const formData = mocks.createCanonicalBrand.mock.calls[0][0] as FormData;
  return JSON.parse(String(formData.get("categories")));
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("BrandFirstCreateForm categories come from the category list (#4365)", () => {
  it("offers each listed category, with Shopping picked when the list has it", async () => {
    mocks.fetcher.mockResolvedValue(LIST);
    mocks.createCanonicalBrand.mockResolvedValue({ _id: "b1" });
    renderForm();

    const shopping = (await categoryPicker().findByRole("checkbox", {
      name: "Shopping",
    })) as HTMLInputElement;
    expect(shopping.checked).toBe(true);
    expect(
      (
        categoryPicker().getByRole("checkbox", {
          name: "Fashion",
        }) as HTMLInputElement
      ).checked,
    ).toBe(false);
    expect(mocks.fetcher).toHaveBeenCalledWith("/offer/admin/category/list");
    expect(screen.queryByPlaceholderText("Shopping, Fashion")).toBeNull();

    await expect(submitAndReadCategories()).resolves.toEqual(["Shopping"]);
  });

  it("sends the picked categories as the list names them, in the list order", async () => {
    mocks.fetcher.mockResolvedValue(LIST);
    mocks.createCanonicalBrand.mockResolvedValue({ _id: "b1" });
    renderForm();

    fireEvent.click(
      await categoryPicker().findByRole("checkbox", { name: "Travel" }),
    );
    fireEvent.click(
      categoryPicker().getByRole("checkbox", { name: "Fashion" }),
    );
    fireEvent.click(
      categoryPicker().getByRole("checkbox", { name: "Shopping" }),
    );

    await expect(submitAndReadCategories()).resolves.toEqual([
      "Fashion",
      "Travel",
    ]);
  });

  it("never sends a category the list does not have", async () => {
    mocks.fetcher.mockResolvedValue([category("c1", "Fashion")]);
    mocks.createCanonicalBrand.mockResolvedValue({ _id: "b1" });
    renderForm();

    const fashion = (await categoryPicker().findByRole("checkbox", {
      name: "Fashion",
    })) as HTMLInputElement;
    expect(fashion.checked).toBe(false);

    await expect(submitAndReadCategories()).resolves.toEqual([]);
  });

  // Review round 1, finding 8: the states are announced, a failed read can be
  // retried, and the form never creates a brand with no category without
  // saying so.
  it("announces the loading line and does not create the brand while the list loads", async () => {
    mocks.fetcher.mockReturnValue(new Promise(() => {}));
    renderForm();

    expect(categoryPicker().getByRole("status")).toHaveTextContent(
      "Loading categories…",
    );

    fireEvent.submit(
      screen.getByRole("button", { name: "Create Brand" }).closest("form")!,
    );

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Wait for the category list to load, then create the brand.",
      ),
    );
    expect(mocks.createCanonicalBrand).not.toHaveBeenCalled();
  });

  it("announces a failed list read, does not create the brand, and offers Retry", async () => {
    mocks.fetcher.mockRejectedValueOnce(new Error("503"));
    mocks.fetcher.mockResolvedValue(LIST);
    mocks.createCanonicalBrand.mockResolvedValue({ _id: "b1" });
    renderForm();

    const alert = await categoryPicker().findByRole("alert");
    expect(alert).toHaveTextContent(
      "The category list cannot be read right now.",
    );

    fireEvent.submit(
      screen.getByRole("button", { name: "Create Brand" }).closest("form")!,
    );
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "The category list cannot be read, so the brand would have no category. Press Retry, then create the brand.",
      ),
    );
    expect(mocks.createCanonicalBrand).not.toHaveBeenCalled();

    fireEvent.click(categoryPicker().getByRole("button", { name: "Retry" }));

    const shopping = (await categoryPicker().findByRole("checkbox", {
      name: "Shopping",
    })) as HTMLInputElement;
    expect(shopping.checked).toBe(true);
    await expect(submitAndReadCategories()).resolves.toEqual(["Shopping"]);
  });

  it("says when the list is empty", async () => {
    mocks.fetcher.mockResolvedValue([]);
    renderForm();

    expect(
      await categoryPicker().findByText(
        "No categories yet. Add one in Category first.",
      ),
    ).toBeInTheDocument();
  });
});
