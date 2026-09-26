#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

import {
  resolveGoGoTrackApiUrl,
  resolveGoGoTrackAuthToken,
} from "./gototrackEnv.mjs";

// api-staging.gogocash.co returned Railway edge 404 "Application not found"
// on 2026-09-07 (no bound service). Preview is the live non-production lane.
const defaultApiUrl = "https://api-preview.gogocash.co";
const defaultAppPackage = "co.gogocash.app";
const defaultMetroPort = 8081;
const defaultDevClientLoadWaitMs = 20000;
const defaultWaitForUnlockMs = 120000;
const defaultGototrackHubPath = "/gototrack";
const defaultAuthCallbackPath = "/";
const defaultGototrackUrl = "gogocash://gototrack";
const devClientExpoScheme = "exp+gogocash-mobile";
const merchantCatalogPath = "/gototrack/merchants";
const activationNudgeMarkers = [
  "Activate cashback",
  "gototrack-activate-cashback-button",
  "gototrack-activation-nudge",
  "Activate cashback for",
  "Cashback available",
  "เปิดใช้งานเงินคืน",
  "Activate GoGoTrack cashback",
];
// Native identifiers from modules/gototrack-detector (GototrackMonitorService.kt).
// The background-prompt gate matches these on the app's own notification and
// service records only: copy such as "Accept" also appears in other apps'
// notifications, and the gototrack_prompt channel is registered whether or not a
// prompt was ever posted.
const gototrackMonitorServiceClass = "co.gogocash.gototrack.GototrackMonitorService";
const gototrackMonitorChannelId = "gototrack_monitor";
const gototrackPromptChannelId = "gototrack_prompt";
const gototrackMonitorNotificationId = "7101";
const gototrackPromptNotificationId = "7102";
// The monitor polls UsageStats every 3 s; give it a few polls plus the detect
// round trip before sampling notifications.
const defaultBackgroundPromptSettleMs = 8000;
// `dumpsys notification` for the whole device exceeds Node's 1 MB spawnSync
// default on a real phone (1.68 MB on the Seeker), which truncates the output.
const largeDumpMaxBuffer = 16 * 1024 * 1024;
const gototrackHubMarkers = ["GoGoTrack", "Protected tracking", "PROTECTED TRACKING"];

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function amStartViewShellArgs(targetUrl, appPackage) {
  return ["shell", `am start -a android.intent.action.VIEW -d ${shellQuote(targetUrl)} ${appPackage}`];
}

function buildAuthCallbackUrl(authToken, callbackPath = defaultGototrackHubPath) {
  const params = new URLSearchParams({
    token: authToken,
    callbackUrl: callbackPath,
  });
  return `gogocash://auth/callback?${params.toString()}`;
}

function authCallbackLaunchArgs(appPackage, authToken, callbackPath = defaultGototrackHubPath) {
  return amStartViewShellArgs(buildAuthCallbackUrl(authToken, callbackPath), appPackage);
}

function deviceScreenBlockedMessage(uiXml = "", windowStdout = "") {
  if (
    uiXml.includes("keyguard_pin_view") ||
    uiXml.includes("Unlock with PIN") ||
    uiXml.includes("keyguard_security_container")
  ) {
    return "device keyguard is showing — unlock the phone (PIN/fingerprint) before --require-nudge preflight";
  }

  const focusLine =
    windowStdout.split(/\r?\n/).find((line) => line.includes("mCurrentFocus=")) ?? "";
  if (focusLine.includes("NotificationShade") || focusLine.includes("Keyguard")) {
    return "notification shade or keyguard is focused — unlock the phone and collapse notifications";
  }

  if (windowStdout.includes("isKeyguardShowing=true")) {
    return "device keyguard is showing — unlock the phone (PIN/fingerprint) before --require-nudge preflight";
  }

  return "";
}

function uiXmlContainsGoGoTrackHub(uiXml = "") {
  return gototrackHubMarkers.some((marker) => uiXml.includes(marker));
}

// The consent prompt's affirmative label is platform-scoped since App Review
// 5.1.2(i) (2026-08-13): native reads "Allow analytics", web still reads
// "Accept all cookies". Both are matched so this preflight keeps dismissing the
// prompt on binaries built either side of that change.
const consentAcceptLabels = ["Allow analytics", "Accept all cookies"];

function dismissCookieBannerFromXml(adb, deviceOptions, uiXml = "") {
  const label = consentAcceptLabels.find((candidate) => uiXml.includes(candidate));
  if (!label) {
    return false;
  }

  for (const nodeMatch of uiXml.matchAll(/<node\b[^>]*>/g)) {
    const node = nodeMatch[0];
    if (!node.includes(`text="${label}"`)) continue;
    const bounds = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!bounds) continue;

    const [, left, top, right, bottom] = bounds.map(Number);
    const x = Math.round((left + right) / 2);
    const y = Math.round((top + bottom) / 2);
    run(adb, adbArgs(deviceOptions, ["shell", "input", "tap", String(x), String(y)]), {
      timeoutMs: 5000,
    });
    return true;
  }

  return false;
}

function buildDevClientLaunchUrl(metroPort = defaultMetroPort, host = "127.0.0.1") {
  const metroUrl = `http://${host}:${metroPort}`;
  return `${devClientExpoScheme}://expo-development-client/?url=${encodeURIComponent(metroUrl)}`;
}

function prepareDeviceScreenCommands() {
  return [
    ["shell", "input", "keyevent", "224"],
    ["shell", "wm", "dismiss-keyguard"],
    ["shell", "cmd", "statusbar", "collapse"],
  ];
}

function configureDeviceStayAwakeCommands() {
  return [
    ["shell", "svc", "power", "stayon", "usb"],
    ["shell", "settings", "put", "system", "screen_off_timeout", "600000"],
    ["shell", "settings", "put", "global", "stay_on_while_plugged_in", "3"],
  ];
}

function runConfigureDeviceStayAwake(adb, deviceOptions) {
  for (const command of configureDeviceStayAwakeCommands()) {
    run(adb, adbArgs(deviceOptions, command), { timeoutMs: 5000 });
  }
}

function parseDeviceLocked(trustStdout = "") {
  const match = trustStdout.match(/deviceLocked=(\d)/);
  return match ? match[1] === "1" : false;
}

function parseCurrentFocusPackage(windowStdout = "") {
  const match = windowStdout.match(/mCurrentFocus=Window\{[^ ]+ u0 ([^/}\s]+)/);
  return match?.[1] ?? "";
}

function collapseNotificationShade(adb, deviceOptions) {
  run(adb, adbArgs(deviceOptions, ["shell", "cmd", "statusbar", "collapse"]), { timeoutMs: 5000 });
  run(adb, adbArgs(deviceOptions, ["shell", "input", "swipe", "540", "2400", "540", "1200", "300"]), {
    timeoutMs: 5000,
  });
}

async function waitForDeviceUnlock(adb, deviceOptions, options) {
  const timeoutMs = options.waitForUnlockMs ?? 0;
  if (timeoutMs <= 0) {
    return { unlocked: true, waitedMs: 0 };
  }

  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    runPrepareDeviceScreen(adb, deviceOptions);
    const trust = run(adb, adbArgs(deviceOptions, ["shell", "dumpsys", "trust"]), { timeoutMs: 10000 });
    if (!parseDeviceLocked(trust.stdout)) {
      collapseNotificationShade(adb, deviceOptions);
      return { unlocked: true, waitedMs: Date.now() - started };
    }
    await wait(2000);
  }

  return { unlocked: false, waitedMs: Date.now() - started };
}

async function ensureAppForegroundForCapture(adb, deviceOptions, options, { launchUrl = defaultGototrackUrl } = {}) {
  if (options.waitForUnlockMs > 0) {
    await waitForDeviceUnlock(adb, deviceOptions, options);
  } else {
    runPrepareDeviceScreen(adb, deviceOptions);
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    collapseNotificationShade(adb, deviceOptions);
    run(
      adb,
      adbArgs(deviceOptions, amStartViewShellArgs(launchUrl, options.appPackage)),
      { timeoutMs: 15000 }
    );
    await wait(1500);
    const window = run(adb, adbArgs(deviceOptions, ["shell", "dumpsys", "window"]), { timeoutMs: 15000 });
    const focusPackage = parseCurrentFocusPackage(window.stdout);
    if (focusPackage.includes(options.appPackage) || focusPackage.endsWith(".MainActivity")) {
      return { ok: true, focusPackage, attempt };
    }
  }

  const window = run(adb, adbArgs(deviceOptions, ["shell", "dumpsys", "window"]), { timeoutMs: 15000 });
  return { ok: false, focusPackage: parseCurrentFocusPackage(window.stdout), attempt: 5 };
}

async function prepareGoGoTrackHubCapture(adb, deviceOptions, options) {
  const shortSettleMs = options.checkpointDelayMs > 0 ? 0 : 1;
  const hubPollSettleMs = options.checkpointDelayMs > 0 ? 5000 : shortSettleMs;
  const authSettleMs = options.checkpointDelayMs > 0 ? 12000 : shortSettleMs;
  const relaunchSettleMs = options.checkpointDelayMs > 0 ? 8000 : shortSettleMs;
  if (options.waitForUnlockMs > 0) {
    await waitForDeviceUnlock(adb, deviceOptions, options);
  } else {
    runPrepareDeviceScreen(adb, deviceOptions);
  }
  collapseNotificationShade(adb, deviceOptions);

  let window = run(adb, adbArgs(deviceOptions, ["shell", "dumpsys", "window"]), { timeoutMs: 15000 });
  let focusPackage = parseCurrentFocusPackage(window.stdout);

  if (!focusPackage.includes(options.appPackage)) {
    if (options.authToken) {
      run(
        adb,
        adbArgs(
          deviceOptions,
          authCallbackLaunchArgs(options.appPackage, options.authToken, defaultGototrackHubPath)
        ),
        { timeoutMs: 15000 }
      );
      await wait(authSettleMs);
    }
    const verifyUiDump = run(adb, adbArgs(deviceOptions, ["exec-out", "uiautomator", "dump", "/dev/tty"]), {
      timeoutMs: 15000,
    });
    const verifyUiXml = verifyUiDump.status === 0 ? verifyUiDump.stdout : "";
    if (uiXmlContainsGoGoTrackHub(verifyUiXml)) {
      window = run(adb, adbArgs(deviceOptions, ["shell", "dumpsys", "window"]), { timeoutMs: 15000 });
      focusPackage = parseCurrentFocusPackage(window.stdout);
      return {
        ok: focusPackage.includes(options.appPackage),
        focusPackage,
        attempt: 0,
      };
    }
    return ensureAppForegroundForCapture(adb, deviceOptions, options, {
      launchUrl: defaultGototrackUrl,
    });
  }

  const quickUiDump = run(adb, adbArgs(deviceOptions, ["exec-out", "uiautomator", "dump", "/dev/tty"]), {
    timeoutMs: 15000,
  });
  const quickUiXml = quickUiDump.status === 0 ? quickUiDump.stdout : "";
  if (uiXmlContainsGoGoTrackHub(quickUiXml)) {
    await wait(hubPollSettleMs);
    window = run(adb, adbArgs(deviceOptions, ["shell", "dumpsys", "window"]), { timeoutMs: 15000 });
    focusPackage = parseCurrentFocusPackage(window.stdout);
    return {
      ok: focusPackage.includes(options.appPackage),
      focusPackage,
      attempt: 0,
    };
  }

  if (dismissCookieBannerFromXml(adb, deviceOptions, quickUiXml)) {
    await wait(1000);
  }

  if (options.authToken) {
    run(
      adb,
      adbArgs(
        deviceOptions,
        authCallbackLaunchArgs(options.appPackage, options.authToken, defaultGototrackHubPath)
      ),
      { timeoutMs: 15000 }
    );
    await wait(authSettleMs);
  } else {
    run(
      adb,
      adbArgs(deviceOptions, amStartViewShellArgs(defaultGototrackUrl, options.appPackage)),
      { timeoutMs: 15000 }
    );
    await wait(relaunchSettleMs);
  }

  const verifyUiDump = run(adb, adbArgs(deviceOptions, ["exec-out", "uiautomator", "dump", "/dev/tty"]), {
    timeoutMs: 15000,
  });
  const verifyUiXml = verifyUiDump.status === 0 ? verifyUiDump.stdout : "";
  if (!uiXmlContainsGoGoTrackHub(verifyUiXml)) {
    run(
      adb,
      adbArgs(deviceOptions, amStartViewShellArgs(defaultGototrackUrl, options.appPackage)),
      { timeoutMs: 15000 }
    );
    await wait(relaunchSettleMs);
  }

  window = run(adb, adbArgs(deviceOptions, ["shell", "dumpsys", "window"]), { timeoutMs: 15000 });
  focusPackage = parseCurrentFocusPackage(window.stdout);
  return {
    ok: focusPackage.includes(options.appPackage),
    focusPackage,
    attempt: 0,
  };
}

