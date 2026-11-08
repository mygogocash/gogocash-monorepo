// @vitest-environment happy-dom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/user/UsersTable", () => ({
  default: () => <div data-testid="users-table" />,
}));
vi.mock("@/components/user/UsersManagementTabs", () => ({
  default: () => <div role="tablist" aria-label="Users management sections" />,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/users" }));

import UsersPage from "./page";

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("/users page chrome", () => {
  it("keeps the classic page as it is with the frame off", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    render(await UsersPage(props));

    expect(
      screen.getByRole("heading", { level: 2, name: "GoGoCash Users" }),
    ).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toBeTruthy();
    expect(
      screen.getByRole("tablist", { name: "Users management sections" }),
    ).toBeTruthy();
    expect(screen.getByTestId("users-table")).toBeTruthy();
  });

  it("drops the breadcrumb and the tab row and shows one H1 with the frame on", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    render(await UsersPage(props));

    expect(
      screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent),
    ).toEqual(["GoGoCash Users"]);
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByTestId("users-table")).toBeTruthy();
  });
});
