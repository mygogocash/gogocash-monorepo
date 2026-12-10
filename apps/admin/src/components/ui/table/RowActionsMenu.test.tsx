// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import RowActionsMenu from "./RowActionsMenu";

/**
 * Every admin table used to build its own row menu, and every one of them put
 * that menu inside the table's side-scrolling box. A box that scrolls on one
 * axis clips the other, so each copy was one short list away from being cut
 * off — which is exactly how the quest list shipped it.
 *
 * This is the one menu they all use now. The portal is the whole point: what
 * these cases pin is that the menu leaves the scrolling box, and that it stops
 * existing the moment it should.
 */
afterEach(cleanup);

const actions = [
  { key: "edit", label: "Edit", onSelect: vi.fn() },
  {
    key: "clear",
    label: "Clear",
    onSelect: vi.fn(),
    tone: "destructive" as const,
  },
];

function Scrolled({ children }: { children: React.ReactNode }) {
  // Stands in for ADMIN_TABLE_SCROLL_CLASS, the container that does the damage.
  return <div style={{ overflowX: "auto" }}>{children}</div>;
}

describe("RowActionsMenu", () => {
  it("given a row > then only the trigger is on the page", () => {
    render(<RowActionsMenu actions={actions} />);

    expect(screen.getByRole("button", { name: /actions/i })).toBeTruthy();
    expect(screen.queryByRole("menuitem")).toBeNull();
  });

  it("given the trigger is pressed > then the menu opens", async () => {
    render(<RowActionsMenu actions={actions} />);

    await userEvent.click(screen.getByRole("button", { name: /actions/i }));

    expect(screen.getByRole("menuitem", { name: "Edit" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Clear" })).toBeTruthy();
  });

  it("given a scrolling ancestor > then the menu is rendered outside it", async () => {
    // The bug in one assertion. Inside the box, the menu gets clipped.
    const { container } = render(
      <Scrolled>
        <RowActionsMenu actions={actions} />
      </Scrolled>,
    );

    await userEvent.click(screen.getByRole("button", { name: /actions/i }));

    const menu = screen.getByRole("menu");
    expect(container.contains(menu)).toBe(false);
    expect(document.body.contains(menu)).toBe(true);
  });

  it("given an item is chosen > then it runs and the menu closes", async () => {
    const onSelect = vi.fn();
    render(
      <RowActionsMenu actions={[{ key: "edit", label: "Edit", onSelect }]} />,
    );

    await userEvent.click(screen.getByRole("button", { name: /actions/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit" }));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("given a disabled item > then choosing it does nothing", async () => {
    const onSelect = vi.fn();
    render(
      <RowActionsMenu
        actions={[{ key: "edit", label: "Edit", onSelect, disabled: true }]}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: /actions/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit" }));

    expect(onSelect).not.toHaveBeenCalled();
  });

  it("given an item with a destination > then it is a real link", async () => {
    // A link the operator can open in a new tab, not a button that navigates.
    render(
      <RowActionsMenu
        actions={[{ key: "edit", label: "Edit", href: "/quest/1/edit" }]}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: /actions/i }));

    expect(
      screen.getByRole("menuitem", { name: "Edit" }).getAttribute("href"),
    ).toBe("/quest/1/edit");
  });

  it("given a link that leaves admin > then it opens safely in a new tab", async () => {
    render(
      <RowActionsMenu
        actions={[
          {
            key: "app",
            label: "Open in App",
            href: "https://app.example.com/x",
            target: "_blank",
          },
        ]}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: /actions/i }));
    const item = screen.getByRole("menuitem", { name: "Open in App" });

    expect(item.getAttribute("target")).toBe("_blank");
    // Without this, the opened tab can reach back through window.opener.
    expect(item.getAttribute("rel")).toContain("noopener");
  });

  it("given Escape > then the menu closes", async () => {
    render(<RowActionsMenu actions={actions} />);

    await userEvent.click(screen.getByRole("button", { name: /actions/i }));
    await userEvent.keyboard("{Escape}");

    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("given a click outside > then the menu closes", async () => {
    render(
      <>
        <RowActionsMenu actions={actions} />
        <button type="button">elsewhere</button>
      </>,
    );

    await userEvent.click(screen.getByRole("button", { name: /actions/i }));
    await userEvent.click(screen.getByRole("button", { name: "elsewhere" }));

    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("given the page scrolls > then the menu closes rather than drifting", async () => {
    // It is position:fixed, so it would otherwise detach from its own row.
    render(<RowActionsMenu actions={actions} />);

    await userEvent.click(screen.getByRole("button", { name: /actions/i }));
    window.dispatchEvent(new Event("scroll"));

    // The listener fires synchronously; React's re-render does not.
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("given a hidden action > then it is not offered", async () => {
    render(
      <RowActionsMenu
        actions={[
          { key: "edit", label: "Edit" },
          { key: "gone", label: "Gone", hidden: true },
        ]}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: /actions/i }));

    expect(screen.queryByRole("menuitem", { name: "Gone" })).toBeNull();
  });

  it("given every action is hidden > then no trigger is offered at all", () => {
    // An Actions button that opens an empty box is worse than no button.
    render(
      <RowActionsMenu
        actions={[{ key: "gone", label: "Gone", hidden: true }]}
      />,
    );

    expect(screen.queryByRole("button", { name: /actions/i })).toBeNull();
  });

  it("given a disabled menu > then the trigger cannot be opened", async () => {
    render(<RowActionsMenu actions={actions} disabled />);

    const trigger = screen.getByRole("button", { name: /actions/i });
    expect(trigger.hasAttribute("disabled")).toBe(true);

    await userEvent.click(trigger);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  /**
   * Half the tables that host this menu also make the whole row clickable, so
   * the menu sits inside a click handler that means something else entirely. On
   * the withdraw queue that handler opens the payout modal: pressing Actions
   * opened the modal AND the menu at once, and because the menu is portalled at
   * a z-index above every modal layer it then floated over the dimmed backdrop.
   *
   * The click must stop at the menu. It is pinned on the ROOT rather than the
   * trigger because the portal is declared inside that root, so a menu-item
   * click propagates up the React tree through it as well — a trigger-only
   * guard fixes the press and leaves the choose broken.
   *
   * `AdminListCard` already does this for the mobile card path, which is why
   * only the desktop tables were affected.
   */
  it("given a clickable row ancestor > then pressing the trigger does not fire it", async () => {
    const onRowClick = vi.fn();
    render(
      // Stands in for the <tr onClick> every host table wraps this menu in.
      <div onClick={onRowClick}>
        <RowActionsMenu actions={actions} />
      </div>,
    );

    await userEvent.click(screen.getByRole("button", { name: /actions/i }));

    expect(screen.getByRole("menu")).toBeTruthy();
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("given a clickable row ancestor > then choosing an action does not fire it", async () => {
    const onRowClick = vi.fn();
    const onSelect = vi.fn();
    render(
      // Stands in for the <tr onClick> every host table wraps this menu in.
      <div onClick={onRowClick}>
        <RowActionsMenu actions={[{ key: "edit", label: "Edit", onSelect }]} />
      </div>,
    );

    await userEvent.click(screen.getByRole("button", { name: /actions/i }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit" }));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onRowClick).not.toHaveBeenCalled();
  });
});

// The menu portals to <body>, outside the frame's page column where the
// classic skin's scope sits, so it carries the scope itself (`classic-skin`).
describe("RowActionsMenu > the classic skin (classic-skin piece)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ["frame,auth,errors,account,admin-users", false],
    ["frame,classic-skin", true],
  ])(
    "given the mix %j > then the open menu carries the skin: %s",
    async (mix, on) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      render(<RowActionsMenu actions={actions} />);

      await userEvent.click(screen.getByRole("button", { name: /actions/i }));

      expect(screen.getByRole("menu").hasAttribute("data-classic-skin")).toBe(
        on,
      );
    },
  );

  it.each([
    [
      "frame,auth,errors,account,admin-users",
      ["text-red-600", "dark:text-red-500"],
    ],
    ["frame,classic-skin", ["text-ggc-danger"]],
  ])(
    "given the mix %j > then a destructive item reads %j",
    async (mix, tone) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      render(<RowActionsMenu actions={actions} />);

      await userEvent.click(screen.getByRole("button", { name: /actions/i }));

      expect(screen.getByRole("menuitem", { name: "Clear" })).toHaveClass(
        ...tone,
      );
      if (tone.includes("text-ggc-danger")) {
        expect(screen.getByRole("menuitem", { name: "Clear" })).not.toHaveClass(
          "dark:text-red-500",
        );
        expect(screen.getByRole("menuitem", { name: "Edit" })).toHaveClass(
          "text-ggc-ink",
        );
      }
    },
  );
});