// Opting in to background prompts happens on a GoGoTrack screen, and only those
// screens push the enabled-merchant allowlist to the native monitor. Open the
// hub before the merchant so the prompt check mirrors that journey instead of
// depending on whatever the monitor stored last.
async function primeGoGoTrackHub(adb, deviceOptions, options) {
  const maxWaitMs = options.hubPrimeTimeoutMs ?? 15000;
  // An auth-callback deep link may still be routing; let it settle first.
  await wait(Math.min(3000, options.backgroundPromptSettleMs));
  if (options.waitForUnlockMs > 0) {
    await waitForDeviceUnlock(adb, deviceOptions, options);
  } else {
    runPrepareDeviceScreen(adb, deviceOptions);
  }

  const openHub = () =>
    run(adb, adbArgs(deviceOptions, amStartViewShellArgs(defaultGototrackUrl, options.appPackage)), {
      timeoutMs: 15000,
    });
  const openRun = openHub();
  if (!openRun.ok) {
    return result("fail", "GoGoTrack hub primed", runErrorText(openRun, `adb am start failed for ${defaultGototrackUrl}`));
  }

  let lastUiXml = "";
  let lastWindow = "";
  const deadline = Date.now() + maxWaitMs;
  for (let poll = 1; ; poll += 1) {
    const dump = run(adb, adbArgs(deviceOptions, ["exec-out", "uiautomator", "dump", "/dev/tty"]), {
      timeoutMs: 15000,
    });
    lastUiXml = dump.status === 0 ? dump.stdout : "";
    lastWindow = run(adb, adbArgs(deviceOptions, ["shell", "dumpsys", "window"]), { timeoutMs: 15000 }).stdout;
    // The monitor's own notification title contains "GoGoTrack", so a shade or
    // lock-screen dump must not count: require the app in focus and no keyguard.
    const appFocused = parseCurrentFocusPackage(lastWindow).includes(options.appPackage);
    if (appFocused && !deviceScreenBlockedMessage(lastUiXml, lastWindow) && uiXmlContainsGoGoTrackHub(lastUiXml)) {
      // Let the hub's settings and merchant queries land and sync natively.
      await wait(Math.min(3000, options.backgroundPromptSettleMs));
      return result("pass", "GoGoTrack hub primed", `${defaultGototrackUrl} rendered before the merchant launch`);
    }
    if (Date.now() >= deadline) break;
    if (poll % 3 === 0) openHub();
    await wait(1000);
  }

  if (options.evidenceDir) {
    mkdirSync(options.evidenceDir, { recursive: true });
    writeTextEvidence(`${options.evidenceDir}/gototrack-hub-prime-ui.xml`, lastUiXml, options);
  }
  const blocked = deviceScreenBlockedMessage(lastUiXml, lastWindow);
  return result(
    "fail",
    "GoGoTrack hub primed",
    blocked ||
      `${defaultGototrackUrl} did not render GoGoTrack hub markers in ${options.appPackage} within ${maxWaitMs} ms (signed out, or still loading?); the monitor may lack the merchant allowlist`
  );
}

function uiXmlContainsActivationNudge(uiXml = "") {
  return activationNudgeMarkers.some((marker) => uiXml.includes(marker));
}

async function waitForActivationNudgeInHub(adb, deviceOptions, options, maxWaitMs = 15000) {
  const pollMs = 1000;
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const dump = run(adb, adbArgs(deviceOptions, ["exec-out", "uiautomator", "dump", "/dev/tty"]), {
      timeoutMs: 15000,
    });
    const uiXml = dump.status === 0 ? dump.stdout : "";
    if (uiXmlContainsGoGoTrackHub(uiXml) && uiXmlContainsActivationNudge(uiXml)) {
      return true;
    }
    await wait(pollMs);
  }
  return false;
}

function runPrepareDeviceScreen(adb, deviceOptions) {
  for (const command of prepareDeviceScreenCommands()) {
    run(adb, adbArgs(deviceOptions, command), { timeoutMs: 5000 });
  }
}

function devClientLaunchArgs(appPackage, metroPort = defaultMetroPort) {
  return amStartViewShellArgs(buildDevClientLaunchUrl(metroPort), appPackage);
}

function resolveAuthToken(env) {
  return resolveGoGoTrackAuthToken(env);
}

const jwtPattern = /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

// Evidence bundles get attached to GitHub issues. The auth token reaches them
// through the gogocash://auth/callback?token=… deep link (result details, the
// ActivityTaskManager line in logcat), so every text artifact is scrubbed of the
// literal token, any token= query value, and any JWT-shaped string.
function redactSecrets(text, secrets = []) {
  let redacted = String(text ?? "");
  for (const secret of secrets) {
    if (!secret || secret.length < 8) continue;
    redacted = redacted.split(secret).join("<redacted>");
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) redacted = redacted.split(encoded).join("<redacted>");
  }

  return redacted
    // Backslash excluded so an escaped quote in serialized JSON is never eaten.
    .replace(/([?&]token=)[^&\s"'<>\\]+/g, "$1<redacted>")
    .replace(jwtPattern, "<redacted-jwt>");
}

// Redact each string value, not the serialized JSON: a token= value next to an
// escaped quote would otherwise swallow the backslash and corrupt the report.
function redactReport(report, secrets = []) {
  return JSON.parse(JSON.stringify(report), (_key, value) =>
    typeof value === "string" ? redactSecrets(value, secrets) : value
  );
}

function writeTextEvidence(path, text, options = {}) {
  writeFileSync(path, redactSecrets(text, [options.authToken]));
}

// Device gates that write evidence are useless without a directory, so the CLI
// picks a timestamped one under the OS temp dir instead of failing the gates.
// Not the repo: evidence holds logcat and screenshots and must not be committed
// by accident.
function withDefaultEvidenceDir(options, now = new Date()) {
  if (options.evidenceDir) return options;
  const needsEvidence =
    options.requireNudge || options.tapNudge || options.captureDeviceEvidence || options.requireBackgroundPrompt;
  if (!needsEvidence) return options;

  return {
    ...options,
    evidenceDir: join(tmpdir(), "gototrack-preflight", now.toISOString().replace(/[:.]/g, "-")),
  };
}

function preflightExitCode(report) {
  return report.results.some((item) => item.status === "fail") ? 1 : 0;
}

function splitList(value) {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function nonNegativeInt(value, fallback = 0) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function wait(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function waitForCheckpoint(options) {
  if (options.captureDeviceEvidence && options.evidenceDir && options.checkpointDelayMs > 0) {
    await wait(options.checkpointDelayMs);
  }
}

function findDefaultAdb() {
  const sdkAdb = resolve(homedir(), "Library/Android/sdk/platform-tools/adb");
  return existsSync(sdkAdb) ? sdkAdb : "adb";
}

function parseArgs(argv = process.argv.slice(2), env = process.env) {
  const options = {
    adb: env.ADB_PATH || findDefaultAdb(),
    apiUrl: resolveGoGoTrackApiUrl(env, defaultApiUrl),
    appPackage: env.GOGOCASH_ANDROID_PACKAGE || defaultAppPackage,
    activate: env.GOGOSENSE_ACTIVATE === "1",
    authToken: resolveAuthToken(env),
    captureDeviceEvidence: env.GOGOSENSE_CAPTURE_DEVICE_EVIDENCE === "1",
    checkpointDelayMs: nonNegativeInt(env.GOGOSENSE_CHECKPOINT_DELAY_MS, 0),
    device: env.ANDROID_SERIAL || "",
    detectPackage: env.GOGOSENSE_DETECT_PACKAGE || "",
    evidenceDir: env.GOGOSENSE_EVIDENCE_DIR || "",
    installApk: env.GOGOSENSE_DEV_CLIENT_APK || "",
    installApkSha256: env.GOGOSENSE_DEV_CLIENT_APK_SHA256 || "",
    merchantApks: splitList(env.GOGOSENSE_MERCHANT_APKS || ""),
    configureMetroReverse: env.GOGOSENSE_CONFIGURE_METRO_REVERSE === "1",
    devClientLoadWaitMs: nonNegativeInt(env.GOGOSENSE_DEV_CLIENT_LOAD_WAIT_MS, 0),
    backgroundPromptSettleMs: nonNegativeInt(
      env.GOGOSENSE_BACKGROUND_PROMPT_SETTLE_MS,
      defaultBackgroundPromptSettleMs
    ),
    // CLI-only on purpose: this writes server state for the token's account,
    // so it must be visible on the command line, never inherited from a shell.
    enableTracking: false,
    injectAuthToken: env.GOGOSENSE_INJECT_AUTH_TOKEN === "1",
    launchDevClient: env.GOGOSENSE_LAUNCH_DEV_CLIENT === "1",
    metroPort: nonNegativeInt(env.GOGOSENSE_METRO_PORT, defaultMetroPort),
    openMerchant: env.GOGOSENSE_OPEN_MERCHANT === "1",
    returnToGototrack: env.GOGOSENSE_RETURN_TO_GOGOSENSE === "1",
    expectedPackages: splitList(env.GOGOSENSE_MERCHANT_PACKAGES || ""),
    help: false,
    grantUsageAccess: env.GOGOSENSE_GRANT_USAGE_ACCESS === "1",
    grantNotifications: env.GOGOSENSE_GRANT_NOTIFICATIONS === "1",
    json: false,
    openDeeplink: env.GOGOSENSE_OPEN_DEEPLINK === "1",
    requireAuth: false,
    requireForeground: false,
    requireNudge: false,
    requireBackgroundPrompt: false,
    tapNudge: false,
    waitForUnlockMs: nonNegativeInt(env.GOGOSENSE_WAIT_FOR_UNLOCK_MS, 0),
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      index += 1;
      return argv[index] || "";
    };

    if (arg === "--adb") options.adb = next();
    else if (arg === "--api-url") options.apiUrl = next();
    else if (arg === "--app-package") options.appPackage = next();
    else if (arg === "--activate") options.activate = true;
    else if (arg === "--auth-token") options.authToken = next();
    else if (arg.startsWith("--auth-token=")) options.authToken = arg.slice("--auth-token=".length);
    else if (arg === "--capture-device-evidence") options.captureDeviceEvidence = true;
    else if (arg === "--checkpoint-delay-ms") options.checkpointDelayMs = nonNegativeInt(next(), 0);
    else if (arg === "--device") options.device = next();
    else if (arg === "--detect-package") options.detectPackage = next();
    else if (arg === "--evidence-dir") options.evidenceDir = next();
    else if (arg === "--install-apk") options.installApk = next();
    else if (arg === "--install-apk-sha256") options.installApkSha256 = next();
    else if (arg === "--merchant-apks") options.merchantApks = splitList(next());
    else if (arg === "--configure-metro-reverse") options.configureMetroReverse = true;
    else if (arg === "--dev-client-load-wait-ms") options.devClientLoadWaitMs = nonNegativeInt(next(), 0);
    else if (arg === "--background-prompt-settle-ms") {
      options.backgroundPromptSettleMs = nonNegativeInt(next(), defaultBackgroundPromptSettleMs);
    }
    else if (arg === "--enable-tracking") options.enableTracking = true;
    else if (arg === "--inject-auth-token") options.injectAuthToken = true;
    else if (arg === "--launch-dev-client") options.launchDevClient = true;
    else if (arg === "--metro-port") options.metroPort = nonNegativeInt(next(), defaultMetroPort);
    else if (arg === "--merchant-packages") options.expectedPackages = splitList(next());
    else if (arg === "--json") options.json = true;
    else if (arg === "--grant-usage-access") options.grantUsageAccess = true;
    else if (arg === "--grant-notifications") options.grantNotifications = true;
    else if (arg === "--open-merchant") options.openMerchant = true;
    else if (arg === "--return-to-gototrack") options.returnToGototrack = true;
    else if (arg === "--open-deeplink") {
      options.activate = true;
      options.openDeeplink = true;
    }
    else if (arg === "--require-auth") options.requireAuth = true;
    else if (arg === "--require-foreground") options.requireForeground = true;
    else if (arg === "--require-nudge") options.requireNudge = true;
    else if (arg === "--require-background-prompt") options.requireBackgroundPrompt = true;
    else if (arg === "--tap-nudge") options.tapNudge = true;
    else if (arg === "--wait-for-unlock-ms") options.waitForUnlockMs = nonNegativeInt(next(), 0);
    else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new Error(`Unknown argument: ${redactSecrets(arg)}`);
  }

  if (options.requireNudge) {
    options.launchDevClient = true;
    if (options.authToken) {
      options.injectAuthToken = true;
    }
    if (options.waitForUnlockMs === 0) {
      options.waitForUnlockMs = defaultWaitForUnlockMs;
    }
  }
  if (options.launchDevClient && options.devClientLoadWaitMs === 0) {
    options.devClientLoadWaitMs = defaultDevClientLoadWaitMs;
  }

  options.apiUrl = options.apiUrl.replace(/\/+$/, "");
  return options;
}

function adbArgs(options, args) {
  return options.device ? ["-s", options.device, ...args] : args;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    ...(options.maxBuffer ? { maxBuffer: options.maxBuffer } : {}),
    timeout: options.timeoutMs || 15000,
  });

  return {
    error: result.error,
    ok: result.status === 0,
    status: result.status,
    stderr: (result.stderr || "").trim(),
    stdout: (result.stdout || "").trim(),
  };
}

