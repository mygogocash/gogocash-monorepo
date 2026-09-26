import { describe, expect, it } from "vitest";

// @ts-ignore - The app preflight helper is a Node .mjs CLI, not a typed app module.
const preflight = await import("../../scripts/gototrack-preflight.mjs");

// Fixtures mirror `adb shell dumpsys notification --package co.gogocash.app` and
// `adb shell dumpsys activity services co.gogocash.app` captured on the Seeker
// (Android 16) acceptance phone for #2556.
const appPackage = "co.gogocash.app";
const monitorRecord =
  "    NotificationRecord(0x0e5c1f5f: pkg=co.gogocash.app user=UserHandle{0} id=7101 tag=null importance=2 key=0|co.gogocash.app|7101|null|10398: Notification(channel=gototrack_monitor shortcut=null contentView=null vibrate=null sound=null defaults=0 flags=ONGOING_EVENT|NO_CLEAR|FOREGROUND_SERVICE color=0x00000000 vis=PRIVATE))";
const promptRecord =
  "    NotificationRecord(0x1a2b3c4d: pkg=co.gogocash.app user=UserHandle{0} id=7102 tag=null importance=4 key=0|co.gogocash.app|7102|null|10398: Notification(channel=gototrack_prompt shortcut=null contentView=null vibrate=null sound=null defaults=0 flags=AUTO_CANCEL|ONLY_ALERT_ONCE color=0x00000000 actions=2 vis=PRIVATE))";
const promptChannelDefinition =
  "        NotificationChannel{mId='gototrack_prompt', mName=GoGoTrack cashback alerts, mDescription=hasDescription , mImportance=4}";
const otherAppAccept = [
  "    NotificationRecord(0x0000beef: pkg=com.instagram.android user=UserHandle{0} id=1 tag=null importance=3 key=0|com.instagram.android|1|null|10200: Notification(channel=ig_private_user_follow_request shortcut=null))",
  "      android.title=String (Accept follow request)",
  "        NotificationChannel{mId='text_post_app_accepted_user_follow_', mName=Accepted follow requests, mImportance=3}",
].join("\n");
const lookalikePromptFromOtherApp =
  "    NotificationRecord(0x0000cafe: pkg=com.example.cashback user=UserHandle{0} id=7102 tag=null importance=4 key=0|com.example.cashback|7102|null|10300: Notification(channel=gototrack_prompt shortcut=null))";
const foregroundServiceRecord = [
  "ACTIVITY MANAGER SERVICES (dumpsys activity services)",
  "  User 0 active services:",
  "  * ServiceRecord{7867398 u0 co.gogocash.app/co.gogocash.gototrack.GototrackMonitorService c:co.gogocash.app}",
  "    intent={cmp=co.gogocash.app/co.gogocash.gototrack.GototrackMonitorService}",
  "    app=ProcessRecord{5e5c1be 12311:co.gogocash.app/u0a398}",
  "    isForeground=true foregroundId=7101 types=0x40000000 foregroundNoti=Notification(channel=gototrack_monitor shortcut=null)",
].join("\n");
const backgroundServiceRecord = foregroundServiceRecord.replace("isForeground=true foregroundId=7101", "isForeground=false foregroundId=0");

function sample(
  checkpoint: string,
  notificationDump: string,
  servicesDump = "",
  failures: { notificationError?: string; servicesError?: string } = {},
) {
  return {
    checkpoint,
    notificationOk: !failures.notificationError,
    notificationError: failures.notificationError ?? "",
    servicesOk: !failures.servicesError,
    servicesError: failures.servicesError ?? "",
    state: preflight.parseGoGoTrackNotificationState({
      notificationDump: failures.notificationError ? "" : notificationDump,
      servicesDump: failures.servicesError ? "" : servicesDump,
      appPackage,
    }),
  };
}

