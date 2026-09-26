import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

// @ts-ignore - The app preflight helper is a Node .mjs CLI, not a typed app module.
const preflight = await import("../../scripts/gototrack-preflight.mjs");

// #2556 — the physical-device acceptance command. Every flag here is part of the
// documented proof run in knowledge/gototrack/device-acceptance.md.
const canonicalArgv = [
  "--merchant-packages",
  "com.shopee.th",
  "--require-auth",
  "--enable-tracking",
  "--grant-usage-access",
  "--detect-package",
  "com.shopee.th",
  "--open-merchant",
  "--require-foreground",
  "--return-to-gototrack",
  "--require-nudge",
  "--tap-nudge",
  "--open-deeplink",
  "--require-background-prompt",
  "--capture-device-evidence",
];

const canonicalResultNames = [
  "staging merchant catalog",
  "merchant Android package list",
  "authenticated GoGoTrack API",
  "GoGoTrack tracking enable",
  "GoGoTrack tracking enabled",
  "protected detection probe",
  "protected activation probe",
  "adb available",
  "android device connected",
  "GoGoCash app installed",
  "GoGoTrack monitor service in APK",
  "GoGoCash usage access grant",
  "Usage Access grant",
  "GoGoCash POST_NOTIFICATIONS permission",
  "GoGoCash dev-client launch",
  "GoGoCash auth token inject",
  "supported merchant app installed",
  "GoGoTrack hub primed",
  "supported merchant launch",
  "foreground merchant app",
  "GoGoTrack hub return",
  "GoGoTrack activation nudge visible",
  "GoGoTrack activation nudge tap",
  "GoGoTrack monitor service running",
  "GoGoTrack background prompt notification",
  "activation deeplink open",
  "activation deeplink foreground",
  "device evidence captured",
];

// A JWT-shaped fake so the redaction assertions exercise the real token shape.
const fakeJwt =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VySWQiOiJxYS11c2VyIiwiZXhwIjo0MTAyNDQ0ODAwfQ.c2lnbmF0dXJlLW5vdC1yZWFsLWZvci10ZXN0cw";

const monitorRecord =
  "    NotificationRecord(0x0e5c1f5f: pkg=co.gogocash.app user=UserHandle{0} id=7101 tag=null importance=2 key=0|co.gogocash.app|7101|null|10398: Notification(channel=gototrack_monitor shortcut=null flags=ONGOING_EVENT|NO_CLEAR|FOREGROUND_SERVICE vis=PRIVATE))";
const promptRecord =
  "    NotificationRecord(0x1a2b3c4d: pkg=co.gogocash.app user=UserHandle{0} id=7102 tag=null importance=4 key=0|co.gogocash.app|7102|null|10398: Notification(channel=gototrack_prompt shortcut=null flags=AUTO_CANCEL|ONLY_ALERT_ONCE actions=2 vis=PRIVATE))";
// Detail lines sit deeper than the header; `when=` is the post time.
function promptRecordAt(when: number) {
  return [promptRecord, "      uid=10398 userId=0", `            when=${when}/${when}`].join("\n");
}
const foregroundServiceRecord = [
  "  * ServiceRecord{7867398 u0 co.gogocash.app/co.gogocash.gototrack.GototrackMonitorService c:co.gogocash.app}",
  "    isForeground=true foregroundId=7101 types=0x40000000 foregroundNoti=Notification(channel=gototrack_monitor)",
].join("\n");

type DeviceState = {
  initialForeground?: "app" | "shopee" | "chrome";
  uiXml?: string;
  sdk?: string;
  userState?: string;
  notificationAppops?: string;
  packageDump?: string;
  serviceQuery?: string;
  merchantNotifications?: string;
  otherNotifications?: string;
  services?: string;
};

type ServerSettings = {
  enabled: boolean;
  usage_stats_enabled: boolean;
  background_prompts_enabled: boolean;
  feature_enabled: boolean;
};

let tempDir = "";

afterEach(async () => {
  vi.unstubAllGlobals();
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = "";
  }
});