function runBinary(command, args, options = {}) {
  const result = spawnSync(command, args, {
    maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
    timeout: options.timeoutMs || 30000,
  });

  return {
    error: result.error,
    ok: result.status === 0,
    status: result.status,
    stderr: result.stderr?.toString("utf8") || "",
    stdout: result.stdout || Buffer.alloc(0),
  };
}

async function fetchMerchants(apiUrl, authToken = "") {
  const response = await fetch(`${apiUrl}${merchantCatalogPath}`, {
    headers: {
      accept: "application/json",
      ...(authToken ? { authorization: `Bearer ${authToken}` } : {}),
    },
  });
  const text = await response.text();

  if (!response.ok) {
    throw new Error(merchantCatalogFetchError(response.status, text));
  }

  try {
    const payload = JSON.parse(text);
    return Array.isArray(payload) ? payload : [];
  } catch (error) {
    throw new Error(`GET /gototrack/merchants returned invalid JSON: ${error.message}`);
  }
}

function merchantCatalogFetchError(status, text = "") {
  const base = `GET ${merchantCatalogPath} returned ${status}: ${text.slice(0, 200)}`;

  if (status === 401) {
    return [
      `${base}; this route now requires authentication (GoGoTrack merchants routes were hardened).`,
      "Set GOGOTRACK_AUTH_TOKEN (or GOTOTRACK_AUTH_TOKEN / GOGOSENSE_AUTH_TOKEN) or pass --auth-token with a valid GoGoTrack bearer token.",
    ].join(" ");
  }

  // Railway answers with this body when no service is bound to the hostname at
  // all (seen on api-staging.gogocash.co, 2026-09-07). That is not a missing
  // route on a live API, so the deploy/seed advice below would send the operator
  // the wrong way.
  if (status === 404 && /application not found/i.test(text)) {
    return [
      `${base}; the host is not serving any application (Railway edge 404), so no GoGoTrack API lives at this base URL.`,
      "Pass --api-url <live API base URL> (or set GOGOTRACK_API_URL), or redeploy gogocash-api for this hostname before rerunning the preflight.",
    ].join(" ");
  }

  if (status === 404) {
    return [
      `${base}; GoGoTrack API route is missing at this base URL.`,
      "Verify GOGOTRACK_API_URL/GOTOTRACK_API_URL/GOGOSENSE_API_URL/EXPO_PUBLIC_API_URL, deploy the current API to staging,",
      "then seed merchants with npm run gototrack:seed-merchants -w apps/api.",
    ].join(" ");
  }

  return base;
}

