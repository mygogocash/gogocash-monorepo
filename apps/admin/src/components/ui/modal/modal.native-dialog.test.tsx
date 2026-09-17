// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Modal } from "./index";

afterEach(cleanup);

describe("Modal native dialog", () => {
  it("given a centred open modal > then it is a <dialog> opened with showModal", () => {
    render(
      <Modal isOpen onClose={() => {}}>
        <p>Review this payout</p>
      </Modal>,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.tagName).toBe("DIALOG");
    expect(dialog).toHaveAttribute("role", "dialog");
    expect(dialog).toHaveAttribute("closedby", "any");
    expect((dialog as HTMLDialogElement).open).toBe(true);
  });

  it("given a backdrop click without closedBy support > then calls onClose", () => {
    const onClose = vi.fn();
    render(
      <Modal isOpen onClose={onClose}>
        <p>Review this payout</p>
      </Modal>,
    );

    const dialog = screen.getByRole("dialog") as HTMLDialogElement;
    vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue({
      top: 100,
      left: 100,
      width: 200,
      height: 200,
      bottom: 300,
      right: 300,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    });

    fireEvent.click(dialog, { clientX: 10, clientY: 10 });
    expect(onClose).toHaveBeenCalled();
  });

  it("given a content-area panel > then it stays a non-modal overlay", () => {
    render(
      <Modal isOpen onClose={() => {}} fillsContentArea>
        <p>Editor</p>
      </Modal>,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.tagName).not.toBe("DIALOG");
  });
});
