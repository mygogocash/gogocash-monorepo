// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #2608 — repairing a friend's recorded inviter from their member page.
 * Preview first, a reason always, the server's refusal shown as written, and
 * an undo on every standing repair.
 */

const api = vi.hoisted(() => ({
  getAttributionRepairs: vi.fn(),
  previewAttributionRepair: vi.fn(),
  applyAttributionRepair: vi.fn(),
  undoAttributionRepair: vi.fn(),
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string | undefined,
}));

vi.mock("@/lib/api/referralRepairApi", () => api);
vi.mock("react-hot-toast", () => ({ default: toast }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ apiRole: perms.apiRole }),
}));

import InviterRepairPanel from "./InviterRepairPanel";

const FRIEND = "507f1f77bcf86cd799439022";

const allowedPreview = {
  friend: { id: FRIEND, username: "friend" },
  current_inviter: null,
  proposed_inviter: { id: "inv-1", username: "Somchai" },
  credited: { count: 0, total: 0 },
  allowed: true,
  blocked: null,
  effects: {
    pays_now: 0,
    future_paying_conversions: 10,
    summary: [
      "Nothing is paid now. Purchases already settled are not reopened.",
    ],
  },
};

const SUPERADMIN_ONLY = "Only a Super Admin can apply or undo a repair.";
const STANDING_REPAIR = {
  id: "r1",
  seq: 1,
  action: "set",
  friend_id: FRIEND,
  from_inviter: null,
  to_inviter: "inv-1",
  actor_label: "ops@gogocash.co",
  reason: "Ticket 4411",
  occurred_at: "2026-09-28T03:00:00.000Z",
  reverts: null,
  hash_ok: true,
  undone: false,
};

function renderPanel() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <InviterRepairPanel friendId={FRIEND} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  perms.apiRole = "superadmin";
  api.getAttributionRepairs.mockResolvedValue([]);
});
afterEach(cleanup);

describe("InviterRepairPanel", () => {
  it("previews the effects before anything can be applied", async () => {
    api.previewAttributionRepair.mockResolvedValue(allowedPreview);
    renderPanel();
    const user = userEvent.setup();

    expect(screen.queryByRole("button", { name: /apply repair/i })).toBeNull();
    await user.type(screen.getByLabelText(/inviter id or code/i), "ABC123");
    await user.click(screen.getByRole("button", { name: /preview/i }));

    expect(api.previewAttributionRepair).toHaveBeenCalledWith(FRIEND, "ABC123");
    expect(await screen.findByText(/Somchai/)).toBeTruthy();
    expect(screen.getByText(/Nothing is paid now/)).toBeTruthy();
  });

  it("will not apply without a reason, then sends it", async () => {
    api.previewAttributionRepair.mockResolvedValue(allowedPreview);
    api.applyAttributionRepair.mockResolvedValue({ status: "applied" });
    renderPanel();
    const user = userEvent.setup();

    await user.type(screen.getByLabelText(/inviter id or code/i), "ABC123");
    await user.click(screen.getByRole("button", { name: /preview/i }));
    const apply = await screen.findByRole("button", { name: /apply repair/i });
    expect((apply as HTMLButtonElement).disabled).toBe(true);

    await user.type(screen.getByLabelText(/reason/i), "Ticket 4411");
    expect((apply as HTMLButtonElement).disabled).toBe(false);
    await user.click(apply);

    await waitFor(() =>
      expect(api.applyAttributionRepair).toHaveBeenCalledWith(FRIEND, {
        inviter: "ABC123",
        reason: "Ticket 4411",
      }),
    );
    expect(toast.success).toHaveBeenCalled();
  });

  it("shows a blocked preview's reason and offers no apply", async () => {
    api.previewAttributionRepair.mockResolvedValue({
      ...allowedPreview,
      allowed: false,
      credited: { count: 2, total: 42 },
      blocked: {
        code: "rewards_already_credited",
        message: "Referral rewards have already been credited for this friend.",
      },
    });
    renderPanel();
    const user = userEvent.setup();

    await user.type(screen.getByLabelText(/inviter id or code/i), "ABC123");
    await user.click(screen.getByRole("button", { name: /preview/i }));

    expect(
      await screen.findByText(/already been credited for this friend/),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /apply repair/i })).toBeNull();
  });

  it("surfaces the server's refusal instead of a generic message", async () => {
    api.previewAttributionRepair.mockResolvedValue(allowedPreview);
    api.applyAttributionRepair.mockRejectedValue({
      isAxiosError: true,
      response: {
        status: 409,
        data: {
          message:
            "This friend's inviter changed while the repair was being made.",
        },
      },
    });
    renderPanel();
    const user = userEvent.setup();

    await user.type(screen.getByLabelText(/inviter id or code/i), "ABC123");
    await user.click(screen.getByRole("button", { name: /preview/i }));
    await user.type(await screen.findByLabelText(/reason/i), "Ticket 4411");
    await user.click(screen.getByRole("button", { name: /apply repair/i }));

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(String(toast.error.mock.calls[0][0])).toMatch(/inviter changed/);
  });

  it("lists history and undoes a standing repair with a reason", async () => {
    api.getAttributionRepairs.mockResolvedValue([
      {
        id: "r1",
        seq: 1,
        action: "set",
        friend_id: FRIEND,
        from_inviter: null,
        to_inviter: "inv-1",
        actor_label: "ops@gogocash.co",
        reason: "Ticket 4411",
        occurred_at: "2026-09-28T03:00:00.000Z",
        reverts: null,
        hash_ok: true,
        undone: false,
      },
    ]);
    api.undoAttributionRepair.mockResolvedValue({ status: "undone" });
    renderPanel();
    const user = userEvent.setup();

    expect(await screen.findByText(/Ticket 4411/)).toBeTruthy();
    const undo = screen.getByRole("button", { name: /^undo$/i });
    expect((undo as HTMLButtonElement).disabled).toBe(true);
    await user.type(screen.getByLabelText(/undo reason/i), "Wrong member");
    await user.click(undo);

    await waitFor(() =>
      expect(api.undoAttributionRepair).toHaveBeenCalledWith(
        "r1",
        "Wrong member",
      ),
    );
  });
});