async function fetchProtectedJson(apiUrl, path, authToken, init = {}) {
  const response = await fetch(`${apiUrl}${path}`, {
    ...init,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${authToken}`,
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await response.text();

  if (!response.ok) {
    throw new Error(`${init.method || "GET"} ${path} returned ${response.status}: ${text.slice(0, 200)}`);
  }

  try {
    return text ? JSON.parse(text) : null;
  } catch (error) {
    throw new Error(`${init.method || "GET"} ${path} returned invalid JSON: ${error.message}`);
  }
}

function buildDetectionRequest(packageName) {
  return {
    observedAt: new Date().toISOString(),
    method: "android_package",
    packageName,
    platform: "android",
  };
}

function buildActivationRequest(detectionResponse) {
  const payload = {
    merchantId: detectionResponse?.merchantId || "",
    offerId: Number(detectionResponse?.offerId),
    networkMerchantId: Number(detectionResponse?.networkMerchantId),
    source: "gototrack",
  };

  if (detectionResponse?.detectionEventId) {
    payload.detectionEventId = detectionResponse.detectionEventId;
  }

  return payload;
}

function activationPayloadErrors(payload) {
  const errors = [];
  if (!payload.merchantId) errors.push("merchantId");
  if (!Number.isFinite(payload.offerId)) errors.push("offerId");
  if (!Number.isFinite(payload.networkMerchantId)) errors.push("networkMerchantId");
  return errors;
}

function merchantPackages(merchants) {
  const packages = new Set();

  for (const merchant of merchants) {
    const candidates =
      merchant.android_packages ||
      merchant.androidPackages ||
      merchant.package_names ||
      merchant.packageNames ||
      merchant.packages ||
      [];
    const list = Array.isArray(candidates) ? candidates : [candidates];
    for (const packageName of list) {
      if (typeof packageName === "string" && packageName.trim()) {
        packages.add(packageName.trim());
      }
    }
  }

  return [...packages].sort();
}

function parseDevices(output) {
  return output
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [serial, state] = line.split(/\s+/);
      return { serial, state };
    });
}

function deviceConnectionDetail(devices) {
  if (!devices.length) {
    return "no adb devices listed; connect an Android device or start an emulator";
  }

  const states = devices.map((device) => `${device.serial}:${device.state || "unknown"}`).join(", ");
  if (devices.some((device) => device.state === "unauthorized")) {
    return `no adb device in state=device; connected states: ${states}; accept the USB debugging prompt or reset adb authorization`;
  }

  if (devices.some((device) => device.state === "offline")) {
    return `no adb device in state=device; connected states: ${states}; reconnect the device or run adb kill-server/start-server`;
  }

  return `no adb device in state=device; connected states: ${states}`;
}

function parseInstalledPackages(output) {
  return new Set(
    output
      .split(/\r?\n/)
      .map((line) => line.replace(/^package:/, "").trim())
      .filter(Boolean)
  );
}

function parseUsageAccess(output) {
  return /\bGET_USAGE_STATS:\s*allow\b/.test(output) || /\bGET_USAGE_STATS:\s*mode=allow\b/.test(output);
}

function parseForegroundPackage(output) {
  const patterns = [
    /mCurrentFocus=.*?\s([a-zA-Z0-9_.]+)\/[a-zA-Z0-9_.$]+/,
    /mFocusedApp=.*?\s([a-zA-Z0-9_.]+)\/[a-zA-Z0-9_.$]+/,
    /topResumedActivity=.*?\s([a-zA-Z0-9_.]+)\/[a-zA-Z0-9_.$]+/,
  ];

  for (const pattern of patterns) {
    const match = output.match(pattern);
    if (match?.[1]) return match[1];
  }

  return "";
}

function result(status, name, detail = "") {
  return { status, name, detail };
}

function activationDeeplinkForegroundResult(foregroundRun, foregroundPackage) {
  if (!foregroundRun.ok) {
    return result(
      "fail",
      "activation deeplink foreground",
      foregroundRun.error?.message || foregroundRun.stderr || foregroundRun.stdout || "adb dumpsys window failed"
    );
  }

  if (foregroundPackage) {
    return result("pass", "activation deeplink foreground", `${foregroundPackage} after activation deeplink`);
  }

  return result(
    "pass",
    "activation deeplink foreground",
    "post-open dumpsys window captured; foreground package could not be parsed"
  );
}

function metroReverseResult(reverseRun, port) {
  if (reverseRun.ok) {
    return result("pass", "Metro adb reverse", `tcp:${port} -> tcp:${port}`);
  }

  return result(
    "fail",
    "Metro adb reverse",
    reverseRun.error?.message || reverseRun.stderr || reverseRun.stdout || `adb reverse tcp:${port} tcp:${port} failed`
  );
}

function devClientApkSha256Result(apkPath, expectedSha256) {
  const expected = String(expectedSha256 || "").trim().toLowerCase();
  if (!expected) return null;

  if (!/^[a-f0-9]{64}$/.test(expected)) {
    return result("fail", "GoGoCash dev-client APK SHA-256", "expected SHA-256 must be 64 hex characters");
  }

  if (!apkPath) {
    return result(
      "fail",
      "GoGoCash dev-client APK SHA-256",
      "install APK path is required when SHA-256 is set"
    );
  }

  if (!existsSync(apkPath)) {
    return result("fail", "GoGoCash dev-client APK SHA-256", `APK not found: ${apkPath}`);
  }

  const actual = createHash("sha256").update(readFileSync(apkPath)).digest("hex");
  if (actual !== expected) {
    return result(
      "fail",
      "GoGoCash dev-client APK SHA-256",
      `expected ${expected}, got ${actual}`
    );
  }

  return result("pass", "GoGoCash dev-client APK SHA-256", actual);
}

function resolvedInstallApkSha256(installApkSha256) {
  if (!installApkSha256) return "";
  if (!existsSync(installApkSha256)) return installApkSha256;

  return readFileSync(installApkSha256, "utf8").trim().split(/\s+/)[0] || installApkSha256;
}

function evidenceSummary(report) {
  const counts = report.results.reduce(
    (summary, item) => ({ ...summary, [item.status]: (summary[item.status] || 0) + 1 }),
    {}
  );
  const lines = [
    `api=${report.context.apiUrl}`,
    `adb=${report.context.adb}`,
    `device=${report.context.device || "none"}`,
    `foreground=${report.context.foregroundPackage || "none"}`,
    `activationDeeplinkForeground=${report.context.activationDeeplinkForegroundPackage || "none"}`,
    `activationDeeplink=${report.context.activationDeeplink || "none"}`,
    `pass=${counts.pass || 0}`,
    `warn=${counts.warn || 0}`,
    `fail=${counts.fail || 0}`,
  ];

  return `${lines.join("\n")}\n`;
}

// Each row names the exact result `runPreflight` emits; a row whose name drifts
// from the result reads "missing" on every run.
const acceptanceChecklistItems = [
  ["Android device connected", "android device connected"],
  ["Device evidence captured", "device evidence captured"],
  ["GoGoCash dev client installed", "GoGoCash app installed"],
  ["GoGoTrack monitor service in APK", "GoGoTrack monitor service in APK"],
  ["Dev-client APK hash verified", "GoGoCash dev-client APK SHA-256"],
  ["Metro ADB reverse configured", "Metro adb reverse"],
  ["Usage Access granted", "Usage Access grant"],
  ["POST_NOTIFICATIONS granted", "GoGoCash POST_NOTIFICATIONS permission"],
  ["Supported merchant app installed", "supported merchant app installed"],
  ["GoGoTrack hub primed before merchant", "GoGoTrack hub primed"],
  ["Supported merchant launched", "supported merchant launch"],
  ["Supported merchant foreground", "foreground merchant app"],
  ["GoGoTrack hub returned", "GoGoTrack hub return"],
  ["GoGoTrack activation nudge visible", "GoGoTrack activation nudge visible"],
  ["GoGoTrack activation nudge tapped", "GoGoTrack activation nudge tap"],
  ["GoGoTrack monitor service running", "GoGoTrack monitor service running"],
  ["GoGoTrack background prompt notification", "GoGoTrack background prompt notification"],
  ["Authenticated API reachable", "authenticated GoGoTrack API"],
  ["GoGoTrack tracking enabled", "GoGoTrack tracking enabled"],
  ["Detection probe matched", "protected detection probe"],
  ["Activation deeplink returned", "protected activation probe"],
  ["Activation deeplink opened", "activation deeplink open"],
  ["Activation deeplink post-open foreground captured", "activation deeplink foreground"],
];

function acceptanceChecklist(report) {
  const lines = [
    "# GoGoTrack Acceptance Checklist",
    "",
    `Device: ${report.context.device || "none"}`,
    `Foreground package: ${report.context.foregroundPackage || "none"}`,
    `Activation deeplink foreground package: ${report.context.activationDeeplinkForegroundPackage || "none"}`,
    `Activation deeplink: ${report.context.activationDeeplink || "none"}`,
    "",
  ];

  for (const [label, resultName] of acceptanceChecklistItems) {
    const item = report.results.find((candidate) => candidate.name === resultName);
    const status = item?.status || "missing";
    const detail = item?.detail ? ` - ${item.detail}` : "";
    lines.push(`- [${status === "pass" ? "x" : " "}] ${label}: ${status}${detail}`);
  }

  lines.push("");
  lines.push("Evidence files to attach when present:");
  lines.push("- preflight-report.json");
  lines.push("- summary.txt");
  lines.push("- preflight-command.txt");
  lines.push("- activation-deeplink.txt");
  lines.push("- device-adb-reverse.txt");
  lines.push("- device-window.txt");
  lines.push("- device-logcat.txt");
  lines.push("- device-screenshot.png");
  lines.push("- merchant-foreground-window.txt");
  lines.push("- merchant-foreground-screenshot.png");
  lines.push("- merchant-foreground-ui.xml");
  lines.push("- background-prompt-before-merchant.txt");
  lines.push("- background-prompt-merchant-foreground.txt");
  lines.push("- background-prompt-final.txt");
  lines.push("- gototrack-hub-window.txt");
  lines.push("- gototrack-hub-screenshot.png");
  lines.push("- gototrack-hub-ui.xml");
  lines.push("- activation-nudge-tap.txt");
  lines.push("- activation-nudge-tap-window.txt");
  lines.push("- activation-nudge-tap-screenshot.png");
  lines.push("- activation-nudge-tap-ui.xml");
  lines.push("- activation-deeplink-window.txt");
  lines.push("- activation-deeplink-screenshot.png");
  lines.push("- activation-deeplink-ui.xml");
  lines.push("");

  return `${lines.join("\n")}\n`;
}

function shellQuoteForEvidence(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function redactedPreflightInvocation(argv = process.argv.slice(2)) {
  const redactedArgs = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--auth-token") {
      redactedArgs.push(arg, "<redacted>");
      index += 1;
    } else if (arg.startsWith("--auth-token=")) {
      redactedArgs.push("--auth-token=<redacted>");
    } else {
      redactedArgs.push(arg);
    }
  }

  return ["node", "scripts/gototrack-preflight.mjs", ...redactedArgs].map(shellQuoteForEvidence).join(" ");
}

function writeEvidenceBundle(report, evidenceDir, command = redactedPreflightInvocation()) {
  if (!evidenceDir) return;

  mkdirSync(evidenceDir, { recursive: true });
  writeTextEvidence(`${evidenceDir}/acceptance-checklist.md`, acceptanceChecklist(report));
  writeTextEvidence(`${evidenceDir}/preflight-report.json`, `${JSON.stringify(report, null, 2)}\n`);
  writeTextEvidence(`${evidenceDir}/summary.txt`, evidenceSummary(report));
  writeTextEvidence(`${evidenceDir}/preflight-command.txt`, `${command}\n`);

  if (report.context.activationDeeplink) {
    writeTextEvidence(`${evidenceDir}/activation-deeplink.txt`, `${report.context.activationDeeplink}\n`);
  }
}

function commandEvidence(command, result) {
  return [
    `command=${command}`,
    `ok=${result.ok ? "true" : "false"}`,
    `status=${result.status ?? "unknown"}`,
    "--- stdout ---",
    result.stdout || "",
    "--- stderr ---",
    result.stderr || result.error?.message || "",
    "",
  ].join("\n");
}

function writeDeviceEvidenceBundle(report, options) {
  if (!options.evidenceDir || !options.captureDeviceEvidence) return;

  mkdirSync(options.evidenceDir, { recursive: true });

  if (!report.context.device) {
    writeFileSync(`${options.evidenceDir}/device-evidence.txt`, "skipped: no adb device in state=device\n");
    return;
  }

  const deviceOptions = { ...options, device: report.context.device };
  const reverseListRun = run(options.adb, adbArgs(deviceOptions, ["reverse", "--list"]), {
    timeoutMs: 30000,
  });
  writeTextEvidence(
    `${options.evidenceDir}/device-adb-reverse.txt`,
    commandEvidence("adb reverse --list", reverseListRun),
    options
  );

  const windowRun = run(options.adb, adbArgs(deviceOptions, ["shell", "dumpsys", "window"]), {
    timeoutMs: 30000,
  });
  writeTextEvidence(
    `${options.evidenceDir}/device-window.txt`,
    commandEvidence("adb shell dumpsys window", windowRun),
    options
  );

  const logcatRun = run(options.adb, adbArgs(deviceOptions, ["logcat", "-d", "-t", "300"]), {
    timeoutMs: 30000,
  });
  writeTextEvidence(
    `${options.evidenceDir}/device-logcat.txt`,
    commandEvidence("adb logcat -d -t 300", logcatRun),
    options
  );

  const screenshotRun = runBinary(options.adb, adbArgs(deviceOptions, ["exec-out", "screencap", "-p"]));
  if (screenshotRun.ok && screenshotRun.stdout.length > 0) {
    writeFileSync(`${options.evidenceDir}/device-screenshot.png`, screenshotRun.stdout);
    writeFileSync(`${options.evidenceDir}/device-screenshot.txt`, "command=adb exec-out screencap -p\nok=true\n");
  } else {
    writeFileSync(
      `${options.evidenceDir}/device-screenshot.txt`,
      commandEvidence("adb exec-out screencap -p", {
        ...screenshotRun,
        stdout: "",
      })
    );
  }

  const manifest = [
    `device=${report.context.device}`,
    `capturedAt=${new Date().toISOString()}`,
    "artifacts=device-adb-reverse.txt,device-window.txt,device-logcat.txt,device-screenshot.png,device-screenshot.txt",
    "",
  ].join("\n");
  writeFileSync(`${options.evidenceDir}/device-evidence.txt`, manifest);
}

function deviceEvidenceBundleResult(options) {
  if (!options.captureDeviceEvidence || !options.evidenceDir) return null;

  const requiredFiles = [
    "device-evidence.txt",
    "device-adb-reverse.txt",
    "device-window.txt",
    "device-logcat.txt",
    "device-screenshot.png",
  ];
  const missingFiles = requiredFiles.filter((file) => !existsSync(`${options.evidenceDir}/${file}`));

  if (missingFiles.length > 0) {
    return result("fail", "device evidence captured", `missing ${missingFiles.join(", ")}`);
  }

  return result("pass", "device evidence captured", requiredFiles.join(", "));
}

function catalogResult(merchants, expectedPackages = []) {
  if (merchants.length > 0) {
    return result("pass", "staging merchant catalog", `${merchants.length} merchant(s) returned`);
  }

  if (expectedPackages.length > 0) {
    return result(
      "warn",
      "staging merchant catalog",
      "GET /gototrack/merchants returned []; using --merchant-packages for controlled QA, seed staging before final acceptance"
    );
  }

  return result(
    "fail",
    "staging merchant catalog",
    "GET /gototrack/merchants returned []; seed staging with apps/api gototrack:seed-merchants"
  );
}

function usageAccessResult(appInstalledOk, appops, appPackage) {
  if (!appInstalledOk) {
    return result(
      "fail",
      "Usage Access grant",
      `${appPackage} is not installed; install the GoGoCash dev client before granting Android Usage Access`
    );
  }

  return appops.ok && parseUsageAccess(appops.stdout)
    ? result("pass", "Usage Access grant", appops.stdout)
    : result(
        "fail",
        "Usage Access grant",
        appops.stdout || appops.stderr || `grant with: adb shell appops set ${appPackage} GET_USAGE_STATS allow`
      );
}

function grantUsageAccessResult(appPackage, grantRun) {
  if (grantRun.ok) {
    return result(
      "pass",
      "GoGoCash usage access grant",
      grantRun.stdout || `${appPackage} GET_USAGE_STATS set to allow`
    );
  }

  return result(
    "fail",
    "GoGoCash usage access grant",
    grantRun.stderr ||
      grantRun.stdout ||
      `adb shell appops set ${appPackage} GET_USAGE_STATS allow failed`
  );
}

function grantPostNotificationsResult(appPackage, grantRun) {
  if (grantRun.ok) {
    return result(
      "pass",
      "GoGoCash POST_NOTIFICATIONS grant",
      grantRun.stdout || `${appPackage} android.permission.POST_NOTIFICATIONS granted`
    );
  }

  return result(
    "fail",
    "GoGoCash POST_NOTIFICATIONS grant",
    grantRun.stderr ||
      grantRun.stdout ||
      `adb shell pm grant ${appPackage} android.permission.POST_NOTIFICATIONS failed`
  );
}

// POST /gototrack/detect answers 400 "GoGoTrack tracking is disabled" unless
// `enabled` is true, and 400 "Usage access detection is disabled" for
// android_package detection unless `usage_stats_enabled` is true. The app only
// starts the native monitor when `background_prompts_enabled` is true.
// Account fields a settings write can fix. The server kill switch
// (feature_enabled=false, from GOGOTRACK_ENABLED) is not one of them.
function trackingSettingsProblems(settings, options = {}) {
  const problems = [];
  if (settings?.enabled !== true) problems.push("enabled is not true");
  if (settings?.usage_stats_enabled !== true) problems.push("usage_stats_enabled is not true");
  if (options.requireBackgroundPrompt && settings?.background_prompts_enabled !== true) {
    problems.push("background_prompts_enabled is not true");
  }
  return problems;
}

function trackingSettingsUpdate(options = {}) {
  return {
    enabled: true,
    usageStatsEnabled: true,
    ...(options.requireBackgroundPrompt ? { backgroundPromptsEnabled: true } : {}),
  };
}

function trackingSettingsResult(settings, options = {}) {
  const required = Boolean(options.detectPackage || options.activate || options.requireBackgroundPrompt);
  if (settings?.feature_enabled === false) {
    return result(
      required ? "fail" : "warn",
      "GoGoTrack tracking enabled",
      "GoGoTrack is paused server-side (feature_enabled=false); unset GOGOTRACK_ENABLED=false on this API's gogocash-api service. Account settings cannot override it"
    );
  }

  const problems = trackingSettingsProblems(settings, options);
  if (problems.length === 0) {
    const enabledFields = ["enabled", "usage_stats_enabled"];
    if (options.requireBackgroundPrompt) enabledFields.push("background_prompts_enabled");
    return result("pass", "GoGoTrack tracking enabled", `${enabledFields.join(", ")} true for this account`);
  }

  return result(
    required ? "fail" : "warn",
    "GoGoTrack tracking enabled",
    `${problems.join("; ")}; POST /gototrack/settings ${JSON.stringify(trackingSettingsUpdate(options))} for this account before detect, or rerun with --enable-tracking`
  );
}

function monitorServiceInApkResult(appPackage, queryRun, { credentialStorageUnlocked = true } = {}) {
  const component = `${appPackage}/${gototrackMonitorServiceClass}`;
  if (queryRun.ok && queryRun.stdout.includes(component)) {
    return result("pass", "GoGoTrack monitor service in APK", component);
  }

  // The service is not direct-boot aware, so the package manager hides it until
  // the phone is unlocked once after a reboot.
  if (queryRun.ok && !credentialStorageUnlocked) {
    return result(
      "fail",
      "GoGoTrack monitor service in APK",
      `${component} is not resolvable until the phone is unlocked once since boot; unlock it and rerun`
    );
  }

  return result(
    "fail",
    "GoGoTrack monitor service in APK",
    queryRun.ok
      ? `${component} is not in the installed APK; it is native Kotlin, so an EAS rebuild with EXPO_PUBLIC_ENABLE_GOTOTRACK=1 is required (OTA cannot add it)`
      : queryRun.error?.message || queryRun.stderr || queryRun.stdout || "adb shell cmd package query-services failed"
  );
}

// `dumpsys user` reports RUNNING_LOCKED (or BOOTING) for user 0 until the first
// unlock after a reboot.
function parseUserZeroLocked(dumpsysUserOutput = "") {
  const userZero = dumpsysUserOutput.indexOf("UserInfo{0:");
  if (userZero < 0) return false;
  const state = dumpsysUserOutput.slice(userZero).match(/State: (\w+)/)?.[1] ?? "";
  return state === "RUNNING_LOCKED" || state === "BOOTING";
}

function parseSdkInt(output = "") {
  const parsed = Number.parseInt(String(output).trim(), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parsePostNotificationsGrant(dumpsysPackageOutput = "") {
  const match = dumpsysPackageOutput.match(/android\.permission\.POST_NOTIFICATIONS: granted=(true|false)/);
  return match ? match[1] === "true" : null;
}

// The native monitor gates on NotificationManagerCompat.areNotificationsEnabled(),
// which is also false when the user blocks the app's notifications. That block
// shows as importance=NONE on the app's AppSettings line (API 26+) or as the
// POST_NOTIFICATION app-op set to ignore/deny (API 24-25, and every level).
function parseAppNotificationsBlocked({ notificationDump = "", appopsOutput = "", appPackage = defaultAppPackage }) {
  const escapedPackage = appPackage.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const importance = notificationDump.match(new RegExp(`AppSettings: ${escapedPackage} \\(\\d+\\) importance=(\\w+)`))?.[1];
  if (importance === "NONE") return "app notifications are blocked (importance=NONE)";
  const appop = appopsOutput.match(/POST_NOTIFICATION: (\w+)/)?.[1];
  if (appop === "ignore" || appop === "deny" || appop === "errored") {
    return `app notifications are blocked (POST_NOTIFICATION: ${appop})`;
  }
  return "";
}

// Read-only: reports the runtime grant without changing it. Granting stays
// behind the explicit --grant-notifications opt-in (F3).
function postNotificationsPermissionResult({
  appPackage,
  packageRun,
  required = false,
  sdkInt = 0,
  notificationDump = "",
  appopsOutput = "",
}) {
  const name = "GoGoCash POST_NOTIFICATIONS permission";
  const legacy = sdkInt > 0 && sdkInt < 33;
  const granted = packageRun.ok ? parsePostNotificationsGrant(packageRun.stdout) : null;
  // On API 33+ a missing grant also shows as importance=NONE; report it as the
  // missing permission (with the --grant-notifications remedy), not a user block.
  const blocked =
    legacy || granted === true ? parseAppNotificationsBlocked({ notificationDump, appopsOutput, appPackage }) : "";
  if (blocked) {
    return result(
      required ? "fail" : "warn",
      name,
      `${appPackage} ${blocked}; the GoGoTrack monitor does not start. Allow notifications for GoGoCash on the phone`
    );
  }

  if (legacy) {
    return result(
      "pass",
      name,
      `Android API ${sdkInt} grants notifications at install (runtime permission starts at API 33); app notifications not blocked`
    );
  }

  if (!packageRun.ok) {
    return result(
      required ? "fail" : "warn",
      name,
      packageRun.error?.message || packageRun.stderr || packageRun.stdout || `adb shell dumpsys package ${appPackage} failed`
    );
  }

  if (granted === true) {
    return result("pass", name, "android.permission.POST_NOTIFICATIONS: granted=true");
  }

  return result(
    required ? "fail" : "warn",
    name,
    `${appPackage} POST_NOTIFICATIONS ${granted === false ? "granted=false" : "has no runtime grant"}; the GoGoTrack monitor does not start without it. Allow notifications for GoGoCash on the phone, or rerun with --grant-notifications`
  );
}

function indentOf(line) {
  return line.match(/^\s*/)[0].length;
}

function parseGoGoTrackNotificationState({ notificationDump = "", servicesDump = "", appPackage = defaultAppPackage }) {
  const appRecords = [];
  const promptWhens = [];
  let promptPosted = false;
  let monitorNotification = false;

  // Only NotificationRecord header lines carry pkg/id/channel for a posted
  // notification; NotificationChannel{mId=…} lines are channel registrations.
  const lines = notificationDump.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const match = line.match(/NotificationRecord\([^:]*: pkg=(\S+) .*?\bid=(-?\d+)\b/);
    if (!match || match[1] !== appPackage) continue;

    const id = match[2];
    const channel = line.match(/Notification\(channel=([^\s)]+)/)?.[1] ?? "";
    appRecords.push(line.trim());
    if (channel === gototrackMonitorChannelId || id === gototrackMonitorNotificationId) monitorNotification = true;
    if (channel === gototrackPromptChannelId || id === gototrackPromptNotificationId) {
      promptPosted = true;
      // The record's detail lines are indented deeper than its header; `when=`
      // there is the post time, which tells a fresh prompt from a leftover one.
      for (let detail = index + 1; detail < lines.length && indentOf(lines[detail]) > indentOf(line); detail += 1) {
        const when = lines[detail].match(/\bwhen=(\d+)/)?.[1];
        if (when) {
          promptWhens.push(when);
          break;
        }
      }
    }
  }

  let monitorServiceForeground = false;
  const serviceBlocks = servicesDump.split(/(?=\* ServiceRecord\{)/);
  for (const block of serviceBlocks) {
    if (block.includes(`${appPackage}/${gototrackMonitorServiceClass}`) && /\bisForeground=true\b/.test(block)) {
      monitorServiceForeground = true;
    }
  }

  return { appRecords, monitorNotification, monitorServiceForeground, promptPosted, promptWhens };
}

function runErrorText(runResult, fallback) {
  return runResult.error?.message || runResult.stderr || runResult.stdout || fallback;
}

function sampleGoGoTrackNotificationState(adb, deviceOptions, options, checkpoint) {
  const notificationRun = run(
    adb,
    adbArgs(deviceOptions, ["shell", "dumpsys", "notification", "--package", options.appPackage]),
    { maxBuffer: largeDumpMaxBuffer, timeoutMs: 15000 }
  );
  const servicesRun = run(
    adb,
    adbArgs(deviceOptions, ["shell", "dumpsys", "activity", "services", options.appPackage]),
    { maxBuffer: largeDumpMaxBuffer, timeoutMs: 15000 }
  );

  const sample = {
    checkpoint,
    notificationOk: notificationRun.ok,
    notificationError: notificationRun.ok ? "" : runErrorText(notificationRun, "dumpsys notification failed"),
    servicesOk: servicesRun.ok,
    servicesError: servicesRun.ok ? "" : runErrorText(servicesRun, "dumpsys activity services failed"),
    state: parseGoGoTrackNotificationState({
      notificationDump: notificationRun.ok ? notificationRun.stdout : "",
      servicesDump: servicesRun.ok ? servicesRun.stdout : "",
      appPackage: options.appPackage,
    }),
  };

  if (options.evidenceDir) {
    mkdirSync(options.evidenceDir, { recursive: true });
    writeTextEvidence(
      `${options.evidenceDir}/background-prompt-${checkpoint}.txt`,
      [
        `checkpoint=${checkpoint}`,
        `promptPosted=${sample.state.promptPosted}`,
        `monitorNotification=${sample.state.monitorNotification}`,
        `monitorServiceForeground=${sample.state.monitorServiceForeground}`,
        `promptWhen=${sample.state.promptWhens.join(",") || "none"}`,
        `notificationDumpOk=${sample.notificationOk}${sample.notificationError ? ` (${sample.notificationError})` : ""}`,
        `servicesDumpOk=${sample.servicesOk}${sample.servicesError ? ` (${sample.servicesError})` : ""}`,
        `--- ${options.appPackage} notification records ---`,
        ...sample.state.appRecords,
        "",
      ].join("\n"),
      options
    );
  }

  return sample;
}

function failedDumpDetail(samples, okKey, errorKey) {
  const failed = samples.filter((sample) => !sample[okKey]);
  return failed.length > 0
    ? ` (dumpsys failed at ${failed.map((sample) => `${sample.checkpoint}: ${sample[errorKey]}`).join("; ")})`
    : "";
}

function backgroundPromptResults(samples, options = {}) {
  if (!options.requireBackgroundPrompt) return [];

  const appPackage = options.appPackage || defaultAppPackage;
  const checkpoints = samples.map((sample) => sample.checkpoint).join(", ") || "no checkpoint";
  // The monitor gate can use either dump; the prompt gate only trusts samples
  // whose notification dump succeeded, so a failed dump is never reported as
  // "no prompt was posted".
  const monitorAt = samples.filter(
    (sample) =>
      (sample.servicesOk && sample.state.monitorServiceForeground) ||
      (sample.notificationOk && sample.state.monitorNotification)
  );
  // A prompt already in the shade before the merchant opened (a previous run's)
  // proves nothing about this run: only a prompt with a new `when` counts.
  const baseline = samples.find((sample) => sample.checkpoint === "before-merchant");
  const staleWhens = new Set(baseline?.notificationOk ? baseline.state.promptWhens : []);
  const isFreshPrompt = (sample) =>
    sample.state.promptPosted &&
    (sample.state.promptWhens.length === 0 || sample.state.promptWhens.some((when) => !staleWhens.has(when)));
  const promptReadable = samples.filter((sample) => sample.notificationOk && sample !== baseline);
  const promptAt = promptReadable.filter(isFreshPrompt);
  const leftoverOnly =
    staleWhens.size > 0 && promptAt.length === 0 && promptReadable.some((sample) => sample.state.promptPosted);
  const monitorFailures =
    samples.every((sample) => !sample.notificationOk && !sample.servicesOk)
      ? failedDumpDetail(samples, "notificationOk", "notificationError")
      : "";

  return [
    monitorAt.length > 0
      ? result(
          "pass",
          "GoGoTrack monitor service running",
          `${gototrackMonitorServiceClass} foreground (${gototrackMonitorChannelId}, id ${gototrackMonitorNotificationId}) at ${monitorAt.map((sample) => sample.checkpoint).join(", ")}`
        )
      : result(
          "fail",
          "GoGoTrack monitor service running",
          `no foreground ${gototrackMonitorServiceClass} for ${appPackage} at ${checkpoints}; it starts only when background prompts are on for the signed-in account and notifications are allowed${monitorFailures}`
        ),
    promptAt.length > 0
      ? result(
          "pass",
          "GoGoTrack background prompt notification",
          `${appPackage} posted ${gototrackPromptChannelId} (id ${gototrackPromptNotificationId}) at ${promptAt.map((sample) => sample.checkpoint).join(", ")}`
        )
      : leftoverOnly
        ? result(
            "fail",
            "GoGoTrack background prompt notification",
            `only a ${gototrackPromptChannelId} (id ${gototrackPromptNotificationId}) left over from before this run (when=${[...staleWhens].join(",")}); no new prompt was posted while the merchant was foreground`
          )
      : promptReadable.length === 0
        ? result(
            "fail",
            "GoGoTrack background prompt notification",
            `could not read ${appPackage} notifications${failedDumpDetail(samples, "notificationOk", "notificationError")}`
          )
        : result(
            "fail",
            "GoGoTrack background prompt notification",
            `no ${gototrackPromptChannelId} (id ${gototrackPromptNotificationId}) notification from ${appPackage} at ${promptReadable.map((sample) => sample.checkpoint).join(", ")}; the monitor prompts only while a supported merchant stays foreground, with the merchant allowlist synced (open the GoGoTrack hub first), no 24 h dismissal, and outside the 5 min prompt cooldown${failedDumpDetail(samples, "notificationOk", "notificationError")}`
          ),
  ];
}

function supportedMerchantInstallResult(installedMerchantPackages, merchantPackages) {
  if (installedMerchantPackages.length > 0) {
    return result("pass", "supported merchant app installed", installedMerchantPackages.join(", "));
  }

  if (merchantPackages.length === 0) {
    return result(
      "fail",
      "supported merchant app installed",
      "no merchant packages to check; fix the merchant catalog or pass --merchant-packages for controlled QA"
    );
  }

  return result(
    "fail",
    "supported merchant app installed",
    `none installed from: ${merchantPackages.slice(0, 8).join(", ")}${merchantPackages.length > 8 ? ", ..." : ""}`
  );
}

function devClientInstallResult(apkPath, installRun) {
  if (installRun.ok) {
    return result("pass", "GoGoCash dev-client install", installRun.stdout || `installed ${apkPath}`);
  }

  return result(
    "fail",
    "GoGoCash dev-client install",
    installRun.stderr || installRun.stdout || `adb install -r ${apkPath} failed`
  );
}

function merchantApkInstallResult(apkPaths, installRun) {
  if (installRun.ok) {
    return result(
      "pass",
      "supported merchant APK install",
      installRun.stdout || `installed ${apkPaths.length} APK file(s)`
    );
  }

  return result(
    "fail",
    "supported merchant APK install",
    installRun.stderr ||
      installRun.stdout ||
      `adb install-multiple -r ${apkPaths.join(" ")} failed`
  );
}

function merchantLaunchResult(packageName, launchRun) {
  if (launchRun.ok) {
    return result("pass", "supported merchant launch", `${packageName} launcher intent sent`);
  }

  return result(
    "fail",
    "supported merchant launch",
    launchRun.stderr || launchRun.stdout || `adb monkey launch failed for ${packageName}`
  );
}

function devClientLaunchResult(launchUrl, appPackage, launchRun) {
  if (launchRun.ok) {
    return result("pass", "GoGoCash dev-client launch", `${launchUrl} opened in ${appPackage}`);
  }

  return result(
    "fail",
    "GoGoCash dev-client launch",
    launchRun.stderr || launchRun.stdout || `adb am start failed for ${launchUrl}`
  );
}

function authTokenInjectResult(authUrl, appPackage, launchRun) {
  const safeUrl = redactSecrets(authUrl);
  if (launchRun.ok) {
    return result("pass", "GoGoCash auth token inject", `${safeUrl} opened in ${appPackage}`);
  }

  return result(
    "fail",
    "GoGoCash auth token inject",
    redactSecrets(launchRun.stderr || launchRun.stdout || `adb am start failed for ${safeUrl}`)
  );
}

function gototrackHubReturnResult(url, appPackage, launchRun) {
  if (launchRun.ok) {
    return result("pass", "GoGoTrack hub return", `${url} opened in ${appPackage}`);
  }

  return result(
    "fail",
    "GoGoTrack hub return",
    launchRun.stderr || launchRun.stdout || `adb am start failed for ${url}`
  );
}

function activationNudgeEvidenceResult(options, checkpoint = "gototrack-hub") {
  if (!options.evidenceDir) {
    return result(
      options.requireNudge ? "fail" : "warn",
      "GoGoTrack activation nudge visible",
      "--require-nudge needs --evidence-dir"
    );
  }

  const uiPath = `${options.evidenceDir}/${checkpoint}-ui.xml`;
  if (!existsSync(uiPath)) {
    return result(
      options.requireNudge ? "fail" : "warn",
      "GoGoTrack activation nudge visible",
      `${uiPath} not found; hub UI capture failed or device was locked`
    );
  }

  const uiXml = readFileSync(uiPath, "utf8");
  const windowPath = `${options.evidenceDir}/${checkpoint}-window.txt`;
  const windowStdout = existsSync(windowPath) ? readFileSync(windowPath, "utf8") : "";
  const blockedMessage = deviceScreenBlockedMessage(uiXml, windowStdout);
  if (blockedMessage) {
    return result(
      options.requireNudge ? "fail" : "warn",
      "GoGoTrack activation nudge visible",
      blockedMessage
    );
  }

  if (!uiXmlContainsGoGoTrackHub(uiXml)) {
    return result(
      options.requireNudge ? "fail" : "warn",
      "GoGoTrack activation nudge visible",
      `${uiPath} does not contain GoGoTrack hub markers (${gototrackHubMarkers.join(", ")}); gogocash://gototrack may have landed on home`
    );
  }

  const nudgeVisible = uiXmlContainsActivationNudge(uiXml);

  if (nudgeVisible) {
    return result("pass", "GoGoTrack activation nudge visible", `${uiPath} contains activation nudge evidence`);
  }

  return result(
    options.requireNudge ? "fail" : "warn",
    "GoGoTrack activation nudge visible",
    `${uiPath} does not contain activation nudge markers (${activationNudgeMarkers.slice(0, 3).join(", ")}, …)`
  );
}

