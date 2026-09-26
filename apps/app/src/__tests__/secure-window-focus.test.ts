import { describe, expect, it, vi } from "vitest";

import type { SecureWindowModule } from "../../modules/secure-window";
import {
  createSecureWindowController,
  OBSCURED_TOUCH_NOTICE_INTERVAL_MS,
} from "../../modules/secure-window/secureWindowFocus";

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

  it("reports a failed subscription instead of throwing into the screen", () => {
    const failure = new Error("no emitter");
    const { module } = fakeModule();
    module.addListener = vi.fn(() => {
      throw failure;
    });
    const reportFailure = vi.fn();
    const controller = createSecureWindowController();

    const release = controller.engage({
      platformOS: "android",
      loadModule: () => module,
      reportFailure,
      onObscuredTouch: vi.fn(),
    });
    expect(reportFailure).toHaveBeenCalledWith(failure, "subscribe");
    expect(() => release()).not.toThrow();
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

describe("secure window obscured-touch notice", () => {
  function emitterModule() {
    const { calls, module } = fakeModule();
    const listeners = new Set<() => void>();
    module.addListener = vi.fn((eventName: "onObscuredTouch", listener: () => void) => {
      expect(eventName).toBe("onObscuredTouch");
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    });
    const emit = () => {
      for (const listener of [...listeners]) listener();
    };
    return { calls, emit, listeners, module };
  }

  it("notifies the focused screen at most once per throttle window", () => {
    const { emit, module } = emitterModule();
    const clock = { now: 10_000 };
    const controller = createSecureWindowController({ now: () => clock.now });
    const onObscuredTouch = vi.fn();

    controller.engage({ platformOS: "android", loadModule: () => module, onObscuredTouch });
    emit();
    emit();
    expect(onObscuredTouch).toHaveBeenCalledTimes(1);

    clock.now += OBSCURED_TOUCH_NOTICE_INTERVAL_MS - 1;
    emit();
    expect(onObscuredTouch).toHaveBeenCalledTimes(1);

    clock.now += 1;
    emit();
    expect(onObscuredTouch).toHaveBeenCalledTimes(2);
    expect(OBSCURED_TOUCH_NOTICE_INTERVAL_MS).toBe(3_000);
  });

  it("does not stay silent for hours when the wall clock jumps backwards", () => {
    const { emit, module } = emitterModule();
    const clock = { now: 10_000_000 };
    const controller = createSecureWindowController({ now: () => clock.now });
    const onObscuredTouch = vi.fn();

    controller.engage({ platformOS: "android", loadModule: () => module, onObscuredTouch });
    emit();
    clock.now -= 3_600_000;
    emit();
    expect(onObscuredTouch).toHaveBeenCalledTimes(2);
  });

  it("stops listening when the last protected screen blurs", async () => {
    const { emit, listeners, module } = emitterModule();
    const controller = createSecureWindowController({ now: () => 0 });
    const onObscuredTouch = vi.fn();

    const release = controller.engage({
      platformOS: "android",
      loadModule: () => module,
      onObscuredTouch,
    });
    expect(listeners.size).toBe(1);
    release();
    await flush();
    expect(listeners.size).toBe(0);
    emit();
    expect(onObscuredTouch).not.toHaveBeenCalled();
  });

  it("subscribes once and hands the notice to the most recently focused screen", () => {
    const { emit, listeners, module } = emitterModule();
    const clock = { now: 0 };
    const controller = createSecureWindowController({ now: () => clock.now });
    const noticeA = vi.fn();
    const noticeB = vi.fn();

    const releaseA = controller.engage({
      platformOS: "android",
      loadModule: () => module,
      onObscuredTouch: noticeA,
    });
    const releaseB = controller.engage({
      platformOS: "android",
      loadModule: () => module,
      onObscuredTouch: noticeB,
    });
    expect(module.addListener).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(1);

    emit();
    expect(noticeB).toHaveBeenCalledTimes(1);
    expect(noticeA).not.toHaveBeenCalled();

    // B blurs (pop back to A): A owns the notice again.
    releaseB();
    clock.now += OBSCURED_TOUCH_NOTICE_INTERVAL_MS;
    emit();
    expect(noticeA).toHaveBeenCalledTimes(1);
    expect(noticeB).toHaveBeenCalledTimes(1);
    releaseA();
  });

  it("gives a fresh visit its own notice instead of inheriting the last throttle window", async () => {
    const { emit, module } = emitterModule();
    const controller = createSecureWindowController({ now: () => 0 });
    const onObscuredTouch = vi.fn();
    const deps = { platformOS: "android", loadModule: () => module, onObscuredTouch };

    controller.engage(deps)();
    await flush();
    const releaseFirst = controller.engage(deps);
    emit();
    releaseFirst();
    await flush();
    controller.engage(deps);
    emit();
    expect(onObscuredTouch).toHaveBeenCalledTimes(2);
  });

  it("is a no-op when the bridge exposes no event emitter", () => {
    const { module } = fakeModule();
    const controller = createSecureWindowController();
    const release = controller.engage({
      platformOS: "android",
      loadModule: () => module,
      onObscuredTouch: vi.fn(),
    });
    expect(() => release()).not.toThrow();
  });
});