// Stateful fake phone: `am start`/`monkey` move the foreground app, and the
// notification dump shows the 7102 prompt only while the merchant is foreground
// (the app cancels it once /gototrack/activate opens).
function fakeAdbScript(stateDir: string) {
  return `#!/bin/sh
STATE="${stateDir}"
echo "$*" >> "$STATE/adb.log"
if [ "$1" = "version" ]; then
  echo "Android Debug Bridge version 1.0.41"
  exit 0
fi
if [ "$1" = "-s" ]; then
  shift 2
fi
if [ "$1" = "devices" ]; then
  printf 'List of devices attached\\nSEEKER123\\tdevice\\n'
  exit 0
fi
case "$1" in
  reverse)
    echo "UsbFfs tcp:8081 tcp:8081"
    exit 0
    ;;
  logcat)
    echo "I ActivityTaskManager: START u0 {act=android.intent.action.VIEW dat=gogocash://auth/callback?token=${fakeJwt}&callbackUrl=%2F}"
    exit 0
    ;;
  exec-out)
    if [ "$2" = "screencap" ]; then
      printf 'PNGDATA'
      exit 0
    fi
    if [ "$2" = "uiautomator" ]; then
      if [ -f "$STATE/ui.xml" ]; then
        cat "$STATE/ui.xml"
        exit 0
      fi
      printf '%s' '<hierarchy><node text="GoGoTrack" content-desc="${fakeJwt}" bounds="[0,0][1080,200]" /><node text="Activate cashback" resource-id="gototrack-activate-cashback-button" bounds="[100,1800][980,1960]" /></hierarchy>'
      exit 0
    fi
    ;;
  shell)
    case "$2" in
      am*)
        case " $* " in
          *"invl.me"*) echo chrome > "$STATE/fg" ;;
          *) echo app > "$STATE/fg" ;;
        esac
        echo "Starting: Intent"
        exit 0
        ;;
      monkey)
        echo shopee > "$STATE/fg"
        echo "Events injected: 1"
        exit 0
        ;;
      getprop)
        cat "$STATE/sdk.txt"
        exit 0
        ;;
      pm)
        case "$3" in
          path)
            echo "package:/data/app/co.gogocash.app/base.apk"
            exit 0
            ;;
          list)
            printf 'package:co.gogocash.app\\npackage:com.lazada.android\\npackage:com.shopee.th\\n'
            exit 0
            ;;
          grant)
            exit 0
            ;;
        esac
        ;;
      appops)
        if [ "$5" = "POST_NOTIFICATION" ]; then
          cat "$STATE/appops-notification.txt"
        else
          echo "GET_USAGE_STATS: allow"
        fi
        exit 0
        ;;
      cmd)
        if [ "$3" = "package" ] && [ "$4" = "query-services" ]; then
          cat "$STATE/query-services.txt"
          exit 0
        fi
        echo ok
        exit 0
        ;;
      dumpsys)
        case "$3" in
          window)
            echo "  mLastIntent=Intent { act=android.intent.action.VIEW dat=gogocash://auth/callback?token=${fakeJwt}&callbackUrl=%2F }"
            case "$(cat "$STATE/fg" 2>/dev/null)" in
              app) echo "mCurrentFocus=Window{abc u0 co.gogocash.app/co.gogocash.app.MainActivity}" ;;
              shopee) echo "mCurrentFocus=Window{abc u0 com.shopee.th/com.shopee.app.ui.home.HomeActivity_}" ;;
              chrome) echo "mCurrentFocus=Window{abc u0 com.android.chrome/org.chromium.chrome.browser.ChromeTabbedActivity}" ;;
              *) echo "mCurrentFocus=Window{abc u0 com.android.launcher3/com.android.launcher3.Launcher}" ;;
            esac
            exit 0
            ;;
          trust)
            echo "deviceLocked=0"
            exit 0
            ;;
          user)
            cat "$STATE/user.txt"
            exit 0
            ;;
          package)
            cat "$STATE/package.txt"
            exit 0
            ;;
          notification)
            if [ "$(cat "$STATE/fg" 2>/dev/null)" = "shopee" ]; then
              cat "$STATE/notification-merchant.txt"
            else
              cat "$STATE/notification-other.txt"
            fi
            exit 0
            ;;
          activity)
            cat "$STATE/services.txt"
            exit 0
            ;;
        esac
        ;;
      input|wm|svc|settings)
        echo ok
        exit 0
        ;;
    esac
    ;;
esac
echo "unexpected adb args: $*" >&2
exit 1
`;
}

