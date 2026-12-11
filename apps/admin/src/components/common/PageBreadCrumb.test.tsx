// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import PageBreadcrumb from "./PageBreadCrumb";

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const PRODUCTION = "frame,auth,errors,account,admin-users";
const SKIN = "frame,classic-skin";

const WITHDRAW_DETAIL = [
  { label: "Home", href: "/" },
  { label: "Withdraw", href: "/withdraw" },
  { label: "Detail" },
];

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("PageBreadcrumb > without the classic skin", () => {
  it("given the production mix > then it draws the title and its Home trail as before", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", PRODUCTION);
    render(<PageBreadcrumb pageTitle="Withdraw" />);

    expect(
      screen.getByRole("heading", { level: 2, name: "Withdraw" }),
    ).toHaveClass("text-xl");
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute(
      "href",
      "/",
    );
  });
});

describe("PageBreadcrumb > the classic skin (classic-skin piece)", () => {
  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", SKIN));

  it("given a page > then its title is the kit's page title", () => {
    render(<PageBreadcrumb pageTitle="Withdraw" />);

    const title = screen.getByRole("heading", { level: 2, name: "Withdraw" });
    expect(title).toHaveClass("text-ggc-page-title", "text-ggc-ink");
    expect(title).not.toHaveClass("truncate");
  });

  it("given the default trail > then it draws none, as the frame's breadcrumb shows the place", () => {
    render(<PageBreadcrumb pageTitle="Withdraw" />);

    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("given a deeper trail > then one link leads back to the page above", () => {
    render(<PageBreadcrumb pageTitle="Detail" items={WITHDRAW_DETAIL} />);

    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAccessibleName("Back to Withdraw");
    expect(links[0]).toHaveAttribute("href", "/withdraw");
    // A 24px target at least (WCAG 2.5.8).
    expect(links[0]).toHaveClass("min-h-6");
  });

  it("given the page above runs a handler > then the back link runs it too", async () => {
    const onClick = vi.fn();
    render(
      <PageBreadcrumb
        pageTitle="Edit offer"
        items={[
          { label: "Home", href: "/" },
          { label: "Offers", href: "/offers", onClick },
          { label: "Edit offer" },
        ]}
      />,
    );

    await userEvent.click(screen.getByRole("link", { name: "Back to Offers" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["Home", [{ label: "Home", href: "/" }, { label: "Users" }]],
    ["a crumb with no link", [{ label: "Settings" }, { label: "Roles" }]],
  ])("given the page above is %s > then there is no back link", (_, items) => {
    render(<PageBreadcrumb pageTitle="Users" items={items} />);

    expect(screen.queryByRole("link")).toBeNull();
  });
});