function activationNudgeTapTarget(uiXml) {
  for (const nodeMatch of uiXml.matchAll(/<node\b[^>]*>/g)) {
    const node = nodeMatch[0];
    const hasNudgeMarker = activationNudgeMarkers.some((marker) => node.includes(marker));
    const bounds = node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);

    if (!hasNudgeMarker || !bounds) continue;

    const [, left, top, right, bottom] = bounds.map(Number);
    return {
      x: Math.round((left + right) / 2),
      y: Math.round((top + bottom) / 2),
    };
  }

  const buttonNode = uiXml.match(
    /<node\b[^>]*resource-id="[^"]*gototrack-activate-cashback-button[^"]*"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/
  );
  if (buttonNode) {
    const [, left, top, right, bottom] = buttonNode.slice(1).map(Number);
    return {
      x: Math.round((left + right) / 2),
      y: Math.round((top + bottom) / 2),
    };
  }

  return null;
}

function activationNudgeTapResult(options, device, checkpoint = "gototrack-hub") {
  if (!options.evidenceDir) {
    return result("fail", "GoGoTrack activation nudge tap", "--tap-nudge needs --evidence-dir");
  }

  const uiPath = `${options.evidenceDir}/${checkpoint}-ui.xml`;
  if (!existsSync(uiPath)) {
    return result("fail", "GoGoTrack activation nudge tap", `${uiPath} not found; hub UI capture failed or device was locked`);
  }

  const target = activationNudgeTapTarget(readFileSync(uiPath, "utf8"));
  if (!target) {
    return result("fail", "GoGoTrack activation nudge tap", `${uiPath} does not contain activation nudge bounds`);
  }

  writeFileSync(
    `${options.evidenceDir}/activation-nudge-tap.txt`,
    `sourceUi=${uiPath}\nx=${target.x}\ny=${target.y}\n`
  );

  const tapRun = run(
    options.adb,
    adbArgs({ device }, ["shell", "input", "tap", String(target.x), String(target.y)]),
    { timeoutMs: 15000 }
  );

  if (tapRun.ok) {
    return result("pass", "GoGoTrack activation nudge tap", `${uiPath} tapped at ${target.x},${target.y}`);
  }

  return result(
    "fail",
    "GoGoTrack activation nudge tap",
    tapRun.error?.message || tapRun.stderr || tapRun.stdout || `adb input tap failed at ${target.x},${target.y}`
  );
}

