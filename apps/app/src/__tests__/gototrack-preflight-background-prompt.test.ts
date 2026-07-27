import { describe, expect, it } from "vitest";

// @ts-ignore - The app preflight helper is a Node .mjs CLI, not a typed app module.
const preflight = await import("../../scripts/gototrack-preflight.mjs");

describe("GoGoTrack preflight background prompt markers", () => {
  it("uiXmlContainsBackgroundPromptMarkers > given monitor copy > then passes", () => {
    expect(
      preflight.uiXmlContainsBackgroundPromptMarkers(
        "GoGoTrack is watching for cashback\nCashback available\nAccept",
      ),
    ).toBe(true);
  });

  it("uiXmlContainsBackgroundPromptMarkers > given unrelated dump > then fails", () => {
    expect(
      preflight.uiXmlContainsBackgroundPromptMarkers(
        "NotificationRecord: pkg=com.example.app",
      ),
    ).toBe(false);
  });

  it("parseArgs > given --require-background-prompt > then enables background prompt check", () => {
    const options = preflight.parseArgs(["--require-background-prompt"], {
      NODE_ENV: "test",
    });
    expect(options.requireBackgroundPrompt).toBe(true);
  });

  it("backgroundPromptDumpResult > given markers in dump > then passes", () => {
    const result = preflight.backgroundPromptDumpResult(
      "GoGoTrack is watching for cashback\nAccept",
    );

    expect(result).toMatchObject({
      status: "pass",
      name: "GoGoTrack background prompt notification",
    });
  });

  it("backgroundPromptDumpResult > given unrelated dump > then fails", () => {
    const result = preflight.backgroundPromptDumpResult(
      "NotificationRecord: pkg=com.example.app",
    );

    expect(result).toMatchObject({
      status: "fail",
      name: "GoGoTrack background prompt notification",
    });
  });

  it("backgroundPromptNotificationResult > given flag off > then skips", () => {
    expect(
      preflight.backgroundPromptNotificationResult(
        { requireBackgroundPrompt: false },
        "adb",
        { serial: "device-1" },
      ),
    ).toBeNull();
  });

  it("backgroundPromptDumpResult > given monitor service running > then passes", () => {
    const result = preflight.backgroundPromptDumpResult(
      "ServiceRecord{ u0 co.gogocash.app/co.gogocash.gototrack.GototrackMonitorService",
    );

    expect(result).toMatchObject({
      status: "pass",
      name: "GoGoTrack background prompt notification",
    });
  });

  it("grantPostNotificationsResult > given pm grant ok > then passes", () => {
    expect(
      preflight.grantPostNotificationsResult("co.gogocash.app", { ok: true, stdout: "" }),
    ).toMatchObject({
      status: "pass",
      name: "GoGoCash POST_NOTIFICATIONS grant",
    });
  });

  // F3 — pm grant POST_NOTIFICATIONS is a runtime permission that changes
  // *device state*, not a diagnostic. Piggybacking it on --grant-usage-access
  // or --require-background-prompt meant every background-prompt check quietly
  // granted notification permission too, which is exactly the mutation the
  // preflight should not perform without explicit opt-in.
  it("parseArgs > given --grant-notifications > then enables notifications grant", () => {
    const options = preflight.parseArgs(["--grant-notifications"], {
      NODE_ENV: "test",
    });
    expect(options.grantNotifications).toBe(true);
  });

  it("parseArgs > without --grant-notifications > then notifications grant stays off", () => {
    const options = preflight.parseArgs([], {
      NODE_ENV: "test",
    });
    expect(options.grantNotifications ?? false).toBe(false);
  });

  it("parseArgs > given --grant-usage-access alone > then notifications grant stays off (F3 gate)", () => {
    // The old behavior granted POST_NOTIFICATIONS whenever
    // --grant-usage-access was passed. F3 severs that coupling: usage-access
    // grants only touch appops GET_USAGE_STATS, nothing else.
    const options = preflight.parseArgs(["--grant-usage-access"], {
      NODE_ENV: "test",
    });
    expect(options.grantNotifications ?? false).toBe(false);
  });

  it("parseArgs > given --require-background-prompt alone > then notifications grant stays off (F3 gate)", () => {
    const options = preflight.parseArgs(["--require-background-prompt"], {
      NODE_ENV: "test",
    });
    expect(options.grantNotifications ?? false).toBe(false);
  });
});
