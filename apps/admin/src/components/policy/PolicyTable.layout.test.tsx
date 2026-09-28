// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PolicyTable from "./PolicyTable";

const apiMock = vi.hoisted(() => ({
  fetcher: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  patch: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({
  default: { post: apiMock.post, put: apiMock.put, patch: apiMock.patch },
  fetcher: apiMock.fetcher,
}));
vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    canMutateGlobal: true,
    countrySet: "all",
    isHq: true,
  }),
}));
vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PolicyTable />
    </QueryClientProvider>,
  );
}

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

beforeEach(() => {
  apiMock.fetcher.mockImplementation(async (path: string) => {
    if (path === "/offer/admin/category/list") {
      return [
        {
          _id: "507f1f77bcf86cd799439011",
          name: "Travel Deals",
          icon_key: "travel",
          lifecycle_status: "active",
          revision: 7,
        },
      ];
    }
    if (path === "/policy/category-list") {
      return [
        {
          category_id: "507f1f77bcf86cd799439011",
          terms: {
            primary_locale: "en",
            translations: { en: "Old terms" },
            content_source: "custom",
          },
        },
      ];
    }
    throw new Error(`Unexpected fetch: ${path}`);
  });
});

afterEach(() => {
  setViewport(1280);
  cleanup();
});

describe("PolicyTable list layout", () => {
  it("given a phone-width container > then each category is a card, not a table row", async () => {
    setViewport(800);
    renderTable();
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("Travel Deals")).toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("given a desktop-width container > then the table is still shown", async () => {
    setViewport(1280);
    renderTable();
    await waitFor(() => {
      expect(
        screen.getByRole("columnheader", { name: "Category" }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });
});
