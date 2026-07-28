// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CreateBrandForm from "./CreateBrandForm";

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
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/api", () => ({
  apiClient: {
    createBrandFromAffiliate: vi.fn(),
    getFee: vi.fn().mockResolvedValue([{ system: 30 }]),
  },
}));
vi.mock("@/lib/axios/client", () => ({
  fetcher: vi.fn().mockResolvedValue([]),
}));

let activeQueryClient: QueryClient | null = null;

afterEach(() => {
  cleanup();
  activeQueryClient?.clear();
  activeQueryClient = null;
});

async function renderForm() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  activeQueryClient = queryClient;
  render(
    <QueryClientProvider client={queryClient}>
      <CreateBrandForm />
    </QueryClientProvider>,
  );
  // Keep happy-dom alive until every mount-time query has committed.
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
}

// #517 — the GoGoCash app tracking link is the OLD manual mapping; it must be
// auto-generated from the affiliate URL, not typed by the admin.
describe("CreateBrandForm app-deeplink auto-generation (#517)", () => {
  it("no longer renders a manual GoGoCash app tracking link input", async () => {
    await renderForm();
    // The manual field carried this exact id; it must be gone.
    expect(document.getElementById("create-brand-app-deeplink")).toBeNull();
  });

  it("keeps the required Affiliate tracking URL input", async () => {
    await renderForm();
    expect(document.getElementById("create-brand-tracking")).not.toBeNull();
  });

  it("tells the admin the app link is auto-generated", async () => {
    await renderForm();
    // Mentioned in both the section note and the form header — either is fine.
    expect(screen.getAllByText(/auto-generated/i).length).toBeGreaterThan(0);
  });
});
