// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CreateBrandForm from "./CreateBrandForm";

const permissionsMock = vi.hoisted(() => ({
  canManageBrands: true,
  apiRole: "approver" as string | undefined,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) =>
      permission === "brands:manage" ? permissionsMock.canManageBrands : true,
    canAny: (permissions: string[]) =>
      permissions.some((permission) =>
        permission === "brands:manage" ? permissionsMock.canManageBrands : true,
      ),
    ready: true,
    apiRole: permissionsMock.apiRole,
    role: permissionsMock.canManageBrands ? "editor" : "viewer",
    rolesLoaded: true,
  }),
}));

vi.mock("@/hooks/useDataSession", () => ({
  useDataSession: () => ({ user: { email: "admin@gogocash.co" } }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    createBrandFromAffiliate: vi.fn(),
    // useSystemFeePercent queries the Fee Structure rate on mount.
    getFee: vi.fn().mockResolvedValue([{ system: 30 }]),
  },
}));

vi.mock("@/lib/axios/client", () => ({
  fetcher: vi.fn().mockResolvedValue([]),
}));

function renderForm() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CreateBrandForm />
    </QueryClientProvider>,
  );
}

describe("CreateBrandForm permissions", () => {
  afterEach(() => {
    cleanup();
    permissionsMock.canManageBrands = true;
    permissionsMock.apiRole = "approver";
  });

  // POST /offer needs approver, or a custom role with brands:manage (#2890).
  it("given support with brands:manage > then create is disabled, because the API needs approver", () => {
    permissionsMock.apiRole = "support";

    renderForm();

    expect(
      screen.getByText(/do not have permission to create brands/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create brand" })).toBeDisabled();
  });

  it("given an approver > then the form is editable", () => {
    permissionsMock.apiRole = "approver";

    const { container } = renderForm();

    expect(
      screen.queryByText(/do not have permission to create brands/i),
    ).toBeNull();
    expect(container.querySelector("form fieldset")).not.toBeDisabled();
  });

  it("given viewer access > then shows permission denied and disables create", () => {
    permissionsMock.canManageBrands = false;
    permissionsMock.apiRole = "viewer";

    renderForm();

    expect(
      screen.getByText(/do not have permission to create brands/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create brand" })).toBeDisabled();
  });
});
