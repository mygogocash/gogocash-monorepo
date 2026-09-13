// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Permission } from "@/lib/rbac";
import { SidebarProvider } from "@/context/SidebarContext";

const permissionState = { can: (_p: Permission) => true };

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (p: Permission) => permissionState.can(p),
    canAny: () => true,
    ready: true,
    role: "admin",
    rolesLoaded: true,
  }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
}));

import AdminDockNav from "./AdminDockNav";

function setViewport(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
}

function renderDock() {
  return render(
    <SidebarProvider>
      <AdminDockNav />
    </SidebarProvider>,
  );
}

beforeEach(() => {
  permissionState.can = () => true;
});

afterEach(() => {
  setViewport(1280);
  cleanup();
});

describe("AdminDockNav", () => {
  it("given a phone-width container > then the dock shows Dashboard, Users, Brands, Withdraw, and More", async () => {
    setViewport(800);
    renderDock();
    const dock = await screen.findByRole("navigation", {
      name: "Daily shortcuts",
    });
    expect(dock).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Dashboard" })).toHaveAttribute(
      "href",
      "/dashboard",
    );
    expect(screen.getByRole("link", { name: "Users" })).toHaveAttribute(
      "href",
      "/users",
    );
    expect(screen.getByRole("link", { name: "Brands" })).toHaveAttribute(
      "href",
      "/brands",
    );
    expect(screen.getByRole("link", { name: "Withdraw" })).toHaveAttribute(
      "href",
      "/withdraw",
    );
    expect(screen.getByRole("button", { name: "More" })).toBeInTheDocument();
  });

  it("given a desktop-width container > then the dock is not shown", async () => {
    setViewport(1280);
    renderDock();
    await waitFor(() => {
      expect(
        screen.queryByRole("navigation", { name: "Daily shortcuts" }),
      ).not.toBeInTheDocument();
    });
  });

  it("given no users:view permission > then the Users slot is missing", async () => {
    permissionState.can = (p) => p !== "users:view";
    setViewport(800);
    renderDock();
    await screen.findByRole("navigation", { name: "Daily shortcuts" });
    expect(
      screen.queryByRole("link", { name: "Users" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Dashboard" })).toBeInTheDocument();
  });

  it("given More is tapped > then the overlay menu opens (right-edge More entry)", async () => {
    const user = userEvent.setup();
    setViewport(800);
    renderDock();
    const more = await screen.findByRole("button", { name: "More" });
    await user.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    // Dock More is the sole full-IA entry when the dock is visible (no hamburger).
    expect(
      screen.queryByRole("button", { name: "Toggle navigation sidebar" }),
    ).not.toBeInTheDocument();
    await user.click(more);
    expect(more).toHaveAttribute("aria-expanded", "false");
  });

  it("given the overlay is open > when a dock shortcut is tapped > then the overlay closes", async () => {
    const user = userEvent.setup();
    setViewport(800);
    renderDock();
    await user.click(await screen.findByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: "More" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await user.click(screen.getByRole("link", { name: "Dashboard" }));
    expect(screen.getByRole("button", { name: "More" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });
});