describe("GoGoTrack preflight background prompt evidence", () => {
  it("parseGoGoTrackNotificationState > given the app's 7102 prompt record > then reports a posted prompt", () => {
    const state = preflight.parseGoGoTrackNotificationState({
      notificationDump: [monitorRecord, promptRecord].join("\n"),
      servicesDump: foregroundServiceRecord,
      appPackage,
    });

    expect(state).toMatchObject({
      promptPosted: true,
      monitorNotification: true,
      monitorServiceForeground: true,
    });
    expect(state.appRecords).toHaveLength(2);
  });

  it("parseGoGoTrackNotificationState > given prompt detail lines > then reads the post time from when=", () => {
    const state = preflight.parseGoGoTrackNotificationState({
      notificationDump: [
        promptRecord,
        "      uid=10398 userId=0",
        "            when=1790383459139/1790383459139",
        monitorRecord,
        "            when=1790383413860/1790383413860",
      ].join("\n"),
      servicesDump: "",
      appPackage,
    });

    expect(state.promptWhens).toEqual(["1790383459139"]);
  });

  it("parseGoGoTrackNotificationState > given only the prompt channel definition > then no prompt is posted", () => {
    // The gototrack_prompt channel is registered whether or not a prompt was
    // ever posted, so a channel definition is not evidence of a prompt.
    const state = preflight.parseGoGoTrackNotificationState({
      notificationDump: [monitorRecord, promptChannelDefinition].join("\n"),
      servicesDump: "",
      appPackage,
    });

    expect(state.promptPosted).toBe(false);
    expect(state.monitorNotification).toBe(true);
  });

  it("parseGoGoTrackNotificationState > given another app's Accept text and a lookalike 7102 > then ignores them", () => {
    const state = preflight.parseGoGoTrackNotificationState({
      notificationDump: [otherAppAccept, lookalikePromptFromOtherApp].join("\n"),
      servicesDump: "",
      appPackage,
    });

    expect(state).toMatchObject({
      promptPosted: false,
      monitorNotification: false,
      monitorServiceForeground: false,
      appRecords: [],
    });
  });

  it("parseGoGoTrackNotificationState > given a stopped monitor service record > then it is not foreground", () => {
    const state = preflight.parseGoGoTrackNotificationState({
      notificationDump: "",
      servicesDump: backgroundServiceRecord,
      appPackage,
    });

    expect(state.monitorServiceForeground).toBe(false);
  });

  it("backgroundPromptResults > given flag off > then emits nothing", () => {
    expect(
      preflight.backgroundPromptResults([sample("final", promptRecord)], {
        appPackage,
        requireBackgroundPrompt: false,
      }),
    ).toEqual([]);
  });

  it("backgroundPromptResults > given a prompt at merchant foreground that was cancelled later > then passes both", () => {
    const results = preflight.backgroundPromptResults(
      [
        sample("merchant-foreground", [monitorRecord, promptRecord].join("\n"), foregroundServiceRecord),
        sample("final", monitorRecord, foregroundServiceRecord),
      ],
      { appPackage, requireBackgroundPrompt: true },
    );

    expect(results).toEqual([
      expect.objectContaining({ name: "GoGoTrack monitor service running", status: "pass" }),
      expect.objectContaining({
        name: "GoGoTrack background prompt notification",
        status: "pass",
        detail: expect.stringContaining("merchant-foreground"),
      }),
    ]);
  });

  it("backgroundPromptResults > given only the monitor notification > then the prompt gate fails", () => {
    const results = preflight.backgroundPromptResults(
      [sample("merchant-foreground", monitorRecord, foregroundServiceRecord), sample("final", monitorRecord)],
      { appPackage, requireBackgroundPrompt: true },
    );

    expect(results).toEqual([
      expect.objectContaining({ name: "GoGoTrack monitor service running", status: "pass" }),
      expect.objectContaining({
        name: "GoGoTrack background prompt notification",
        status: "fail",
        detail: expect.stringContaining("id 7102"),
      }),
    ]);
  });

  it("backgroundPromptResults > given other apps' Accept text only > then both gates fail", () => {
    const results = preflight.backgroundPromptResults([sample("final", otherAppAccept)], {
      appPackage,
      requireBackgroundPrompt: true,
    });

    expect(results.map((item: { status: string }) => item.status)).toEqual(["fail", "fail"]);
  });

  it("backgroundPromptResults > given every dumpsys sample failed > then reports the adb error", () => {
    const results = preflight.backgroundPromptResults(
      [
        sample("final", "", "", {
          notificationError: "adb: device offline",
          servicesError: "adb: device offline",
        }),
      ],
      { appPackage, requireBackgroundPrompt: true },
    );

    expect(results).toEqual([
      expect.objectContaining({ status: "fail", detail: expect.stringContaining("adb: device offline") }),
      expect.objectContaining({ status: "fail", detail: expect.stringContaining("adb: device offline") }),
    ]);
  });

  it("backgroundPromptResults > given the merchant-foreground notification dump failed > then names the dump error, not a missing prompt", () => {
    const results = preflight.backgroundPromptResults(
      [
        sample("merchant-foreground", "", foregroundServiceRecord, {
          notificationError: "spawnSync adb ENOBUFS",
        }),
        sample("final", monitorRecord, foregroundServiceRecord),
      ],
      { appPackage, requireBackgroundPrompt: true },
    );

    expect(results[0]).toMatchObject({ name: "GoGoTrack monitor service running", status: "pass" });
    expect(results[1]).toMatchObject({ name: "GoGoTrack background prompt notification", status: "fail" });
    expect(results[1].detail).toContain("merchant-foreground: spawnSync adb ENOBUFS");
    expect(results[1].detail).toContain("at final");
  });

  it("backgroundPromptResults > given no notification dump succeeded > then says the notifications could not be read", () => {
    const results = preflight.backgroundPromptResults(
      [sample("merchant-foreground", "", foregroundServiceRecord, { notificationError: "timeout" })],
      { appPackage, requireBackgroundPrompt: true },
    );

    expect(results[1].detail).toContain("could not read co.gogocash.app notifications");
  });

  it("parseArgs > given --require-background-prompt > then enables background prompt check", () => {
    const options = preflight.parseArgs(["--require-background-prompt"], {
      NODE_ENV: "test",
    });
    expect(options.requireBackgroundPrompt).toBe(true);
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
