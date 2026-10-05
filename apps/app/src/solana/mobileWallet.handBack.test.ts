import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createWalletHandBackWaiter,
  type AppStateLike,
} from "./mobileWallet.handBack";

function fakeAppState(initial: string) {
  const listeners = new Set<(state: string) => void>();
  const state: AppStateLike & { emit(next: string): void; listeners: number } =
    {
      currentState: initial,
      addEventListener: (_type, listener) => {
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      },
      emit(next) {
        (state as { currentState: string }).currentState = next;
        for (const listener of [...listeners]) listener(next);
      },
      get listeners() {
        return listeners.size;
      },
    };
  return state;
}

describe("wallet hand-back waiter (B0 #2993 association-result race)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("while the wallet is in front: resolves only after AppState becomes active, plus the settle delay", async () => {
    const appState = fakeAppState("background");
    const done = vi.fn();
    void createWalletHandBackWaiter(appState, { timeoutMs: 2000, settleMs: 250 })().then(done);
    await vi.advanceTimersByTimeAsync(1000);
    expect(done).not.toHaveBeenCalled();
    appState.emit("active");
    await vi.advanceTimersByTimeAsync(249);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledTimes(1);
    expect(appState.listeners).toBe(0);
  });

  it("ignores non-active transitions", async () => {
    const appState = fakeAppState("background");
    const done = vi.fn();
    void createWalletHandBackWaiter(appState, { timeoutMs: 2000, settleMs: 250 })().then(done);
    appState.emit("inactive");
    await vi.advanceTimersByTimeAsync(500);
    expect(done).not.toHaveBeenCalled();
  });

  it("already active: waits only the settle delay and never subscribes", async () => {
    const appState = fakeAppState("active");
    const done = vi.fn();
    void createWalletHandBackWaiter(appState, { timeoutMs: 2000, settleMs: 250 })().then(done);
    expect(appState.listeners).toBe(0);
    await vi.advanceTimersByTimeAsync(250);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("no active event: gives up after the timeout plus the settle delay and unsubscribes", async () => {
    const appState = fakeAppState("background");
    const done = vi.fn();
    void createWalletHandBackWaiter(appState, { timeoutMs: 2000, settleMs: 250 })().then(done);
    await vi.advanceTimersByTimeAsync(2249);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledTimes(1);
    expect(appState.listeners).toBe(0);
  });
});