async function createFakePhone(device: DeviceState = {}) {
  tempDir = await mkdtemp(join(tmpdir(), "gototrack-acceptance-"));
  const stateDir = join(tempDir, "state");
  const evidenceDir = join(tempDir, "evidence");
  const adbPath = join(tempDir, "adb");
  await mkdir(stateDir, { recursive: true });
  if (device.initialForeground) await writeFile(join(stateDir, "fg"), `${device.initialForeground}\n`);
  if (device.uiXml) await writeFile(join(stateDir, "ui.xml"), device.uiXml);
  await writeFile(join(stateDir, "sdk.txt"), `${device.sdk ?? "36"}\n`);
  await writeFile(
    join(stateDir, "user.txt"),
    `Users:\n  UserInfo{0:Owner:4c13} running\n    State: ${device.userState ?? "RUNNING_UNLOCKED"}\n`,
  );
  await writeFile(
    join(stateDir, "appops-notification.txt"),
    device.notificationAppops ?? "No operations.\nDefault mode: allow\n",
  );
  await writeFile(
    join(stateDir, "package.txt"),
    device.packageDump ??
      [
        "    requested permissions:",
        "      android.permission.POST_NOTIFICATIONS",
        "    runtime permissions:",
        "      android.permission.POST_NOTIFICATIONS: granted=true, flags=[ USER_SENSITIVE_WHEN_GRANTED ]",
      ].join("\n"),
  );
  await writeFile(
    join(stateDir, "query-services.txt"),
    device.serviceQuery ?? "co.gogocash.app/co.gogocash.gototrack.GototrackMonitorService\n",
  );
  // Every text the fake phone returns carries the JWT, so any evidence writer
  // that skips redaction fails the leak test.
  const tokenLine = [
    `      android.intent.extra.REFERRER=gogocash://auth/callback?token=${fakeJwt}`,
    "      AppSettings: co.gogocash.app (10398) importance=DEFAULT userSet=false",
  ].join("\n");
  await writeFile(
    join(stateDir, "notification-merchant.txt"),
    [device.merchantNotifications ?? [monitorRecord, promptRecordAt(1790383600000)].join("\n"), tokenLine].join("\n"),
  );
  await writeFile(
    join(stateDir, "notification-other.txt"),
    [device.otherNotifications ?? monitorRecord, tokenLine].join("\n"),
  );
  await writeFile(join(stateDir, "services.txt"), [device.services ?? foregroundServiceRecord, tokenLine].join("\n"));
  await writeFile(adbPath, fakeAdbScript(stateDir));
  await chmod(adbPath, 0o755);

  return { adbPath, evidenceDir, stateDir };
}

function stubApi(initial: Partial<ServerSettings> = {}) {
  const settings: ServerSettings = {
    enabled: false,
    usage_stats_enabled: false,
    background_prompts_enabled: false,
    feature_enabled: true,
    ...initial,
  };
  const settingsWrites: unknown[] = [];

  const handler = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const path = new URL(String(url)).pathname;
    const method = init.method || "GET";
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

    if (path === "/gototrack/merchants") {
      return json([{ merchant_id: "shopee-th", android_packages: ["com.shopee.th"] }]);
    }
    if (path === "/gototrack/settings" && method === "GET") {
      return json({ user_id: "qa-user", ...settings });
    }
    if (path === "/gototrack/settings" && method === "POST") {
      const body = JSON.parse(String(init.body));
      settingsWrites.push(body);
      if (body.enabled !== undefined) settings.enabled = body.enabled;
      if (body.usageStatsEnabled !== undefined) settings.usage_stats_enabled = body.usageStatsEnabled;
      if (body.backgroundPromptsEnabled !== undefined) {
        settings.background_prompts_enabled = body.backgroundPromptsEnabled;
      }
      return json({ user_id: "qa-user", ...settings }, 201);
    }
    if (path === "/gototrack/detect") {
      if (!settings.enabled) {
        return json({ statusCode: 400, message: "GoGoTrack tracking is disabled" }, 400);
      }
      return json({
        detectionEventId: "det-1",
        matched: true,
        merchantId: "shopee-th",
        merchantName: "Shopee",
        offerId: 101,
        networkMerchantId: 202,
        recommendedAction: "activate",
      });
    }
    if (path === "/gototrack/activate") {
      return json({ activationEventId: "act-1", deeplink: "https://invl.me/cl0shopee" });
    }
    throw new Error(`unexpected fetch ${method} ${path}`);
  };
  vi.stubGlobal("fetch", vi.fn(handler));

  return { settings, settingsWrites, handler };
}

function acceptanceOptions(argv: string[], phone: { adbPath: string; evidenceDir: string }, overrides = {}) {
  return {
    // The CLI reads the token from the environment at parse time, which is what
    // turns on the auth-token inject under --require-nudge.
    ...preflight.parseArgs(argv, { NODE_ENV: "test", GOGOTRACK_AUTH_TOKEN: fakeJwt }),
    adb: phone.adbPath,
    apiUrl: "https://api.example.test",
    authToken: fakeJwt,
    evidenceDir: phone.evidenceDir,
    checkpointDelayMs: 0,
    devClientLoadWaitMs: 0,
    waitForUnlockMs: 0,
    backgroundPromptSettleMs: 0,
    ...overrides,
  };
}

