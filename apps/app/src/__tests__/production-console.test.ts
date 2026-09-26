import { afterEach, describe, expect, it, vi } from "vitest";

import { silenceVerboseConsoleInProduction } from "@mobile/observability/productionConsole";

type ConsoleLike = Pick<Console, "debug" | "error" | "info" | "log" | "warn">;

function fakeConsole() {
  return {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    log: vi.fn(),
    warn: vi.fn(),
  };
}

/**
 * Release builds keep warnings and errors but drop log/info/debug output, so
 * nothing verbose reaches the device log (logcat) from app or library code.
 */
describe("production console", () => {
  it("release build > given log, info and debug calls > then nothing is written", () => {
    const original = fakeConsole();
    const target: ConsoleLike = { ...original };

    silenceVerboseConsoleInProduction(false, target);
    target.log("session", { access_token: "x" });
    target.info("info");
    target.debug("debug");

    expect(original.log).not.toHaveBeenCalled();
    expect(original.info).not.toHaveBeenCalled();
    expect(original.debug).not.toHaveBeenCalled();
  });

  it("release build > given warn and error calls > then they still reach the console", () => {
    const original = fakeConsole();
    const target: ConsoleLike = { ...original };

    silenceVerboseConsoleInProduction(false, target);
    target.warn("warn");
    target.error("error");

    expect(original.warn).toHaveBeenCalledWith("warn");
    expect(original.error).toHaveBeenCalledWith("error");
  });

  it("development build > given log calls > then the console is untouched", () => {
    const original = fakeConsole();
    const target: ConsoleLike = { ...original };

    silenceVerboseConsoleInProduction(true, target);
    target.log("dev");

    expect(target.log).toBe(original.log);
    expect(original.log).toHaveBeenCalledWith("dev");
  });
});

describe("initObservability console wiring", () => {
  const globals = globalThis as { __DEV__?: boolean };
  const savedDev = globals.__DEV__;
  const savedConsole = {
    debug: console.debug,
    info: console.info,
    log: console.log,
  };

  afterEach(() => {
    globals.__DEV__ = savedDev;
    console.debug = savedConsole.debug;
    console.info = savedConsole.info;
    console.log = savedConsole.log;
  });

  it("release app start > given observability init > then console.log is silenced and console.warn is kept", async () => {
    const log = vi.fn();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    console.log = log;
    globals.__DEV__ = false;

    const { initObservability } = await import("@mobile/observability/client");
    initObservability();
    console.log("should not be written");
    console.warn("kept");

    expect(log).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith("kept");
    warn.mockRestore();
  });
});
