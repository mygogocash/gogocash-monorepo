import { describe, expect, it, vi } from "vitest";

import type { SecureWindowModule } from "../../modules/secure-window";
import { createSecureWindowController } from "../../modules/secure-window/secureWindowFocus";

function fakeModule() {
  const calls: string[] = [];
  const module: SecureWindowModule = {
    enable: vi.fn(async () => {
      calls.push("enable");
    }),
    disable: vi.fn(async () => {
      calls.push("disable");
    }),
  };
  return { calls, module };
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

describe("secure window focus controller", () => {
  it("enables on focus and disables on blur on Android", async () => {
    const { calls, module } = fakeModule();
    const controller = createSecureWindowController();

    const release = controller.engage({ platformOS: "android", loadModule: () => module });
    expect(calls).toEqual(["enable"]);
    release();
    await flush();
    expect(calls).toEqual(["enable", "disable"]);
  });

  it("is a no-op off Android and never touches the native registry", () => {
    const loadModule = vi.fn(() => fakeModule().module);
    const controller = createSecureWindowController();
    for (const platformOS of ["ios", "web"]) {
      const release = controller.engage({ platformOS, loadModule });
      release();
    }
    expect(loadModule).not.toHaveBeenCalled();
  });

  it("is a no-op when the installed binary has no secure-window module", () => {
    const controller = createSecureWindowController();
    const release = controller.engage({ platformOS: "android", loadModule: () => null });
    expect(() => release()).not.toThrow();
  });

  it("keeps the window protected while any protected screen is still focused", async () => {
    const { calls, module } = fakeModule();
    const controller = createSecureWindowController();
    const deps = { platformOS: "android", loadModule: () => module };

    // Push B on top of A: React Navigation may focus B before it blurs A.
    const releaseA = controller.engage(deps);
    const releaseB = controller.engage(deps);
    releaseA();
    await flush();
    expect(calls).toEqual(["enable"]);
    releaseB();
    await flush();
    expect(calls).toEqual(["enable", "disable"]);
  });

  it("ignores a second release from the same focus", async () => {
    const { calls, module } = fakeModule();
    const controller = createSecureWindowController();
    const deps = { platformOS: "android", loadModule: () => module };

    const releaseA = controller.engage(deps);
    const releaseB = controller.engage(deps);
    releaseA();
    releaseA();
    await flush();
    expect(calls).toEqual(["enable"]);
    releaseB();
    await flush();
    expect(calls).toEqual(["enable", "disable"]);
  });

  it("reports a failed native call instead of throwing into the screen", async () => {
    const failure = new Error("no window");
    const module: SecureWindowModule = {
      enable: vi.fn(() => Promise.reject(failure)),
      disable: vi.fn(() => Promise.reject(failure)),
    };
    const reportFailure = vi.fn();
    const controller = createSecureWindowController();

    const release = controller.engage({
      platformOS: "android",
      loadModule: () => module,
      reportFailure,
    });
    release();
    await flush();
    expect(reportFailure).toHaveBeenCalledWith(failure, "enable");
    expect(reportFailure).toHaveBeenCalledWith(failure, "disable");
  });
});
