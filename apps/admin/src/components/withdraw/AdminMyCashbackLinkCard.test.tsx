// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const requestAdminMyCashbackClaim = vi.hoisted(() => vi.fn());
const verifyAdminMyCashbackClaim = vi.hoisted(() => vi.fn());
// Default operator: a custom role holding withdraw:approve, which the API
// admits to `@Roles('approver') @RequirePermission('withdraw:approve')`.
const permissionState = vi.hoisted(() => ({
  apiRole: "ops_lead" as string | undefined,
  can: (permission: string): boolean => permission === "withdraw:approve",
  isHq: true,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: permissionState.apiRole,
    can: (permission: string) => permissionState.can(permission),
    isHq: permissionState.isHq,
  }),
}));

vi.mock("@/lib/api/adminMyCashbackClaimApi", () => ({
  requestAdminMyCashbackClaim,
  verifyAdminMyCashbackClaim,
}));

vi.mock("react-hot-toast", () => ({
  default: { error: vi.fn(), success: vi.fn() },
}));

import toast from "react-hot-toast";
import AdminMyCashbackLinkCard from "./AdminMyCashbackLinkCard";

describe("AdminMyCashbackLinkCard", () => {
  beforeEach(() => {
    requestAdminMyCashbackClaim.mockReset();
    verifyAdminMyCashbackClaim.mockReset();
    permissionState.apiRole = "ops_lead";
    permissionState.can = (permission: string) =>
      permission === "withdraw:approve";
    permissionState.isHq = true;
  });
  afterEach(() => cleanup());

  it("hides the form when the member is already linked", () => {
    render(
      <AdminMyCashbackLinkCard
        userId="u-1"
        linked
        onLinked={() => undefined}
      />,
    );
    expect(screen.queryByText(/Link MyCashback account/i)).toBeNull();
  });

  it("hides the form when the operator is not HQ", () => {
    permissionState.isHq = false;
    render(
      <AdminMyCashbackLinkCard
        userId="u-1"
        linked={false}
        onLinked={() => undefined}
      />,
    );
    expect(screen.queryByText(/Link MyCashback account/i)).toBeNull();
  });

  it("hides the form when the operator cannot approve withdrawals", () => {
    permissionState.can = (_permission: string): boolean => false;
    render(
      <AdminMyCashbackLinkCard
        userId="u-1"
        linked={false}
        onLinked={() => undefined}
      />,
    );
    expect(screen.queryByText(/Link MyCashback account/i)).toBeNull();
  });

  // #3113: Super Admin and Admin no longer list withdraw:approve, but the API
  // still admits them to the claim routes by rank. The Accountant holds the
  // permission yet ranks as viewer there, so the API refuses it.
  it.each(["superadmin", "super_admin", "approver", "admin"])(
    "shows the form to %s on rank alone, as the API does",
    (apiRole) => {
      permissionState.apiRole = apiRole;
      permissionState.can = () => false;
      render(
        <AdminMyCashbackLinkCard
          userId="u-1"
          linked={false}
          onLinked={() => undefined}
        />,
      );
      expect(screen.getByText(/Link MyCashback account/i)).toBeInTheDocument();
    },
  );

  it("hides the form from the Accountant, whom the API refuses on rank", () => {
    permissionState.apiRole = "accountant";
    permissionState.can = (permission: string) =>
      permission === "withdraw:approve";
    render(
      <AdminMyCashbackLinkCard
        userId="u-1"
        linked={false}
        onLinked={() => undefined}
      />,
    );
    expect(screen.queryByText(/Link MyCashback account/i)).toBeNull();
  });

  it("sends OTP then links without calling member claim routes", async () => {
    requestAdminMyCashbackClaim.mockResolvedValue({
      success: true,
      message: "Verification code sent to o***@gogocash.co.",
    });
    verifyAdminMyCashbackClaim.mockResolvedValue({
      success: true,
      linked: ["507f1f77bcf86cd799439012"],
      conflicted: [],
      alreadyLinked: [],
    });
    const onLinked = vi.fn();
    render(
      <AdminMyCashbackLinkCard
        userId="u-1"
        linked={false}
        onLinked={onLinked}
      />,
    );

    fireEvent.change(screen.getByLabelText(/MyCashback email/i), {
      target: { value: "owner@gogocash.co" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Send OTP/i }));
    await waitFor(() =>
      expect(requestAdminMyCashbackClaim).toHaveBeenCalledWith({
        userId: "u-1",
        channel: "email",
        target: "owner@gogocash.co",
      }),
    );

    fireEvent.change(screen.getByPlaceholderText("OTP"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Link$/i }));
    await waitFor(() =>
      expect(verifyAdminMyCashbackClaim).toHaveBeenCalledWith({
        userId: "u-1",
        channel: "email",
        target: "owner@gogocash.co",
        code: "123456",
      }),
    );
    expect(onLinked).toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalled();
    expect(JSON.stringify(requestAdminMyCashbackClaim.mock.calls)).not.toMatch(
      /\/user\/mycashback\/claim/,
    );
  });

  it("verifies on form submit so Enter in the OTP field links instead of re-sending", async () => {
    verifyAdminMyCashbackClaim.mockResolvedValue({
      success: true,
      linked: ["507f1f77bcf86cd799439012"],
      conflicted: [],
      alreadyLinked: [],
    });
    render(
      <AdminMyCashbackLinkCard
        userId="u-1"
        linked={false}
        onLinked={() => undefined}
      />,
    );
    fireEvent.change(screen.getByLabelText(/MyCashback email/i), {
      target: { value: "owner@gogocash.co" },
    });
    fireEvent.change(screen.getByPlaceholderText("OTP"), {
      target: { value: "123456" },
    });
    const form = screen
      .getByRole("button", { name: /^Link$/i })
      .closest("form");
    expect(form).toBeTruthy();
    fireEvent.submit(form as HTMLFormElement);
    await waitFor(() =>
      expect(verifyAdminMyCashbackClaim).toHaveBeenCalledWith({
        userId: "u-1",
        channel: "email",
        target: "owner@gogocash.co",
        code: "123456",
      }),
    );
    expect(requestAdminMyCashbackClaim).not.toHaveBeenCalled();
  });

  it("shows the mock contact and OTP when the mock hint is on", () => {
    render(
      <AdminMyCashbackLinkCard
        userId="u2"
        linked={false}
        showMockOtpHint
        onLinked={() => undefined}
      />,
    );
    expect(screen.getByText(/mcb_2@example.com/)).toBeInTheDocument();
    expect(screen.getByText(/123456/)).toBeInTheDocument();
  });

  it("clears the OTP when the operator switches contact channel", () => {
    render(
      <AdminMyCashbackLinkCard
        userId="u-1"
        linked={false}
        onLinked={() => undefined}
      />,
    );
    fireEvent.change(screen.getByPlaceholderText("OTP"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("radio", { name: /^Phone$/i }));
    expect(screen.getByPlaceholderText("OTP")).toHaveValue("");
  });
});
