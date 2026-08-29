// @vitest-environment happy-dom
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sessionState = vi.hoisted(() => ({
  data: {
    user: {
      name: "info",
      email: "info@gogocash.co",
      apiRole: "superadmin",
      role: "super_admin",
      scope: { kind: "hq" as const },
      countrySet: "all" as const,
    },
  },
}));

const getProfile = vi.hoisted(() => vi.fn());

vi.mock("next-auth/react", () => ({
  useSession: () => sessionState,
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getProfile,
  },
}));

import AdminIdentityCard, { formatAdminRoleLabel } from "./AdminIdentityCard";

afterEach(() => {
  cleanup();
  getProfile.mockReset();
});

describe("formatAdminRoleLabel", () => {
  it("maps API superadmin to Super Admin", () => {
    expect(formatAdminRoleLabel("superadmin")).toBe("Super Admin");
  });
});

describe("AdminIdentityCard", () => {
  beforeEach(() => {
    getProfile.mockResolvedValue({
      _id: "a1",
      username: "info",
      email: "info@gogocash.co",
      role: "superadmin",
      scope: { kind: "hq" },
      countrySet: "all",
    });
  });

  it("shows the signed-in admin, not the TailAdmin placeholder", async () => {
    render(<AdminIdentityCard />);

    expect(screen.getByText("info@gogocash.co")).toBeTruthy();
    expect(screen.queryByText("Musharof Chowdhury")).toBeNull();
    expect(screen.queryByText("randomuser@pimjo.com")).toBeNull();
    await waitFor(() => {
      expect(getProfile).toHaveBeenCalled();
    });
    expect(
      screen.getByRole("link", { name: "Account settings" }),
    ).toHaveAttribute("href", "/account-settings");
  });
});
