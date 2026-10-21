// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PartnerListAcceptPreview, PartnerListStatus } from "@/types/api";

const mocks = vi.hoisted(() => ({
  getPartnerLists: vi.fn(),
  postPartnerListAcceptPreview: vi.fn(),
  postPartnerListAccept: vi.fn(),
  permissions: {
    apiRole: "superadmin" as string | undefined,
    role: "super_admin",
  },
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getPartnerLists: mocks.getPartnerLists,
  postPartnerListAcceptPreview: mocks.postPartnerListAcceptPreview,
  postPartnerListAccept: mocks.postPartnerListAccept,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: mocks.permissions.apiRole,
    role: mocks.permissions.role,
    can: () => true,
    ready: true,
    rolesLoaded: true,
    countrySet: "all",
  }),
}));

vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

import PartnerListGuardPanel from "./PartnerListGuardPanel";

const REFUSED_AT = "2026-10-20T22:03:00.000Z";

function involve(
  overrides: Partial<PartnerListStatus> = {},
): PartnerListStatus {
  return {
    source: "involve",
    partner: "Involve",
    last_good_count: 141,
    last_good_at: "2026-10-01T22:00:00.000Z",
    minimum_count: 113,
    refused: { count: 112, at: REFUSED_AT, why: "short_list" },
    can_accept: true,
    cannot_accept_reason: null,
    last_accepted: null,
    ...overrides,
  };
}

function optimiseClear(): PartnerListStatus {
  return {
    source: "optimise",
    partner: "Optimise",
    last_good_count: 40,
    last_good_at: "2026-10-20T22:10:00.000Z",
    minimum_count: 32,
    refused: null,
    can_accept: false,
    cannot_accept_reason: "nothing_refused",
    last_accepted: null,
  };
}

function preview(): PartnerListAcceptPreview {
  return {
    ...involve(),
    accept: {
      refused_count: 112,
      refused_at: REFUSED_AT,
      new_last_good_count: 112,
      new_minimum_count: 90,
    },
  };
}

function renderPanel() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <PartnerListGuardPanel />
    </QueryClientProvider>,
  );
}

const REASON = "Involve confirmed 29 brands left the network.";

describe("PartnerListGuardPanel (#3112 accept this list)", () => {
  beforeEach(() => {
    mocks.getPartnerLists.mockReset();
    mocks.postPartnerListAcceptPreview.mockReset();
    mocks.postPartnerListAccept.mockReset();
    mocks.permissions.apiRole = "superadmin";
    mocks.permissions.role = "super_admin";
  });

  afterEach(() => cleanup());

  it("shows every admin that the guard refused a short list and hid nothing", async () => {
    mocks.permissions.apiRole = "approver";
    mocks.permissions.role = "admin";
    mocks.getPartnerLists.mockResolvedValue({
      data: [involve(), optimiseClear()],
    });
    renderPanel();

    expect(
      await screen.findByText(
        "Involve's last list looked short, so no brand was hidden",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/Refused list: 112 brands/)).toBeInTheDocument();
    expect(screen.getByText(/Last good list: 141 brands/)).toBeInTheDocument();
    // A partner with nothing refused gets no card.
    expect(screen.queryByText(/Optimise's last list/)).toBeNull();
  });

  it("hides the accept action from everyone below super admin", async () => {
    for (const [apiRole, role] of [
      ["approver", "admin"],
      ["support", "editor"],
      ["viewer", "viewer"],
      [undefined, "catalogue-ops"],
    ] as const) {
      mocks.permissions.apiRole = apiRole;
      mocks.permissions.role = role;
      mocks.getPartnerLists.mockResolvedValue({ data: [involve()] });
      renderPanel();

      expect(
        await screen.findByText(/a super admin can accept this list/i),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "Accept this list" }),
      ).toBeNull();
      cleanup();
    }
    expect(mocks.postPartnerListAcceptPreview).not.toHaveBeenCalled();
  });

  it("lets a super admin preview, then accept with a reason", async () => {
    mocks.getPartnerLists.mockResolvedValue({ data: [involve()] });
    mocks.postPartnerListAcceptPreview.mockResolvedValue(preview());
    mocks.postPartnerListAccept.mockResolvedValue({
      status: "accepted",
      source: "involve",
      last_good_count: 112,
      previous_last_good_count: 141,
      accepted_at: "2026-10-21T03:00:00.000Z",
      accepted_by_label: "owner",
    });
    const user = userEvent.setup();
    renderPanel();

    await user.click(
      await screen.findByRole("button", { name: "Accept this list" }),
    );
    expect(mocks.postPartnerListAcceptPreview).toHaveBeenCalledWith("involve");
    expect(
      await screen.findByText(
        /makes 112 brands the last good list \(was 141\)/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/at least 90 brands/)).toBeInTheDocument();
    expect(
      screen.getByText(/Nothing is hidden or shown now/),
    ).toBeInTheDocument();

    const confirm = screen.getByRole("button", { name: "Accept 112 brands" });
    // A reason is required before the confirm is enabled.
    expect(confirm).toBeDisabled();
    await user.type(
      screen.getByRole("textbox", { name: "Why is this the new normal?" }),
      "too short",
    );
    expect(confirm).toBeDisabled();
    await user.clear(
      screen.getByRole("textbox", { name: "Why is this the new normal?" }),
    );
    await user.type(
      screen.getByRole("textbox", { name: "Why is this the new normal?" }),
      REASON,
    );
    expect(confirm).toBeEnabled();
    expect(mocks.postPartnerListAccept).not.toHaveBeenCalled();

    await user.click(confirm);

    expect(mocks.postPartnerListAccept).toHaveBeenCalledWith("involve", {
      reason: REASON,
      confirm: true,
      refused_at: REFUSED_AT,
      refused_count: 112,
    });
  });

  it("never offers to accept a list cut short at its page budget, even to a super admin", async () => {
    mocks.getPartnerLists.mockResolvedValue({
      data: [
        involve({
          refused: { count: 60, at: REFUSED_AT, why: "feed_incomplete" },
          can_accept: false,
          cannot_accept_reason: "feed_incomplete",
        }),
      ],
    });
    renderPanel();

    expect(
      await screen.findByText(
        "Involve's last list stopped early, so no brand was hidden",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/cannot be accepted/)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Accept this list" }),
    ).toBeNull();
  });

  it("renders nothing while no partner list is refused", async () => {
    mocks.getPartnerLists.mockResolvedValue({ data: [optimiseClear()] });
    const { container } = renderPanel();
    await vi.waitFor(() =>
      expect(mocks.getPartnerLists).toHaveBeenCalledTimes(1),
    );
    expect(container.textContent).toBe("");
  });
});
