// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetcher: vi.fn() }));

vi.mock("@/lib/axios/client", () => ({
  fetcher: mocks.fetcher,
  default: { post: vi.fn(), put: vi.fn() },
}));
vi.mock("./FormCategory", () => ({ default: () => null }));
vi.mock("@/components/common/RemoteOrBlobImage", () => ({
  RemoteOrBlobImage: () => null,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ canMutateGlobal: true }),
}));

import CategoryTable from "./CategoryTable";

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CategoryTable),
    ),
  );
}

const categories = Array.from({ length: 12 }, (_, i) => ({
  _id: `cat-${i + 1}`,
  name: `Category ${String(i + 1).padStart(2, "0")}`,
  image: "",
  banner: "",
}));

function bodyRows() {
  const [, body] = screen.getAllByRole("rowgroup");
  return within(body).getAllByRole("row");
}

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: 1280,
  });
  mocks.fetcher.mockReset().mockResolvedValue(categories);
});

afterEach(() => {
  cleanup();
});

describe("CategoryTable search", () => {
  it("given a search with URL-reserved characters > then the query string is encoded", async () => {
    renderTable();
    await screen.findByText("Category 01");

    fireEvent.change(screen.getByPlaceholderText("Search"), {
      target: { value: "Kids & Toys #1?x=y" },
    });

    await waitFor(() =>
      expect(mocks.fetcher).toHaveBeenLastCalledWith(
        "/offer/admin/category/list?search=Kids%20%26%20Toys%20%231%3Fx%3Dy",
      ),
    );
  });

  it("given no search > then the unfiltered list is requested", async () => {
    renderTable();
    await screen.findByText("Category 01");
    expect(mocks.fetcher).toHaveBeenCalledWith("/offer/admin/category/list");
  });
});

describe("CategoryTable pagination", () => {
  it("given more than 10 categories > then 10 rows show per page and Next shows the rest", async () => {
    renderTable();
    await screen.findByText("Category 01");

    expect(bodyRows()).toHaveLength(10);
    expect(screen.queryByText("Category 11")).not.toBeInTheDocument();
    expect(screen.getByText("Total: 12 categories")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(bodyRows()).toHaveLength(2);
    expect(screen.getByText("Category 11")).toBeInTheDocument();
    // Row numbers continue across pages instead of restarting at 1.
    expect(within(bodyRows()[0]).getByText("11")).toBeInTheDocument();
  });

  it("given a new search on page 2 > then the list returns to page 1", async () => {
    renderTable();
    await screen.findByText("Category 01");
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Category 11")).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText("Search"), {
      target: { value: "Category" },
    });

    await waitFor(() =>
      expect(screen.getByText("Category 01")).toBeInTheDocument(),
    );
    expect(screen.queryByText("Category 11")).not.toBeInTheDocument();
  });
});