describe("InviterRepairPanel role gate (#2608 D17)", () => {
  // 27 RED: main has no notice and shows Apply to every role
  it("given an Admin (approver) > can preview, is told only a Super Admin applies, and gets no Apply", async () => {
    perms.apiRole = "approver";
    api.previewAttributionRepair.mockResolvedValue(allowedPreview);
    renderPanel();
    const user = userEvent.setup();

    expect(screen.getByText(SUPERADMIN_ONLY)).toBeTruthy();
    await user.type(screen.getByLabelText(/inviter id or code/i), "ABC123");
    await user.click(screen.getByRole("button", { name: /preview/i }));

    expect(await screen.findByText(/Somchai/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /apply repair/i })).toBeNull();
    expect(screen.queryByLabelText(/reason \(required\)/i)).toBeNull();
  });

  // 28 RED: main shows Undo
  it("given an Admin > lists a standing repair with no Undo", async () => {
    perms.apiRole = "admin";
    api.getAttributionRepairs.mockResolvedValue([STANDING_REPAIR]);
    renderPanel();

    expect(await screen.findByText(/Ticket 4411/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^undo$/i })).toBeNull();
    expect(screen.queryByLabelText(/undo reason/i)).toBeNull();
  });

  // 29 RED: main shows both
  it("given no role on the session > offers neither write", async () => {
    perms.apiRole = undefined;
    api.getAttributionRepairs.mockResolvedValue([STANDING_REPAIR]);
    api.previewAttributionRepair.mockResolvedValue(allowedPreview);
    renderPanel();
    const user = userEvent.setup();

    expect(await screen.findByText(/Ticket 4411/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^undo$/i })).toBeNull();
    await user.type(screen.getByLabelText(/inviter id or code/i), "ABC123");
    await user.click(screen.getByRole("button", { name: /preview/i }));
    expect(await screen.findByText(/Somchai/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /apply repair/i })).toBeNull();
  });

  // 30 GREEN on main (boundary: the UI's super_admin id)
  it("given the UI's super_admin id > offers Apply as for the API's superadmin", async () => {
    perms.apiRole = "super_admin";
    api.previewAttributionRepair.mockResolvedValue(allowedPreview);
    renderPanel();
    const user = userEvent.setup();

    expect(screen.queryByText(SUPERADMIN_ONLY)).toBeNull();
    await user.type(screen.getByLabelText(/inviter id or code/i), "ABC123");
    await user.click(screen.getByRole("button", { name: /preview/i }));
    expect(
      await screen.findByRole("button", { name: /apply repair/i }),
    ).toBeTruthy();
  });
});