describe("GoGoTrack physical-device acceptance preflight (#2556)", () => {
  it("canonical command > given a ready phone and API > then every check passes in a fixed order", async () => {
    const phone = await createFakePhone();
    const api = stubApi();

    const report = await preflight.runAcceptance(acceptanceOptions(canonicalArgv, phone));

    expect(report.results.filter((item: { status: string }) => item.status !== "pass")).toEqual([]);
    expect(report.results.map((item: { name: string }) => item.name)).toEqual(canonicalResultNames);
    expect(preflight.preflightExitCode(report)).toBe(0);
    // --enable-tracking turns on exactly what android_package detection and the
    // background prompt need, in one write.
    expect(api.settingsWrites).toEqual([
      { enabled: true, usageStatsEnabled: true, backgroundPromptsEnabled: true },
    ]);
  });

  it("canonical command > given the JWT is injected on device > then no evidence file or report contains it", async () => {
    const phone = await createFakePhone();
    stubApi();

    const report = await preflight.runAcceptance(acceptanceOptions(canonicalArgv, phone));

    expect(JSON.stringify(report)).not.toContain(fakeJwt);
    const inject = report.results.find((item: { name: string }) => item.name === "GoGoCash auth token inject");
    expect(inject.detail).toContain("token=<redacted>");
    const evidenceFiles = await readdir(phone.evidenceDir);
    expect(evidenceFiles).toEqual(
      expect.arrayContaining(["device-logcat.txt", "gototrack-hub-window.txt", "gototrack-hub-ui.xml", "background-prompt-merchant-foreground.txt"]),
    );
    for (const file of evidenceFiles.filter((name) => !name.endsWith(".png"))) {
      const text = await readFile(join(phone.evidenceDir, file), "utf8");
      expect(text, file).not.toContain(fakeJwt);
    }
    expect(await readFile(join(phone.evidenceDir, "device-logcat.txt"), "utf8")).toContain("token=<redacted>");
  });

  it("report redaction > given an API error page that echoes the bearer token > then stdout and the report never carry it", async () => {
    const phone = await createFakePhone();
    const api = stubApi();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        if (new URL(String(url)).pathname === "/gototrack/merchants") {
          // Some proxies echo request headers in their error pages; the preflight
          // copies the first 200 characters of an error body into the detail.
          return new Response(`bad gateway; Authorization: Bearer ${fakeJwt}`, { status: 502 });
        }
        return api.handler(url, init);
      }),
    );

    const report = await preflight.runAcceptance(acceptanceOptions(["--merchant-packages", "com.shopee.th"], phone));

    const catalog = report.results.find((item: { name: string }) => item.name === "staging merchant catalog");
    expect(catalog.status).toBe("fail");
    expect(JSON.stringify(report)).not.toContain(fakeJwt);
    expect(catalog.detail).toContain("<redacted>");
  });

  it("canonical command > given a passing run > then the acceptance checklist has no missing or failing rows it can prove", async () => {
    const phone = await createFakePhone();
    stubApi();

    await preflight.runAcceptance(acceptanceOptions(canonicalArgv, phone));
    const checklist = await readFile(join(phone.evidenceDir, "acceptance-checklist.md"), "utf8");

    // Only the rows for flags the canonical run does not pass may be unchecked;
    // a row whose result name drifts would show up here as "missing".
    expect(checklist.split("\n").filter((line) => line.startsWith("- [ ]"))).toEqual([
      "- [ ] Dev-client APK hash verified: missing",
      "- [ ] Metro ADB reverse configured: missing",
    ]);
    expect(checklist).toContain("- [x] Usage Access granted: pass");
    expect(checklist).toContain("- [x] Supported merchant foreground: pass");
    expect(checklist).toContain("- background-prompt-merchant-foreground.txt");
  });

  it("--require-background-prompt > without --return-to-gototrack > then the gate still runs instead of passing silently", async () => {
    const phone = await createFakePhone({ merchantNotifications: monitorRecord, otherNotifications: monitorRecord });
    stubApi({ enabled: true, usage_stats_enabled: true, background_prompts_enabled: true });

    const report = await preflight.runAcceptance(
      acceptanceOptions(
        ["--merchant-packages", "com.shopee.th", "--open-merchant", "--require-background-prompt"],
        phone,
      ),
    );

    expect(report.results).toContainEqual(
      expect.objectContaining({ name: "GoGoTrack monitor service running", status: "pass" }),
    );
    expect(report.results).toContainEqual(
      expect.objectContaining({ name: "GoGoTrack background prompt notification", status: "fail" }),
    );
    expect(preflight.preflightExitCode(report)).toBe(1);
  });

  it("--require-background-prompt > given only a prompt left over from an earlier run > then fails instead of passing on it", async () => {
    const leftover = [monitorRecord, promptRecordAt(1790383459139)].join("\n");
    const phone = await createFakePhone({ merchantNotifications: leftover, otherNotifications: leftover });
    stubApi({ enabled: true, usage_stats_enabled: true, background_prompts_enabled: true });

    const report = await preflight.runAcceptance(
      acceptanceOptions(["--merchant-packages", "com.shopee.th", "--open-merchant", "--require-background-prompt"], phone),
    );

    expect(report.results).toContainEqual(
      expect.objectContaining({
        name: "GoGoTrack background prompt notification",
        status: "fail",
        detail: expect.stringContaining("left over"),
      }),
    );
  });

  it("--require-background-prompt > given a leftover prompt that the monitor re-posts > then the fresh post passes", async () => {
    const phone = await createFakePhone({
      otherNotifications: [monitorRecord, promptRecordAt(1790383459139)].join("\n"),
      merchantNotifications: [monitorRecord, promptRecordAt(1790387000000)].join("\n"),
    });
    stubApi({ enabled: true, usage_stats_enabled: true, background_prompts_enabled: true });

    const report = await preflight.runAcceptance(
      acceptanceOptions(["--merchant-packages", "com.shopee.th", "--open-merchant", "--require-background-prompt"], phone),
    );

    expect(report.results).toContainEqual(
      expect.objectContaining({
        name: "GoGoTrack background prompt notification",
        status: "pass",
        detail: expect.stringContaining("merchant-foreground"),
      }),
    );
  });

  it("monitor service probe > given the APK was built without GoGoTrack > then fails with the rebuild hint", async () => {
    const phone = await createFakePhone({ serviceQuery: "No services found\n" });
    stubApi({ enabled: true, usage_stats_enabled: true });

    const report = await preflight.runAcceptance(
      acceptanceOptions(["--merchant-packages", "com.shopee.th"], phone),
    );

    expect(report.results).toContainEqual(
      expect.objectContaining({
        name: "GoGoTrack monitor service in APK",
        status: "fail",
        detail: expect.stringContaining("EAS rebuild"),
      }),
    );
  });

  it("POST_NOTIFICATIONS probe > given the permission is denied > then fails the background prompt run without granting it", async () => {
    const phone = await createFakePhone({
      packageDump: "      android.permission.POST_NOTIFICATIONS: granted=false, flags=[ USER_SENSITIVE_WHEN_DENIED ]",
    });
    stubApi({ enabled: true, usage_stats_enabled: true, background_prompts_enabled: true });

    const report = await preflight.runAcceptance(
      acceptanceOptions(["--merchant-packages", "com.shopee.th", "--require-background-prompt"], phone),
    );

    expect(report.results).toContainEqual(
      expect.objectContaining({ name: "GoGoCash POST_NOTIFICATIONS permission", status: "fail" }),
    );
    const adbLog = await readFile(join(phone.stateDir, "adb.log"), "utf8");
    expect(adbLog).not.toContain("pm grant");
  });

  it("tracking settings > given tracking is off and --enable-tracking is absent > then fails before detect and writes nothing", async () => {
    const phone = await createFakePhone();
    const api = stubApi();

    const report = await preflight.runAcceptance(
      acceptanceOptions(["--merchant-packages", "com.shopee.th", "--detect-package", "com.shopee.th"], phone),
    );

    expect(report.results).toContainEqual(
      expect.objectContaining({
        name: "GoGoTrack tracking enabled",
        status: "fail",
        detail: expect.stringContaining("--enable-tracking"),
      }),
    );
    expect(report.results.map((item: { name: string }) => item.name)).not.toContain("GoGoTrack tracking enable");
    expect(api.settingsWrites).toEqual([]);
  });

  it("tracking settings > given tracking is already on > then --enable-tracking does not write", async () => {
    const phone = await createFakePhone();
    const api = stubApi({ enabled: true, usage_stats_enabled: true, background_prompts_enabled: true });

    const report = await preflight.runAcceptance(
      acceptanceOptions(["--merchant-packages", "com.shopee.th", "--enable-tracking"], phone),
    );

    expect(report.results).toContainEqual(
      expect.objectContaining({ name: "GoGoTrack tracking enable", status: "pass", detail: expect.stringContaining("already") }),
    );
    expect(api.settingsWrites).toEqual([]);
  });

  it("tracking settings > given the server kill switch > then --enable-tracking skips the write and points at GOGOTRACK_ENABLED", async () => {
    const phone = await createFakePhone();
    const api = stubApi({ feature_enabled: false });

    const report = await preflight.runAcceptance(
      acceptanceOptions(["--merchant-packages", "com.shopee.th", "--detect-package", "com.shopee.th", "--enable-tracking"], phone),
    );

    expect(api.settingsWrites).toEqual([]);
    expect(report.results).toContainEqual(
      expect.objectContaining({ name: "GoGoTrack tracking enable", status: "fail", detail: expect.stringContaining("paused") }),
    );
    const enabled = report.results.find((item: { name: string }) => item.name === "GoGoTrack tracking enabled");
    expect(enabled.detail).toContain("GOGOTRACK_ENABLED");
    expect(enabled.detail).not.toContain("--enable-tracking");
  });

  it("monitor service probe > given the phone was not unlocked since boot > then asks for an unlock, not an EAS rebuild", async () => {
    const phone = await createFakePhone({ serviceQuery: "No services found\n", userState: "RUNNING_LOCKED" });
    stubApi({ enabled: true, usage_stats_enabled: true });

    const report = await preflight.runAcceptance(acceptanceOptions(["--merchant-packages", "com.shopee.th"], phone));

    const probe = report.results.find((item: { name: string }) => item.name === "GoGoTrack monitor service in APK");
    expect(probe).toMatchObject({ status: "fail", detail: expect.stringContaining("unlocked once since boot") });
    expect(probe.detail).not.toContain("EAS rebuild");
  });

  it("POST_NOTIFICATIONS probe > given Android 12 with GoGoCash notifications blocked > then fails the background prompt run", async () => {
    const phone = await createFakePhone({ sdk: "31", notificationAppops: "POST_NOTIFICATION: ignore; time=+2d\n" });
    stubApi({ enabled: true, usage_stats_enabled: true, background_prompts_enabled: true });

    const report = await preflight.runAcceptance(
      acceptanceOptions(["--merchant-packages", "com.shopee.th", "--require-background-prompt"], phone),
    );

    expect(report.results).toContainEqual(
      expect.objectContaining({ name: "GoGoCash POST_NOTIFICATIONS permission", status: "fail" }),
    );
  });

  it("--require-background-prompt > given the hub primes before the merchant > then the hub opens before Shopee", async () => {
    const phone = await createFakePhone();
    stubApi({ enabled: true, usage_stats_enabled: true, background_prompts_enabled: true });

    await preflight.runAcceptance(
      acceptanceOptions(["--merchant-packages", "com.shopee.th", "--open-merchant", "--require-background-prompt"], phone),
    );

    const adbLog = (await readFile(join(phone.stateDir, "adb.log"), "utf8")).split("\n");
    const hubOpen = adbLog.findIndex((line) => line.includes("gogocash://gototrack"));
    const merchantOpen = adbLog.findIndex((line) => line.includes("monkey -p com.shopee.th"));
    expect(hubOpen).toBeGreaterThan(-1);
    expect(hubOpen).toBeLessThan(merchantOpen);
  });

  it("--require-background-prompt > given the operator opened the merchant by hand > then the hub prime is skipped and the merchant keeps the foreground", async () => {
    const phone = await createFakePhone({ initialForeground: "shopee" });
    stubApi({ enabled: true, usage_stats_enabled: true, background_prompts_enabled: true });

    const report = await preflight.runAcceptance(
      acceptanceOptions(
        ["--merchant-packages", "com.shopee.th", "--require-foreground", "--require-background-prompt"],
        phone,
      ),
    );

    expect(report.results).toContainEqual(
      expect.objectContaining({ name: "GoGoTrack hub primed", status: "warn" }),
    );
    expect(report.results).toContainEqual(
      expect.objectContaining({ name: "foreground merchant app", status: "pass" }),
    );
    expect(report.results).toContainEqual(
      expect.objectContaining({ name: "GoGoTrack background prompt notification", status: "pass" }),
    );
    expect(await readFile(join(phone.stateDir, "adb.log"), "utf8")).not.toContain("gogocash://gototrack");
    expect(preflight.preflightExitCode(report)).toBe(0);
  });

  it("hub prime > given the hub never renders > then retries the deep link, saves the UI dump, and fails", async () => {
    const phone = await createFakePhone({ uiXml: '<hierarchy><node text="Sign in to GoGoCash" /></hierarchy>' });
    stubApi({ enabled: true, usage_stats_enabled: true, background_prompts_enabled: true });

    const report = await preflight.runAcceptance(
      acceptanceOptions(["--merchant-packages", "com.shopee.th", "--open-merchant", "--require-background-prompt"], phone, {
        hubPrimeTimeoutMs: 2500,
      }),
    );

    expect(report.results).toContainEqual(
      expect.objectContaining({ name: "GoGoTrack hub primed", status: "fail", detail: expect.stringContaining("signed out") }),
    );
    const hubOpens = (await readFile(join(phone.stateDir, "adb.log"), "utf8"))
      .split("\n")
      .filter((line) => line.includes("gogocash://gototrack"));
    expect(hubOpens.length).toBeGreaterThanOrEqual(2);
    expect(await readFile(join(phone.evidenceDir, "gototrack-hub-prime-ui.xml"), "utf8")).toContain("Sign in");
  });

  it("--open-merchant > given several installed merchants > then opens the --detect-package merchant", async () => {
    const phone = await createFakePhone();
    stubApi({ enabled: true, usage_stats_enabled: true });

    const report = await preflight.runAcceptance(
      acceptanceOptions(
        ["--merchant-packages", "com.lazada.android,com.shopee.th", "--detect-package", "com.shopee.th", "--open-merchant"],
        phone,
      ),
    );

    expect(report.results).toContainEqual(
      expect.objectContaining({ name: "supported merchant launch", detail: expect.stringContaining("com.shopee.th") }),
    );
  });
});

