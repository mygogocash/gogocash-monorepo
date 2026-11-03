// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AuthProviderAvailabilityMatrix from "./AuthProviderAvailabilityMatrix";

const roleState = vi.hoisted(() => ({ apiRole: "superadmin" as string }));
const apiMocks = vi.hoisted(() => ({
  getAuthProviderAvailability: vi.fn(),
  patchAuthProviderAvailability: vi.fn(),
  authProviderAvailabilityQueryKey: (market?: string) =>
    ["admin", "auth-provider-availability", market ?? "base"] as const,
}));
const toastMocks = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));

vi.mock("@/lib/api/adminModulesApi", () => apiMocks);
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: roleState.apiRole,
    can: () => true,
    canAny: () => true,
    ready: true,
    role: roleState.apiRole,
    rolesLoaded: true,
  }),
}));
vi.mock("react-hot-toast", () => ({ default: toastMocks }));

function renderMatrix(market?: string, queryClient?: QueryClient) {
  const client =
    queryClient ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  return render(
    <QueryClientProvider client={client}>
      <AuthProviderAvailabilityMatrix market={market} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  roleState.apiRole = "superadmin";
  apiMocks.getAuthProviderAvailability.mockReset().mockResolvedValue({});
  apiMocks.patchAuthProviderAvailability.mockReset().mockResolvedValue({});
  toastMocks.error.mockReset();
  toastMocks.success.mockReset();
});

afterEach(() => cleanup());

describe("AuthProviderAvailabilityMatrix", () => {
  /*
   * An unsupported cell must NOT be a disabled switch. A switch invites the
   * operator to flip it and conclude the feature is broken; the reason says the
   * shipped build cannot complete that flow, so the fix is a release, not a
   * retry.
   */
  it("renders unsupported cells as a reason rather than a toggle", async () => {
    renderMatrix();

    await waitFor(() =>
      expect(screen.getAllByText("Not supported").length).toBeGreaterThan(0),
    );
    // Telegram cannot complete natively on iOS, so there is no iOS/Telegram switch.
    expect(screen.queryByLabelText("Telegram on iOS")).toBeNull();
    expect(screen.getAllByText(/browser Login Widget/i).length).toBeGreaterThan(
      0,
    );
    // Google and LINE (native SDK since 2026-10-19) on iOS are real switches.
    expect(screen.getByLabelText("Google on iOS")).toBeTruthy();
    expect(screen.getByLabelText("LINE on iOS")).toBeTruthy();
  });

  /*
   * Unconfigured is a third state, not a synonym for off. The API omits
   * unconfigured cells so each client keeps its own compiled default; showing
   * them as plain "off" would tell the operator something false about what
   * members currently see.
   */
  it("marks a cell with no stored row as using the app default", async () => {
    renderMatrix();

    await waitFor(() =>
      expect(
        screen.getAllByText(/Not configured — app default/).length,
      ).toBeGreaterThan(0),
    );
  });

  it("sends only the cells that actually changed", async () => {
    apiMocks.getAuthProviderAvailability.mockResolvedValue({
      web: { google: true, line: true },
    });
    renderMatrix();

    const googleOnWeb = await screen.findByLabelText("Google on Website");
    await userEvent.click(googleOnWeb);
    await userEvent.click(screen.getByRole("button", { name: /^Save/ }));

    await waitFor(() =>
      expect(apiMocks.patchAuthProviderAvailability).toHaveBeenCalledWith([
        { platform: "web", provider: "google", enabled: false },
      ]),
    );
  });

  // Toggling back to the stored value is not a change. Sending it would put a
  // no-op in the audit trail that exists to explain real decisions.
  it("drops an edit that returns a cell to its stored value", async () => {
    apiMocks.getAuthProviderAvailability.mockResolvedValue({
      web: { google: true },
    });
    renderMatrix();

    const googleOnWeb = await screen.findByLabelText("Google on Website");
    await userEvent.click(googleOnWeb);
    await userEvent.click(googleOnWeb);

    expect(
      screen.getByRole("button", { name: /^Save/ }).getAttribute("disabled"),
    ).not.toBeNull();
  });

  /*
   * The 409 carries the App Store guideline that refused the write, and that
   * sentence is the only thing that makes the refusal actionable. A generic
   * "something went wrong" would leave the operator retrying the same illegal
   * state.
   */
  it("surfaces the rule text when the API refuses the write", async () => {
    apiMocks.getAuthProviderAvailability.mockResolvedValue({
      ios: { apple: true, google: false },
    });
    apiMocks.patchAuthProviderAvailability.mockRejectedValue({
      response: {
        status: 409,
        data: {
          message:
            "iOS cannot offer a third-party login service unless Sign in with Apple is also enabled (App Store Review Guideline 4.8).",
        },
      },
    });
    renderMatrix();

    await userEvent.click(await screen.findByLabelText("Google on iOS"));
    await userEvent.click(screen.getByRole("button", { name: /^Save/ }));

    await waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith(
        expect.stringContaining("Sign in with Apple"),
      ),
    );
  });

  /*
   * The client preview of the same rule, so the operator sees the problem before
   * pressing Save. Deliberately a preview only — the API refuses regardless,
   * because a client is not an authority.
   */
  it("warns before saving when the pending iOS state would violate 4.8", async () => {
    apiMocks.getAuthProviderAvailability.mockResolvedValue({
      ios: { apple: false },
    });
    renderMatrix();

    await userEvent.click(await screen.findByLabelText("Google on iOS"));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toMatch(/Guideline 4\.8/),
    );
  });

  it("country overlay save PATCHes with market and never omits it", async () => {
    apiMocks.getAuthProviderAvailability.mockResolvedValue({
      web: { google: true },
    });
    renderMatrix("VN");

    const googleOnWeb = await screen.findByLabelText("Google on Website");
    await userEvent.click(googleOnWeb);
    await userEvent.click(screen.getByRole("button", { name: /^Save/ }));

    await waitFor(() =>
      expect(apiMocks.patchAuthProviderAvailability).toHaveBeenCalledWith(
        [{ platform: "web", provider: "google", enabled: false }],
        "VN",
      ),
    );
    expect(apiMocks.getAuthProviderAvailability).toHaveBeenCalledWith("VN");
    expect(apiMocks.patchAuthProviderAvailability.mock.calls[0]).toHaveLength(
      2,
    );
  });

  it("keeps the base fetch distinct from a VN overlay so /auth-providers is not painted", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    renderMatrix("VN", queryClient);
    await waitFor(() =>
      expect(apiMocks.getAuthProviderAvailability).toHaveBeenCalledWith("VN"),
    );

    renderMatrix(undefined, queryClient);
    await waitFor(() =>
      expect(apiMocks.getAuthProviderAvailability).toHaveBeenCalledWith(
        undefined,
      ),
    );
  });

  it("lets a Super Admin whose role reads super_admin (the mock sign-in) edit", async () => {
    roleState.apiRole = "super_admin";
    renderMatrix();

    await waitFor(() =>
      expect(screen.getByLabelText("Google on Website")).toBeTruthy(),
    );
    expect(screen.queryByText(/requires the superadmin role/i)).toBeNull();
    expect(
      screen.getByLabelText("Google on Website").getAttribute("disabled"),
    ).toBeNull();
  });

  it("is read-only below superadmin, since the API would refuse the write", async () => {
    roleState.apiRole = "approver";
    renderMatrix();

    await waitFor(() =>
      expect(screen.getByText(/requires the superadmin role/i)).toBeTruthy(),
    );
    expect(
      screen.getByLabelText("Google on Website").getAttribute("disabled"),
    ).not.toBeNull();
  });
});
