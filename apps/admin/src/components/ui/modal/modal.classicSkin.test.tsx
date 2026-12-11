// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SKIN_MODAL } from "@/redesign/classicSkin";

import { Modal } from "./index";

/**
 * The modal portals to <body>, outside the frame's page column where the
 * classic skin's scope sits, so it carries the scope itself. Without it a
 * skinned page would open a modal in the old blue and navy.
 */
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("Modal > the classic skin (classic-skin piece)", () => {
  it.each([
    ["frame,auth,errors,account,admin-users", false],
    ["frame,classic-skin", true],
  ])(
    "given the mix %j > then the centred dialog carries the skin: %s",
    (mix, on) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      render(
        <Modal isOpen onClose={() => {}}>
          <p>Review this payout</p>
        </Modal>,
      );

      expect(screen.getByRole("dialog").hasAttribute("data-classic-skin")).toBe(
        on,
      );
    },
  );

  it.each([
    ["a content-area sheet", { fillsContentArea: true }],
    ["a full-screen sheet", { isFullscreen: true }],
  ])(
    "given %s with the skin on > then its overlay carries the skin",
    (_, props) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,classic-skin");
      render(
        <Modal isOpen onClose={() => {}} {...props}>
          <p>Edit the brand</p>
        </Modal>,
      );

      const scope = screen.getByRole("dialog").closest("[data-classic-skin]");
      expect(scope).not.toBeNull();
      expect(scope?.parentElement).toBe(document.body);
    },
  );

  it("given the production mix > then the dialog and its Close keep the classic look", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    render(
      <Modal isOpen onClose={() => {}}>
        <p>Review this payout</p>
      </Modal>,
    );

    expect(screen.getByRole("dialog")).toHaveClass(
      "bg-white",
      "dark:bg-gray-900",
    );
    expect(screen.getByRole("button", { name: "Close" })).toHaveClass(
      "rounded-full",
      "bg-gray-100",
    );
  });

  it("given the skin on > then the dialog is the kit's surface and Close the kit's 36px icon button", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,classic-skin");
    render(
      <Modal isOpen onClose={() => {}} className="max-w-md">
        <p>Review this payout</p>
      </Modal>,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveClass(...SKIN_MODAL.box.split(" "), "max-w-md");
    expect(dialog).not.toHaveClass("bg-white", "dark:bg-gray-900");
    const close = screen.getByRole("button", { name: "Close" });
    expect(close).toHaveClass(...SKIN_MODAL.close.split(" "));
    expect(close).not.toHaveClass("rounded-full", "bg-gray-100");
  });
});