async function writeDeviceCheckpointEvidence(report, options, checkpoint) {
  if (!options.evidenceDir || !report.context.device) return;

  const captureForNudgeGate =
    (checkpoint === "gototrack-hub" && (options.requireNudge || options.tapNudge)) ||
    (checkpoint === "activation-nudge-tap" && options.tapNudge);

  if (!options.captureDeviceEvidence && !captureForNudgeGate) return;

  if (checkpoint === "gototrack-hub") {
    if (options.requireNudge || options.tapNudge) {
      runConfigureDeviceStayAwake(options.adb, { ...options, device: report.context.device });
      const deviceOptions = { ...options, device: report.context.device };
      const foreground = await prepareGoGoTrackHubCapture(options.adb, deviceOptions, options);
      if (!foreground.ok && options.requireNudge) {
        writeFileSync(
          `${options.evidenceDir}/${checkpoint}-foreground.txt`,
          `focusPackage=${foreground.focusPackage}\nattempts=${foreground.attempt}\n`
        );
      }
      await waitForActivationNudgeInHub(
        options.adb,
        deviceOptions,
        options,
        Math.max(options.checkpointDelayMs > 0 ? 15000 : 3000, 3000),
      );
    } else {
      runPrepareDeviceScreen(options.adb, { ...options, device: report.context.device });
    }
  } else if (checkpoint === "activation-nudge-tap") {
    if (options.requireNudge || options.tapNudge) {
      const deviceOptions = { ...options, device: report.context.device };
      const foreground = await prepareGoGoTrackHubCapture(options.adb, deviceOptions, options);
      if (!foreground.ok && options.requireNudge) {
        writeFileSync(
          `${options.evidenceDir}/${checkpoint}-foreground.txt`,
          `focusPackage=${foreground.focusPackage}\nattempts=${foreground.attempt}\n`
        );
      }
    } else {
      runPrepareDeviceScreen(options.adb, { ...options, device: report.context.device });
    }
  } else if (checkpoint === "merchant-foreground") {
    runPrepareDeviceScreen(options.adb, { ...options, device: report.context.device });
  }

  const slug = checkpoint
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  const adbArgs = (args) => ["-s", report.context.device, ...args];

  mkdirSync(options.evidenceDir, { recursive: true });

  const windowRun = run(options.adb, adbArgs(["shell", "dumpsys", "window"]), { timeoutMs: 30000 });
  writeTextEvidence(
    `${options.evidenceDir}/${slug}-window.txt`,
    commandEvidence(`${checkpoint}: adb shell dumpsys window`, windowRun),
    options
  );

  const screenshotRun = spawnSync(options.adb, adbArgs(["exec-out", "screencap", "-p"]), {
    encoding: "buffer",
    maxBuffer: 16 * 1024 * 1024,
    timeout: 30000,
  });
  const screenshot = {
    error: screenshotRun.error,
    ok: screenshotRun.status === 0 && !screenshotRun.error,
    status: screenshotRun.status ?? 0,
    stderr: screenshotRun.stderr?.toString("utf8") || "",
    stdout: screenshotRun.stdout || Buffer.alloc(0),
  };
  writeFileSync(
    `${options.evidenceDir}/${slug}-screenshot.txt`,
    commandEvidence(`${checkpoint}: adb exec-out screencap -p`, {
      ...screenshot,
      stdout: screenshot.stdout?.length ? `<${screenshot.stdout.length} bytes>` : "",
    })
  );
  if (screenshot.ok && screenshot.stdout?.length) {
    writeFileSync(`${options.evidenceDir}/${slug}-screenshot.png`, screenshot.stdout);
  }

  const uiDump = run(
    options.adb,
    adbArgs(["exec-out", "uiautomator", "dump", "/dev/tty"]),
    { timeoutMs: 30000 }
  );
  writeTextEvidence(
    `${options.evidenceDir}/${slug}-ui.xml`,
    uiDump.status === 0 ? uiDump.stdout : uiDump.stderr || uiDump.stdout,
    options
  );
}