describe("GoGoTrack preflight helpers (#2556)", () => {
  it("monitorServiceInApkResult > given the resolved component > then passes", () => {
    expect(
      preflight.monitorServiceInApkResult("co.gogocash.app", {
        ok: true,
        stdout: "co.gogocash.app/co.gogocash.gototrack.GototrackMonitorService",
      }),
    ).toMatchObject({ name: "GoGoTrack monitor service in APK", status: "pass" });
  });

  it("parsePostNotificationsGrant > given runtime grant lines > then reads granted state", () => {
    expect(preflight.parsePostNotificationsGrant("android.permission.POST_NOTIFICATIONS: granted=true, flags=[ ]")).toBe(true);
    expect(preflight.parsePostNotificationsGrant("android.permission.POST_NOTIFICATIONS: granted=false, flags=[ ]")).toBe(false);
    expect(preflight.parsePostNotificationsGrant("requested permissions:\n  android.permission.POST_NOTIFICATIONS")).toBeNull();
  });

  it("postNotificationsPermissionResult > given Android 12 with notifications blocked > then fails the prompt run", () => {
    expect(
      preflight.postNotificationsPermissionResult({
        appPackage: "co.gogocash.app",
        packageRun: { ok: true, stdout: "" },
        required: true,
        sdkInt: 31,
        notificationDump: "      AppSettings: co.gogocash.app (10398) importance=NONE userSet=true",
      }),
    ).toMatchObject({ status: "fail", detail: expect.stringContaining("blocked") });
  });

  it("postNotificationsPermissionResult > given Android 16 where the permission was never granted > then keeps the --grant-notifications remedy", () => {
    // Real shape from the Seeker: an ungranted app also shows importance=NONE.
    const outcome = preflight.postNotificationsPermissionResult({
      appPackage: "co.gogocash.app",
      packageRun: { ok: true, stdout: "      android.permission.POST_NOTIFICATIONS: granted=false, flags=[ ]" },
      required: true,
      sdkInt: 36,
      notificationDump: "      AppSettings: co.gogocash.app (10398) importance=NONE userSet=false",
      appopsOutput: "Uid mode: POST_NOTIFICATION: ignore",
    });

    expect(outcome).toMatchObject({ status: "fail", detail: expect.stringContaining("--grant-notifications") });
    expect(outcome.detail).toContain("granted=false");
  });

  it("writeEvidenceBundle > given an empty token= before an escaped quote > then preflight-report.json stays valid JSON", async () => {
    tempDir = await mkdtemp(join(tmpdir(), "gototrack-report-json-"));
    const report = preflight.redactReport({
      context: { device: "SEEKER123" },
      results: [
        {
          name: "protected detection probe",
          status: "fail",
          detail: 'POST /gototrack/detect returned 400: {"message":"bad callback https://x.test/cb?token=","statusCode":400}',
        },
      ],
    });

    preflight.writeEvidenceBundle(report, tempDir, "node scripts/gototrack-preflight.mjs");

    const written = JSON.parse(await readFile(join(tempDir, "preflight-report.json"), "utf8"));
    expect(written.results[0].detail).toContain("statusCode");
  });

  it("postNotificationsPermissionResult > given Android 12 > then passes because the permission is install-time", () => {
    expect(
      preflight.postNotificationsPermissionResult({
        appPackage: "co.gogocash.app",
        packageRun: { ok: true, stdout: "" },
        required: true,
        sdkInt: 32,
      }),
    ).toMatchObject({ status: "pass" });
  });

  it("trackingSettingsResult > given the server kill switch > then names it", () => {
    expect(
      preflight.trackingSettingsResult(
        { enabled: true, usage_stats_enabled: true, feature_enabled: false },
        { detectPackage: "com.shopee.th" },
      ),
    ).toMatchObject({ status: "fail", detail: expect.stringContaining("GOGOTRACK_ENABLED") });
  });

  it("redactSecrets > given a token, its URL-encoded form and a stray JWT > then removes all of them", () => {
    const token = "opaque/token+value==";
    const text = [
      `plain ${token}`,
      `encoded ${encodeURIComponent(token)}`,
      `callback gogocash://auth/callback?token=abc123&callbackUrl=%2F`,
      `jwt ${fakeJwt}`,
    ].join("\n");

    const redacted = preflight.redactSecrets(text, [token]);

    expect(redacted).not.toContain(token);
    expect(redacted).not.toContain(encodeURIComponent(token));
    expect(redacted).not.toContain("abc123");
    expect(redacted).not.toContain(fakeJwt);
    expect(redacted).toContain("callbackUrl=%2F");
  });

  it("withDefaultEvidenceDir > given a device gate without --evidence-dir > then picks a timestamped temp directory", () => {
    const options = preflight.withDefaultEvidenceDir(
      preflight.parseArgs(["--require-nudge"], { NODE_ENV: "test" }),
      new Date("2026-09-26T01:02:03.456Z"),
    );

    expect(options.evidenceDir).toBe(join(tmpdir(), "gototrack-preflight", "2026-09-26T01-02-03-456Z"));
  });

  it("withDefaultEvidenceDir > given an explicit directory or no device gate > then leaves it alone", () => {
    expect(
      preflight.withDefaultEvidenceDir(preflight.parseArgs(["--require-nudge", "--evidence-dir", "/tmp/x"], { NODE_ENV: "test" }))
        .evidenceDir,
    ).toBe("/tmp/x");
    expect(preflight.withDefaultEvidenceDir(preflight.parseArgs([], { NODE_ENV: "test" })).evidenceDir).toBe("");
  });

  it("parseArgs > given --enable-tracking > then opts in to the settings write", () => {
    expect(preflight.parseArgs(["--enable-tracking"], { NODE_ENV: "test" }).enableTracking).toBe(true);
    expect(preflight.parseArgs([], { NODE_ENV: "test" }).enableTracking).toBe(false);
  });

  it("withDefaultEvidenceDir > given a default was picked > then it does not create the directory itself", () => {
    const options = preflight.withDefaultEvidenceDir(
      preflight.parseArgs(["--require-background-prompt"], { NODE_ENV: "test" }),
      new Date("2001-02-03T04:05:06.789Z"),
    );

    expect(options.evidenceDir).toContain("2001-02-03T04-05-06-789Z");
    expect(existsSync(options.evidenceDir)).toBe(false);
  });

  it("parseArgs > given GOGOSENSE_ENABLE_TRACKING in the shell > then the server write stays off", () => {
    expect(
      preflight.parseArgs([], { NODE_ENV: "test", GOGOSENSE_ENABLE_TRACKING: "1" }).enableTracking,
    ).toBe(false);
  });

  it("parseArgs > given --auth-token=<value> > then reads the token", () => {
    expect(preflight.parseArgs([`--auth-token=${fakeJwt}`], { NODE_ENV: "test" }).authToken).toBe(fakeJwt);
  });

  it("parseArgs > given a pasted token as a stray argument > then the error does not echo it", () => {
    expect(() => preflight.parseArgs([fakeJwt], { NODE_ENV: "test" })).toThrow("Unknown argument: <redacted-jwt>");
  });

  it("redactReport > given an opaque token and a token= value before an escaped quote > then keeps valid JSON and drops both", () => {
    const opaque = "opaque-session-token-123";
    const report = preflight.redactReport(
      {
        context: { apiUrl: "https://api.example.test" },
        results: [
          { name: "a", status: "fail", detail: `adb failed for gogocash://auth/callback?token=${opaque}` },
          { name: "b", status: "fail", detail: 'POST /gototrack/detect returned 400: {"url":"https://a.test/cb?token=abc"}' },
        ],
      },
      [opaque],
    );

    expect(JSON.stringify(report)).not.toContain(opaque);
    expect(report.results[1].detail).toBe(
      'POST /gototrack/detect returned 400: {"url":"https://a.test/cb?token=<redacted>"}',
    );
  });

  it("parseAppNotificationsBlocked > given importance=NONE or a blocked app-op > then reports the block", () => {
    expect(
      preflight.parseAppNotificationsBlocked({
        notificationDump: "      AppSettings: co.gogocash.app (10398) importance=NONE userSet=true",
        appPackage: "co.gogocash.app",
      }),
    ).toContain("importance=NONE");
    expect(
      preflight.parseAppNotificationsBlocked({ appopsOutput: "POST_NOTIFICATION: ignore; time=+1d", appPackage: "co.gogocash.app" }),
    ).toContain("ignore");
    expect(
      preflight.parseAppNotificationsBlocked({
        notificationDump: "      AppSettings: co.gogocash.app (10398) importance=DEFAULT userSet=false",
        appopsOutput: "No operations.\nDefault mode: allow",
        appPackage: "co.gogocash.app",
      }),
    ).toBe("");
  });

  it("parseUserZeroLocked > given user 0 before the first unlock > then reports locked", () => {
    expect(preflight.parseUserZeroLocked("  UserInfo{0:Owner:4c13} running\n    State: RUNNING_LOCKED")).toBe(true);
    expect(preflight.parseUserZeroLocked("  UserInfo{0:Owner:4c13} running\n    State: RUNNING_UNLOCKED")).toBe(false);
  });
});
