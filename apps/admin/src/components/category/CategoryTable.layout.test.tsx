// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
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

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

beforeEach(() => {
  mocks.fetcher
    .mockReset()
    .mockResolvedValue([
      { _id: "cat-1", name: "Shopping", image: "", banner: "" },
    ]);
});

afterEach(() => {
  setViewport(1280);
  cleanup();
});

describe("CategoryTable list layout", () => {
  it("given a phone-width container > then each category is a card, not a table row", async () => {
    setViewport(800);
    renderTable();
    expect(await screen.findByRole("article")).toBeInTheDocument();
    expect(screen.getByText("Shopping")).toBeInTheDocument();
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

  it("given the row Actions menu > then Delete is not offered", async () => {
    setViewport(1280);
    renderTable();
    await userEvent.click(
      await screen.findByRole("button", { name: /actions/i }),
    );
    expect(screen.getByRole("menuitem", { name: "Edit" })).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Delete" }),
    ).not.toBeInTheDocument();
  });
});