async function runPreflight(options) {
  const results = [];
  let activationDeeplink = "";
  let detectionResponse = null;
  const context = {
    adb: options.adb,
    apiUrl: options.apiUrl,
    activationDeeplink,
    appPackage: options.appPackage,
    authTokenPresent: Boolean(options.authToken),
    installApk: options.installApk || "",
    installApkSha256: resolvedInstallApkSha256(options.installApkSha256),
    detectPackage: options.detectPackage || null,
    device: options.device || null,
    foregroundPackage: "",
    activationDeeplinkForegroundPackage: "",
    installedMerchantPackages: [],
    merchantPackages: [],
  };

  let merchants = [];
  try {
    merchants = await fetchMerchants(options.apiUrl, options.authToken);
    results.push(catalogResult(merchants, options.expectedPackages));
  } catch (error) {
    results.push(result("fail", "staging merchant catalog", error.message));
  }

  context.merchantPackages = options.expectedPackages.length ? [...options.expectedPackages].sort() : merchantPackages(merchants);
  results.push(
    context.merchantPackages.length > 0
      ? result("pass", "merchant Android package list", `${context.merchantPackages.length} package(s)`)
      : result(
          "fail",
          "merchant Android package list",
          "no Android packages found in the merchant catalog; pass --merchant-packages for a controlled QA run"
      )
  );

  if (!options.authToken) {
    results.push(
      result(
        options.requireAuth ? "fail" : "warn",
        "authenticated GoGoTrack API",
        "no token provided; set GOGOTRACK_AUTH_TOKEN (or GOTOTRACK_AUTH_TOKEN / GOGOSENSE_AUTH_TOKEN) or pass --auth-token"
      )
    );
  } else {
    let settings = null;
    try {
      settings = await fetchProtectedJson(options.apiUrl, "/gototrack/settings", options.authToken);
      results.push(result("pass", "authenticated GoGoTrack API", "GET /gototrack/settings accepted token"));
    } catch (error) {
      results.push(result("fail", "authenticated GoGoTrack API", error.message));
    }

    if (settings) {
      if (options.enableTracking) {
        const update = trackingSettingsUpdate(options);
        if (settings.feature_enabled === false) {
          results.push(
            result("fail", "GoGoTrack tracking enable", "skipped: GoGoTrack is paused server-side, so the write would be refused")
          );
        } else if (trackingSettingsProblems(settings, options).length === 0) {
          results.push(result("pass", "GoGoTrack tracking enable", "already enabled for this account; no write"));
        } else {
          try {
            await fetchProtectedJson(options.apiUrl, "/gototrack/settings", options.authToken, {
              body: JSON.stringify(update),
              method: "POST",
            });
            settings = await fetchProtectedJson(options.apiUrl, "/gototrack/settings", options.authToken);
            results.push(
              result("pass", "GoGoTrack tracking enable", `POST /gototrack/settings ${JSON.stringify(update)} accepted`)
            );
          } catch (error) {
            results.push(result("fail", "GoGoTrack tracking enable", error.message));
          }
        }
      }
      results.push(trackingSettingsResult(settings, options));
    }

    if (options.detectPackage) {
      try {
        detectionResponse = await fetchProtectedJson(options.apiUrl, "/gototrack/detect", options.authToken, {
          body: JSON.stringify(buildDetectionRequest(options.detectPackage)),
          method: "POST",
        });
        results.push(
          result(
            detectionResponse?.matched ? "pass" : "fail",
            "protected detection probe",
            detectionResponse?.matched
              ? `matched ${detectionResponse.merchantName || detectionResponse.merchantId || options.detectPackage}`
              : `no match for ${options.detectPackage}`
          )
        );
      } catch (error) {
        results.push(result("fail", "protected detection probe", error.message));
      }
    }

    if (options.activate) {
      if (!detectionResponse?.matched) {
        results.push(
          result(
            "fail",
            "protected activation probe",
            options.detectPackage
              ? "requires a matched protected detection probe"
              : "requires --detect-package before activation"
          )
        );
      } else {
        const activationPayload = buildActivationRequest(detectionResponse);
        const payloadErrors = activationPayloadErrors(activationPayload);

        if (payloadErrors.length > 0) {
          results.push(
            result(
              "fail",
              "protected activation probe",
              `detection response missing ${payloadErrors.join(", ")}`
            )
          );
        } else {
          try {
            const activationResponse = await fetchProtectedJson(
              options.apiUrl,
              "/gototrack/activate",
              options.authToken,
              {
                body: JSON.stringify(activationPayload),
                method: "POST",
              }
            );
            activationDeeplink = activationResponse?.deeplink || "";
            results.push(
              result(
                activationDeeplink ? "pass" : "fail",
                "protected activation probe",
                activationDeeplink || "activation response did not include a deeplink"
              )
            );
          } catch (error) {
            results.push(result("fail", "protected activation probe", error.message));
          }
        }
      }
    }
  }

  const adbVersion = run(options.adb, ["version"]);
  if (!adbVersion.ok) {
    results.push(result("fail", "adb available", adbVersion.error?.message || adbVersion.stderr || "adb failed"));
    context.activationDeeplink = activationDeeplink;
    return { context, results };
  }
  results.push(result("pass", "adb available", adbVersion.stdout.split(/\r?\n/)[0] || options.adb));

  const devicesResult = run(options.adb, adbArgs(options, ["devices"]));
  const devices = parseDevices(devicesResult.stdout);
  const usableDevices = devices.filter((device) => device.state === "device");
  if (usableDevices.length === 0) {
    results.push(result("fail", "android device connected", deviceConnectionDetail(devices)));
    context.activationDeeplink = activationDeeplink;
    return { context, results };
  }
  context.device = options.device || usableDevices[0].serial;
  results.push(result("pass", "android device connected", context.device));

  const deviceOptions = { ...options, device: context.device };
  if (options.requireNudge || options.launchDevClient) {
    runConfigureDeviceStayAwake(options.adb, deviceOptions);
  }
  let appInstalled = run(options.adb, adbArgs(deviceOptions, ["shell", "pm", "path", options.appPackage]));
  let appInstalledOk = Boolean(appInstalled.ok && appInstalled.stdout);

  if (options.configureMetroReverse) {
    const reverseRun = run(
      options.adb,
      adbArgs(deviceOptions, ["reverse", `tcp:${options.metroPort}`, `tcp:${options.metroPort}`]),
      { timeoutMs: 15000 }
    );
    results.push(metroReverseResult(reverseRun, options.metroPort));
  }

  const sha256Outcome = devClientApkSha256Result(options.installApk, options.installApkSha256);
  if (sha256Outcome) {
    results.push(sha256Outcome);
    if (sha256Outcome.status === "fail") return { context, results };
  }

  if (!appInstalledOk && options.installApk) {
    if (!existsSync(options.installApk)) {
      results.push(result("fail", "GoGoCash dev-client install", `APK not found: ${options.installApk}`));
    } else {
      const installRun = run(options.adb, adbArgs(deviceOptions, ["install", "-r", options.installApk]));
      const installOutcome = devClientInstallResult(options.installApk, installRun);
      results.push(installOutcome);
      if (installOutcome.status === "pass") {
        appInstalled = run(options.adb, adbArgs(deviceOptions, ["shell", "pm", "path", options.appPackage]));
        appInstalledOk = Boolean(appInstalled.ok && appInstalled.stdout);
      }
    }
  }

  results.push(
    appInstalledOk
      ? result("pass", "GoGoCash app installed", options.appPackage)
      : result("fail", "GoGoCash app installed", `${options.appPackage} is not installed on ${context.device}`)
  );

  if (appInstalledOk) {
    const serviceQuery = run(
      options.adb,
      adbArgs(deviceOptions, [
        "shell",
        "cmd",
        "package",
        "query-services",
        "--components",
        "-n",
        `${options.appPackage}/${gototrackMonitorServiceClass}`,
      ])
    );
    const userRun = serviceQuery.stdout.includes(gototrackMonitorServiceClass)
      ? null
      : run(options.adb, adbArgs(deviceOptions, ["shell", "dumpsys", "user"]));
    results.push(
      monitorServiceInApkResult(options.appPackage, serviceQuery, {
        credentialStorageUnlocked: !userRun?.ok || !parseUserZeroLocked(userRun.stdout),
      })
    );
  }

  if (appInstalledOk) {
    if (options.grantUsageAccess) {
      const grantRun = run(
        options.adb,
        adbArgs(deviceOptions, ["shell", "appops", "set", options.appPackage, "GET_USAGE_STATS", "allow"])
      );
      results.push(grantUsageAccessResult(options.appPackage, grantRun));
    }
    // F3 — pm grant POST_NOTIFICATIONS is a runtime permission that mutates
    // device state, not a diagnostic. Gate it on an explicit
    // --grant-notifications opt-in so `--require-background-prompt` and
    // `--grant-usage-access` (which are diagnostic / adjacent) do NOT silently
    // grant notification permission. Callers that want it must ask for it.
    if (options.grantNotifications) {
      const notificationGrantRun = run(
        options.adb,
        adbArgs(deviceOptions, [
          "shell",
          "pm",
          "grant",
          options.appPackage,
          "android.permission.POST_NOTIFICATIONS",
        ])
      );
      results.push(grantPostNotificationsResult(options.appPackage, notificationGrantRun));
      run(
        options.adb,
        adbArgs(deviceOptions, ["shell", "appops", "set", options.appPackage, "POST_NOTIFICATION", "allow"])
      );
    }
    const appops = run(options.adb, adbArgs(deviceOptions, ["shell", "appops", "get", options.appPackage, "GET_USAGE_STATS"]));
    results.push(usageAccessResult(true, appops, options.appPackage));

    const sdkRun = run(options.adb, adbArgs(deviceOptions, ["shell", "getprop", "ro.build.version.sdk"]));
    const packageRun = run(options.adb, adbArgs(deviceOptions, ["shell", "dumpsys", "package", options.appPackage]), {
      maxBuffer: largeDumpMaxBuffer,
    });
    const appNotificationRun = run(
      options.adb,
      adbArgs(deviceOptions, ["shell", "dumpsys", "notification", "--package", options.appPackage]),
      { maxBuffer: largeDumpMaxBuffer }
    );
    const notificationAppopsRun = run(
      options.adb,
      adbArgs(deviceOptions, ["shell", "appops", "get", options.appPackage, "POST_NOTIFICATION"])
    );
    results.push(
      postNotificationsPermissionResult({
        appPackage: options.appPackage,
        packageRun,
        required: options.requireBackgroundPrompt,
        sdkInt: sdkRun.ok ? parseSdkInt(sdkRun.stdout) : 0,
        notificationDump: appNotificationRun.ok ? appNotificationRun.stdout : "",
        appopsOutput: notificationAppopsRun.ok ? notificationAppopsRun.stdout : "",
      })
    );
  } else {
    results.push(usageAccessResult(false, { ok: false, stdout: "", stderr: "" }, options.appPackage));
  }

  if (options.launchDevClient && appInstalledOk) {
    runPrepareDeviceScreen(options.adb, deviceOptions);
    const launchUrl = buildDevClientLaunchUrl(options.metroPort);
    const launchRun = run(options.adb, adbArgs(deviceOptions, devClientLaunchArgs(options.appPackage, options.metroPort)), {
      timeoutMs: 15000,
    });
    results.push(devClientLaunchResult(launchUrl, options.appPackage, launchRun));
    if (options.devClientLoadWaitMs > 0) {
      await wait(options.devClientLoadWaitMs);
    }
  }

  if (options.injectAuthToken && appInstalledOk && options.authToken) {
    const authUrl = buildAuthCallbackUrl(options.authToken, defaultAuthCallbackPath);
    const authRun = run(
      options.adb,
      adbArgs(deviceOptions, authCallbackLaunchArgs(options.appPackage, options.authToken, defaultAuthCallbackPath)),
      { timeoutMs: 15000 }
    );
    results.push(authTokenInjectResult(authUrl, options.appPackage, authRun));
    const shortSettleMs = options.checkpointDelayMs > 0 ? 0 : 1;
    const relaunchSettleMs = options.checkpointDelayMs > 0 ? 8000 : shortSettleMs;
    await wait(relaunchSettleMs);
  }

  if (options.merchantApks.length > 0) {
    const missingApks = options.merchantApks.filter((apkPath) => !existsSync(apkPath));

    if (missingApks.length > 0) {
      results.push(
        result("fail", "supported merchant APK install", `APK not found: ${missingApks.join(", ")}`)
      );
    } else {
      const installRun = run(
        options.adb,
        adbArgs(deviceOptions, ["install-multiple", "-r", ...options.merchantApks])
      );
      results.push(merchantApkInstallResult(options.merchantApks, installRun));
    }
  }

  const packagesResult = run(options.adb, adbArgs(deviceOptions, ["shell", "pm", "list", "packages"]));
  const installedPackages = parseInstalledPackages(packagesResult.stdout);
  context.installedMerchantPackages = context.merchantPackages.filter((packageName) => installedPackages.has(packageName));
  results.push(supportedMerchantInstallResult(context.installedMerchantPackages, context.merchantPackages));

  if (options.requireBackgroundPrompt && appInstalledOk) {
    // Priming brings GoGoCash to the front, so it only runs when the preflight
    // reopens the merchant itself; a merchant the operator opened stays put.
    results.push(
      options.openMerchant
        ? await primeGoGoTrackHub(options.adb, deviceOptions, options)
        : result(
            "warn",
            "GoGoTrack hub primed",
            "skipped without --open-merchant; open the GoGoTrack hub before the merchant yourself so the monitor has the merchant allowlist"
          )
    );
  }

  const backgroundPromptSamples = [];
  // Baseline only when the preflight launches the merchant itself; a merchant
  // the operator opened may already have (rightly) prompted before this point.
  if (options.requireBackgroundPrompt && options.openMerchant && appInstalledOk) {
    backgroundPromptSamples.push(
      sampleGoGoTrackNotificationState(options.adb, deviceOptions, options, "before-merchant")
    );
  }

  if (options.openMerchant) {
    const detectPackageInstalled =
      options.detectPackage && context.installedMerchantPackages.includes(options.detectPackage)
        ? options.detectPackage
        : "";
    const merchantPackageToOpen =
      detectPackageInstalled || context.installedMerchantPackages[0] || context.merchantPackages[0] || "";
    if (!merchantPackageToOpen) {
      results.push(
        result(
          "fail",
          "supported merchant launch",
          "no merchant package available to launch; pass --merchant-packages or populate the staging catalog"
        )
      );
    } else {
      const launchRun = run(
        options.adb,
        [
          "-s",
          context.device,
          "shell",
          "monkey",
          "-p",
          merchantPackageToOpen,
          "-c",
          "android.intent.category.LAUNCHER",
          "1",
        ],
        { timeoutMs: 15000 }
      );
      results.push(merchantLaunchResult(merchantPackageToOpen, launchRun));
    }
  }

  const foreground = run(options.adb, adbArgs(deviceOptions, ["shell", "dumpsys", "window"]));
  context.foregroundPackage = parseForegroundPackage(foreground.stdout);
  const foregroundSupported = context.installedMerchantPackages.includes(context.foregroundPackage);
  if (foregroundSupported) {
    results.push(result("pass", "foreground merchant app", context.foregroundPackage));
  } else if (options.requireForeground) {
    results.push(
      result(
        "fail",
        "foreground merchant app",
        context.foregroundPackage
          ? `${context.foregroundPackage} is foreground; open a supported merchant app`
          : "could not detect foreground package; open a supported merchant app"
      )
    );
  } else {
    results.push(
      result(
        "warn",
        "foreground merchant app",
        context.foregroundPackage
          ? `${context.foregroundPackage} is foreground; use --require-foreground during final acceptance`
          : "could not detect foreground package; use --require-foreground during final acceptance"
      )
    );
  }

  if (options.requireBackgroundPrompt) {
    // The app cancels the 7102 prompt once /gototrack/activate opens (#2379), so
    // sample while the merchant is still foreground, not only at the end.
    await wait(options.backgroundPromptSettleMs);
    backgroundPromptSamples.push(
      sampleGoGoTrackNotificationState(options.adb, deviceOptions, options, "merchant-foreground")
    );
  }

  await waitForCheckpoint(options);
  await writeDeviceCheckpointEvidence({ context, results }, options, "merchant-foreground");

  if (options.returnToGototrack) {
    runPrepareDeviceScreen(options.adb, deviceOptions);
    const returnRun = run(
      options.adb,
      adbArgs(deviceOptions, amStartViewShellArgs(defaultGototrackUrl, options.appPackage)),
      { timeoutMs: 15000 }
    );
    results.push(gototrackHubReturnResult(defaultGototrackUrl, options.appPackage, returnRun));
    await waitForCheckpoint(options);
    await writeDeviceCheckpointEvidence({ context, results }, options, "gototrack-hub");
    if (options.requireNudge || options.captureDeviceEvidence) {
      results.push(activationNudgeEvidenceResult(options));
    }
    if (options.tapNudge) {
      results.push(activationNudgeTapResult(options, context.device));
      await waitForCheckpoint(options);
      await writeDeviceCheckpointEvidence({ context, results }, options, "activation-nudge-tap");
    }
    if (options.requireBackgroundPrompt) {
      await wait(Math.max(options.checkpointDelayMs, options.backgroundPromptSettleMs));
      if (options.authToken) {
        run(
          options.adb,
          adbArgs(deviceOptions, authCallbackLaunchArgs(options.appPackage, options.authToken, defaultAuthCallbackPath)),
          { timeoutMs: 15000 },
        );
        await wait(Math.min(3000, Math.max(options.checkpointDelayMs, options.backgroundPromptSettleMs)));
      }
      runPrepareDeviceScreen(options.adb, deviceOptions);
      run(
        options.adb,
        adbArgs(deviceOptions, amStartViewShellArgs(defaultGototrackUrl, options.appPackage)),
        { timeoutMs: 15000 }
      );
      await wait(Math.max(options.checkpointDelayMs, options.backgroundPromptSettleMs));
    }
  } else if (options.requireNudge || options.tapNudge) {
    if (options.tapNudge) {
      results.push(
        result(
          "fail",
          "GoGoTrack activation nudge tap",
          "--tap-nudge needs --return-to-gototrack so gototrack-hub-ui.xml can be captured"
        )
      );
    }
    if (options.requireNudge) {
      results.push(
        result(
          "fail",
          "GoGoTrack activation nudge visible",
          "--require-nudge needs --return-to-gototrack so gototrack-hub-ui.xml can be captured"
        )
      );
    }
  }

  if (options.requireBackgroundPrompt) {
    backgroundPromptSamples.push(sampleGoGoTrackNotificationState(options.adb, deviceOptions, options, "final"));
    results.push(...backgroundPromptResults(backgroundPromptSamples, options));
  }

  if (options.openDeeplink) {
    if (!activationDeeplink) {
      results.push(result("fail", "activation deeplink open", "activation did not return a deeplink"));
    } else {
      const openRun = run(
        options.adb,
        adbArgs(deviceOptions, [
          "shell",
          "am",
          "start",
          "-a",
          "android.intent.action.VIEW",
          "-d",
          activationDeeplink,
        ])
      );
      results.push(
        openRun.ok
          ? result("pass", "activation deeplink open", activationDeeplink)
          : result(
              "fail",
              "activation deeplink open",
              openRun.error?.message || openRun.stderr || openRun.stdout || "adb am start failed"
            )
      );
      await waitForCheckpoint(options);
      if (openRun.ok) {
        const activationForeground = run(options.adb, adbArgs(deviceOptions, ["shell", "dumpsys", "window"]));
        context.activationDeeplinkForegroundPackage = parseForegroundPackage(activationForeground.stdout);
        results.push(
          activationDeeplinkForegroundResult(
            activationForeground,
            context.activationDeeplinkForegroundPackage
          )
        );
      } else {
        context.activationDeeplinkForegroundPackage = "";
        results.push(
          result(
            "fail",
            "activation deeplink foreground",
            "activation deeplink did not open; cannot verify app foreground"
          )
        );
      }
      await writeDeviceCheckpointEvidence({ context, results }, options, "activation-deeplink");
    }
  }

  context.activationDeeplink = activationDeeplink;
  return { context, results };
}

