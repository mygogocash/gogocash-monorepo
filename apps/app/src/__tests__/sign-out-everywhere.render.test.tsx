import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SignOutEverywhereSection } from "@mobile/components/SignOutEverywhereSection";
import { ToastProvider } from "@mobile/components/Toast";

const TRIGGER_LABEL = "Sign out everywhere";
const CONFIRM_LABEL = "Yes, sign out everywhere";

function renderSection({
  logout = vi.fn(async () => {}),
  revoke = vi.fn(async () => ({ session_version: 3, success: true })),
}: {
  logout?: () => Promise<void>;
  revoke?: () => Promise<{ session_version: number; success: boolean }>;
} = {}) {
  render(
    <ToastProvider>
      <SignOutEverywhereSection logout={logout} revoke={revoke} />
    </ToastProvider>,
  );
  return { logout, revoke };
}

describe("SignOutEverywhereSection", () => {
  it("given the section renders > then nothing is revoked without a second tap", async () => {
    const { logout, revoke } = renderSection();

    fireEvent.click(await screen.findByRole("button", { name: TRIGGER_LABEL }));

    // First tap only reveals the confirm step; the destructive call needs the
    // explicit second tap.
    expect(revoke).not.toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();
    expect(
      await screen.findByRole("button", { name: CONFIRM_LABEL }),
    ).toBeTruthy();
  });

  it("given the confirm step > then the copy warns this device signs out too", async () => {
    renderSection();
    fireEvent.click(await screen.findByRole("button", { name: TRIGGER_LABEL }));

    const body = document.body.textContent ?? "";
    expect(body).toMatch(/including this one/i);
    expect(body).toMatch(/about a minute/i);
  });

  it("given the confirm tap > then it revokes first and signs this device out after", async () => {
    const order: string[] = [];
    const revoke = vi.fn(async () => {
      order.push("revoke");
      return { session_version: 3, success: true };
    });
    const logout = vi.fn(async () => {
      order.push("logout");
    });
    renderSection({ logout, revoke });

    fireEvent.click(await screen.findByRole("button", { name: TRIGGER_LABEL }));
    fireEvent.click(await screen.findByRole("button", { name: CONFIRM_LABEL }));

    await waitFor(() => {
      expect(logout).toHaveBeenCalledTimes(1);
    });
    // Server revocation must land before the local teardown: tearing down first
    // would discard the very token the endpoint needs.
    expect(order).toEqual(["revoke", "logout"]);
  });

  it("given the server call fails > then the member stays signed in and sees an error", async () => {
    const logout = vi.fn(async () => {});
    const revoke = vi.fn(async () => {
      throw new Error("network down");
    });
    renderSection({ logout, revoke });

    fireEvent.click(await screen.findByRole("button", { name: TRIGGER_LABEL }));
    fireEvent.click(await screen.findByRole("button", { name: CONFIRM_LABEL }));

    await waitFor(() => {
      expect(revoke).toHaveBeenCalledTimes(1);
    });
    expect(logout).not.toHaveBeenCalled();
    expect(document.body.textContent ?? "").toMatch(
      /could not sign out everywhere/i,
    );
  });

  it("given a cancel on the confirm step > then everything returns to the resting state", async () => {
    const { revoke } = renderSection();

    fireEvent.click(await screen.findByRole("button", { name: TRIGGER_LABEL }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    expect(revoke).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: CONFIRM_LABEL })).toBeNull();
    expect(
      await screen.findByRole("button", { name: TRIGGER_LABEL }),
    ).toBeTruthy();
  });
});
