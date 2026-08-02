import { describe, expect, it, vi } from "vitest";

import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";

describe("auth provider lifecycle queue", () => {
  it("serializes singleton provider mutations", async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const order: string[] = [];

    const first = runAuthProviderLifecycle(async () => {
      order.push("cleanup:start");
      await firstGate;
      order.push("cleanup:end");
    });
    const secondOperation = vi.fn(async () => {
      order.push("login");
    });
    const second = runAuthProviderLifecycle(secondOperation);

    await vi.waitFor(() => {
      expect(order).toEqual(["cleanup:start"]);
    });
    expect(secondOperation).not.toHaveBeenCalled();

    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(["cleanup:start", "cleanup:end", "login"]);
  });

  it("continues after a rejected provider operation", async () => {
    await expect(
      runAuthProviderLifecycle(() =>
        Promise.reject(new Error("provider failed")),
      ),
    ).rejects.toThrow("provider failed");

    await expect(
      runAuthProviderLifecycle(() => Promise.resolve("recovered")),
    ).resolves.toBe("recovered");
  });

  it("lets the reservation owner run nested cleanup without releasing queued logins", async () => {
    const order: string[] = [];
    let releaseNestedCleanup!: () => void;
    const nestedCleanupGate = new Promise<void>((resolve) => {
      releaseNestedCleanup = resolve;
    });

    const reservation = runAuthProviderLifecycle(async (lease) => {
      order.push("reservation:start");
      await runAuthProviderLifecycle(async () => {
        order.push("cleanup:start");
        await nestedCleanupGate;
        order.push("cleanup:end");
      }, lease);
      order.push("reservation:end");
    });
    const queuedLogin = runAuthProviderLifecycle(() => {
      order.push("login");
    });

    await vi.waitFor(() => {
      expect(order).toEqual(["reservation:start", "cleanup:start"]);
    });
    releaseNestedCleanup();

    await Promise.all([reservation, queuedLogin]);
    expect(order).toEqual([
      "reservation:start",
      "cleanup:start",
      "cleanup:end",
      "reservation:end",
      "login",
    ]);
  });
});