function printText(report) {
  console.log("GoGoTrack Android acceptance preflight");
  console.log(`api=${report.context.apiUrl}`);
  console.log(`adb=${report.context.adb}`);
  console.log(`device=${report.context.device || "(not selected)"}`);
  console.log("");

  for (const item of report.results) {
    const marker = item.status === "pass" ? "PASS" : item.status === "warn" ? "WARN" : "FAIL";
    console.log(`${marker} ${item.name}${item.detail ? ` - ${item.detail}` : ""}`);
  }

  const counts = report.results.reduce(
    (summary, item) => ({ ...summary, [item.status]: (summary[item.status] || 0) + 1 }),
    {}
  );
  console.log("");
  console.log(`${counts.pass || 0}/${report.results.length} pass`);
  if (report.context.evidenceDir) console.log(`evidence=${report.context.evidenceDir}`);
}

function printHelp() {
  console.log(`Usage: npm run gototrack:preflight -w apps/app -- [options]

Checks the Android/runtime prerequisites for GoGoTrack PRD acceptance.

Options:
  --api-url <url>              API base URL (default: ${defaultApiUrl})
  --adb <path>                 adb executable (default: Android SDK adb or adb on PATH)
  --auth-token <token>         Firebase/backend bearer token for protected GoGoTrack API checks
  --capture-device-evidence    With --evidence-dir, capture dumpsys window, logcat, screencap, and UI XML files
  --checkpoint-delay-ms <ms>    Wait before each checkpoint screenshot capture (default: 0)
  --device <serial>            adb device serial (default: ANDROID_SERIAL or first device)
  --detect-package <package>   Explicitly POST /gototrack/detect for this package
  --evidence-dir <path>        Write preflight-report.json, summary.txt, and activation-deeplink.txt
                               (default with a device gate: <os tmpdir>/gototrack-preflight/<timestamp>)
  --activate                  POST /gototrack/activate after a matched detection probe
  --enable-tracking           POST /gototrack/settings {enabled, usageStatsEnabled[, backgroundPromptsEnabled]} for
                               the token's account when they are off (writes server state; opt-in only)
  --open-deeplink             Open the activation deeplink on the selected Android device
  --install-apk <path>         Install a GoGoCash Android dev-client APK before device checks if missing
  --install-apk-sha256 <hash>  Verify the dev-client APK SHA-256 before installing it
  --configure-metro-reverse    Run adb reverse tcp:<metro-port> tcp:<metro-port> for the dev-client
  --launch-dev-client          Open exp+gogocash-mobile dev-client URL (auto with --require-nudge)
  --inject-auth-token          Open gogocash://auth/callback?token=<jwt> on device (auto with --require-nudge + --auth-token)
  --dev-client-load-wait-ms <ms> Wait after dev-client launch before merchant checks (default: ${defaultDevClientLoadWaitMs} with --launch-dev-client)
  --wait-for-unlock-ms <ms>    Poll until the device keyguard clears before hub/nudge capture (default: ${defaultWaitForUnlockMs} with --require-nudge)
  --metro-port <port>          Metro port for --configure-metro-reverse (default: ${defaultMetroPort})
  --grant-usage-access         Run adb appops set <package> GET_USAGE_STATS allow before permission check
  --grant-notifications        Run adb pm grant <package> POST_NOTIFICATIONS (mutates runtime permission; opt-in only)
  --app-package <package>      GoGoCash Android package (default: ${defaultAppPackage})
  --merchant-apks <paths>      Comma-separated merchant APK or split APK files to install
  --open-merchant              Launch the first installed/supported merchant package before foreground checks
  --return-to-gototrack        Reopen gogocash://gototrack after merchant foreground proof
  --merchant-packages <list>   Comma-separated merchant packages for controlled QA
  --require-auth               Fail when no auth token is provided
  --require-foreground         Fail unless a supported merchant package is foreground
  --require-nudge             Fail unless --return-to-gototrack captures visible activation nudge evidence
  --require-background-prompt Fail unless the app's monitor service runs and its gototrack_prompt (7102) notification
                               is posted while the merchant is foreground (also fails without POST_NOTIFICATIONS)
  --background-prompt-settle-ms <ms> Wait before each background prompt sample (default: ${defaultBackgroundPromptSettleMs})
  --tap-nudge                 Tap the activation nudge from gototrack-hub-ui.xml via adb input tap
  --json                       Print machine-readable JSON
`);
}

// The whole CLI run minus printing: device checks, device evidence, and the
// evidence bundle. The returned report is already redacted.
async function runAcceptance(options, command = redactedPreflightInvocation()) {
  const rawReport = await runPreflight(options);
  writeDeviceEvidenceBundle(rawReport, options);
  const deviceEvidenceResult = deviceEvidenceBundleResult(options);
  if (deviceEvidenceResult) rawReport.results.push(deviceEvidenceResult);
  rawReport.context.evidenceDir = options.evidenceDir || "";

  const report = redactReport(rawReport, [options.authToken]);
  writeEvidenceBundle(report, options.evidenceDir, command);
  return report;
}

async function main() {
  const parsed = parseArgs();
  if (parsed.help) {
    printHelp();
    return;
  }

  const options = withDefaultEvidenceDir(parsed);
  const report = await runAcceptance(options);
  if (options.json) console.log(JSON.stringify(report, null, 2));
  else printText(report);

  process.exitCode = preflightExitCode(report);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(redactSecrets(error.stack || error.message, [resolveAuthToken(process.env)]));
    process.exitCode = 1;
  });
}

export {
  activationNudgeMarkers,
  backgroundPromptResults,
  gototrackHubMarkers,
  activationPayloadErrors,
  acceptanceChecklist,
  amStartViewShellArgs,
  authCallbackLaunchArgs,
  buildActivationRequest,
  buildAuthCallbackUrl,
  buildDevClientLaunchUrl,
  buildDetectionRequest,
  catalogResult,
  deviceEvidenceBundleResult,
  deviceScreenBlockedMessage,
  parseCurrentFocusPackage,
  parseDeviceLocked,
  resolvedInstallApkSha256,
  deviceConnectionDetail,
  devClientApkSha256Result,
  devClientLaunchArgs,
  devClientLaunchResult,
  devClientInstallResult,
  authTokenInjectResult,
  findDefaultAdb,
  grantPostNotificationsResult,
  prepareDeviceScreenCommands,
  uiXmlContainsActivationNudge,
  uiXmlContainsGoGoTrackHub,
  merchantPackages,
  merchantCatalogFetchError,
  monitorServiceInApkResult,
  parseArgs,
  parseAppNotificationsBlocked,
  parseGoGoTrackNotificationState,
  parsePostNotificationsGrant,
  parseUserZeroLocked,
  postNotificationsPermissionResult,
  redactReport,
  redactSecrets,
  runAcceptance,
  trackingSettingsResult,
  trackingSettingsUpdate,
  withDefaultEvidenceDir,
  parseDevices,
  preflightExitCode,
  resolveAuthToken,
  parseForegroundPackage,
  parseInstalledPackages,
  parseUsageAccess,
  runPreflight,
  supportedMerchantInstallResult,
  usageAccessResult,
  redactedPreflightInvocation,
  writeEvidenceBundle,
  writeDeviceEvidenceBundle,
};
