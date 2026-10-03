// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import BrandDeleteCard, { BRAND_DELETE_BLOCKED } from "./BrandDeleteCard";

const BLOCKED_MESSAGE =
  "This brand cannot be deleted. It still has 3 links (2 live), and deleting it would switch every one of them off. Unlink them from this brand first.";

/** What apiClient throws for a Nest 409 (Error + status + code). */
function blockedError() {
  return Object.assign(new Error(BLOCKED_MESSAGE), {
    status: 409,
    code: BRAND_DELETE_BLOCKED,
  });
}

afterEach(() => cleanup());

describe("BrandDeleteCard (#2875)", () => {
  it("shows the API's reason when the delete is blocked, never a generic message", async () => {
    const onDelete = vi.fn().mockRejectedValue(blockedError());
    const onDeleted = vi.fn();
    render(
      <BrandDeleteCard
        brandName="Shopee"
        canForce={false}
        onDelete={onDelete}
        onDeleted={onDeleted}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Delete brand…" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(onDelete).toHaveBeenCalledWith({ force: false });
    expect(await screen.findByRole("alert")).toHaveTextContent(BLOCKED_MESSAGE);
    expect(screen.queryByText(/something went wrong/i)).toBeNull();
    // Not a superadmin: no way to force it.
    expect(screen.queryByRole("button", { name: /Delete anyway/ })).toBeNull();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("lets a superadmin delete anyway after a confirm, with force", async () => {
    const onDelete = vi
      .fn()
      .mockRejectedValueOnce(blockedError())
      .mockResolvedValueOnce({ id: "b1", disabled: true, forced: true });
    const onDeleted = vi.fn();
    render(
      <BrandDeleteCard
        brandName="Shopee"
        canForce
        onDelete={onDelete}
        onDeleted={onDeleted}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Delete brand…" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Delete anyway…" }),
    );
    expect(
      screen.getByText(/Every link of Shopee will be switched off/),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Delete anyway" }),
    );

    expect(onDelete).toHaveBeenLastCalledWith({ force: true });
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it("shows any other API refusal as the API worded it", async () => {
    const onDelete = vi
      .fn()
      .mockRejectedValue(
        Object.assign(
          new Error(
            "Only a superadmin can force-delete a brand that still has links or an active grouping.",
          ),
          { status: 403 },
        ),
      );
    render(
      <BrandDeleteCard
        brandName="Shopee"
        canForce={false}
        onDelete={onDelete}
        onDeleted={vi.fn()}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Delete brand…" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Only a superadmin can force-delete",
    );
    // Back to the start, so a retry is one click away.
    expect(
      screen.getByRole("button", { name: "Delete brand…" }),
    ).toBeInTheDocument();
  });

  it("deletes a brand nothing blocks and hands back to the page", async () => {
    const onDelete = vi.fn().mockResolvedValue({ id: "b1", disabled: true });
    const onDeleted = vi.fn();
    render(
      <BrandDeleteCard
        brandName="Lazada"
        canForce={false}
        onDelete={onDelete}
        onDeleted={onDeleted}
      />,
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Delete brand…" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(onDelete).toHaveBeenCalledWith({ force: false });
    expect(onDeleted).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  describe("a grouping moved links out of the brand (#2875 slice B)", () => {
    const WARNING =
      "Grouping into Shopee (TH) moved 2 links out of this brand. If you delete this brand, undoing that grouping leaves those links in Shopee, so this brand cannot be put back exactly.";

    it("warns before the delete, and the delete still goes ahead: a warning, not a block", async () => {
      const loadWarnings = vi.fn().mockResolvedValue({ warnings: [WARNING] });
      const onDelete = vi.fn().mockResolvedValue({ id: "b1", disabled: true });
      const onDeleted = vi.fn();
      render(
        <BrandDeleteCard
          brandName="Shopee Mall"
          canForce={false}
          onDelete={onDelete}
          onDeleted={onDeleted}
          loadWarnings={loadWarnings}
        />,
      );

      await userEvent.click(
        screen.getByRole("button", { name: "Delete brand…" }),
      );

      expect(await screen.findByText(WARNING)).toBeInTheDocument();
      expect(loadWarnings).toHaveBeenCalledTimes(1);
      expect(onDelete).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole("button", { name: "Delete" }));
      expect(onDelete).toHaveBeenCalledWith({ force: false });
      expect(onDeleted).toHaveBeenCalledTimes(1);
    });

    it("given nothing to warn about > then the confirm shows no warning", async () => {
      render(
        <BrandDeleteCard
          brandName="Lazada"
          canForce={false}
          onDelete={vi.fn()}
          onDeleted={vi.fn()}
          loadWarnings={vi.fn().mockResolvedValue({ warnings: [] })}
        />,
      );

      await userEvent.click(
        screen.getByRole("button", { name: "Delete brand…" }),
      );

      expect(
        await screen.findByRole("button", { name: "Delete" }),
      ).toBeEnabled();
      expect(screen.queryByText(/cannot be put back exactly/)).toBeNull();
      expect(screen.queryByText(/Could not check/)).toBeNull();
    });

    it("given Cancel and Delete brand… again before the first check returns > then only the latest check decides", async () => {
      let resolveFirst: (value: { warnings: string[] }) => void = () => {};
      let resolveSecond: (value: { warnings: string[] }) => void = () => {};
      const loadWarnings = vi
        .fn()
        .mockImplementationOnce(
          () => new Promise((resolve) => (resolveFirst = resolve)),
        )
        .mockImplementationOnce(
          () => new Promise((resolve) => (resolveSecond = resolve)),
        );
      render(
        <BrandDeleteCard
          brandName="Shopee Mall"
          canForce={false}
          onDelete={vi.fn()}
          onDeleted={vi.fn()}
          loadWarnings={loadWarnings}
        />,
      );

      await userEvent.click(
        screen.getByRole("button", { name: "Delete brand…" }),
      );
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await userEvent.click(
        screen.getByRole("button", { name: "Delete brand…" }),
      );
      resolveFirst({ warnings: [WARNING] });

      // The stale first answer neither shows its warning nor ends the check.
      expect(
        await screen.findByRole("button", { name: "Checking…" }),
      ).toBeDisabled();
      expect(screen.queryByText(WARNING)).toBeNull();

      resolveSecond({ warnings: [] });
      expect(
        await screen.findByRole("button", { name: "Delete" }),
      ).toBeEnabled();
      expect(screen.queryByText(WARNING)).toBeNull();
    });

    it("given the check fails > then it says so and the delete is still possible", async () => {
      const onDelete = vi.fn().mockResolvedValue({ id: "b1", disabled: true });
      render(
        <BrandDeleteCard
          brandName="Shopee Mall"
          canForce={false}
          onDelete={onDelete}
          onDeleted={vi.fn()}
          loadWarnings={vi.fn().mockRejectedValue(new Error("offline"))}
        />,
      );

      await userEvent.click(
        screen.getByRole("button", { name: "Delete brand…" }),
      );

      expect(
        await screen.findByText(
          /Could not check whether a grouping moved links out of Shopee Mall/,
        ),
      ).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Delete" }));
      expect(onDelete).toHaveBeenCalledWith({ force: false });
    });
  });
});
