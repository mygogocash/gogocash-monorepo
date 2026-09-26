import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(testDir, "../..");
const androidRoot = resolve(
  mobileRoot,
  "modules/gototrack-detector/android/src/main/java/co/gogocash/gototrack",
);
const monitorSource = readFileSync(
  resolve(androidRoot, "GototrackMonitorService.kt"),
  "utf8",
);
const promptGateSource = readFileSync(
  resolve(androidRoot, "GototrackPromptGate.kt"),
  "utf8",
);
const promptPrefsSource = readFileSync(
  resolve(androidRoot, "GototrackPromptPreferences.kt"),
  "utf8",
);
const promptReceiverSource = readFileSync(
  resolve(androidRoot, "GototrackPromptReceiver.kt"),
  "utf8",
);
const detectorModuleSource = readFileSync(
  resolve(androidRoot, "GototrackDetectorModule.kt"),
  "utf8",
);

describe("GoGoTrack monitor service contract", () => {
  it("uses a high-importance prompt channel and faster polling", () => {
    expect(monitorSource).toContain('PROMPT_CHANNEL_ID = "gototrack_prompt"');
    expect(monitorSource).toContain("IMPORTANCE_HIGH");
    expect(monitorSource).toContain("POLL_INTERVAL_MS = 3_000L");
    // F2 — same-package cooldown is 60s. The pre-fix 5s value meant a
    // brand-app that stayed in the foreground got hit with a new detect
    // POST every 5s, which spammed the API and the user with duplicate
    // notification stacks.
    expect(monitorSource).toContain("SAME_PACKAGE_REDETECT_MS = 60_000L");
  });

  it("prompt notifications are dismissible heads-up alerts and only alert once", () => {
    expect(monitorSource).toContain(".setOngoing(false)");
    expect(monitorSource).toContain(".setAutoCancel(true)");
    expect(monitorSource).toContain("PRIORITY_HIGH");
    // F2 — setOnlyAlertOnce(true) so a re-post of the same notification
    // (same id) does not re-buzz / re-flash the user. The dedup is what
    // makes the 60s cooldown feel calm rather than intermittent.
    expect(monitorSource).toContain(".setOnlyAlertOnce(true)");
  });

  it("uses GototrackPromptGate for cooldown decisions", () => {
    // F2 — extracted pure gate. The monitor service must delegate the
    // "should we prompt again?" call to the gate rather than open-code
    // the timestamp math, so the gate can be exercised in isolation
    // (and eventually under a JVM unit test).
    expect(monitorSource).toContain("GototrackPromptGate.shouldPrompt(");
    expect(promptGateSource).toContain("object GototrackPromptGate");
    // F2 — cooldown key is `packageName:merchantId`, NOT
    // `packageName:detectionEventId`. Keying on detection event made
    // every new match a new key, so the cooldown was silently a no-op.
    expect(promptGateSource).toContain("\"\$packageName:\$merchantId\"");
    // Injectable clock so the gate can be tested deterministically.
    expect(promptGateSource).toMatch(/nowMs: Long|clock: \(\) -> Long/);
  });

  it("uses SimpleDateFormat UTC instead of java.time.Instant", () => {
    // F16 — java.time.Instant crashes on Android API < 26 without core
    // library desugaring, which our expo-build-properties minSdk
    // deliberately does not pin below (see app.config.js). SimpleDateFormat
    // is boring, universally available, and thread-safe when constructed
    // per call. `.now()` calls have to be gone.
    expect(monitorSource).not.toContain("java.time.Instant");
    expect(monitorSource).not.toMatch(/Instant\.now\(\)/);
    expect(monitorSource).toContain("SimpleDateFormat");
  });

  it("callDetect self-disarms on GOTOTRACK_DISABLED 503", () => {
    // L2 — the server kill-switch surfaces as a 503 with body
    // `{ code: "GOTOTRACK_DISABLED" }`. The client must clear its
    // background-prompts flag and stopSelf on that response so a
    // paused server doesn't leave a poll loop draining battery.
    expect(monitorSource).toContain("GOTOTRACK_DISABLED");
    expect(monitorSource).toContain("setBackgroundPromptsEnabled(false)");
    // A 401/403 must also stopSelf (F5 partial — token invalidated).
    expect(monitorSource).toMatch(/code == 401|responseCode == 401/);
  });

  it("prompt swipe registers as a dismissal (delete intent)", () => {
    // F4 — without setDeleteIntent, a user swiping the prompt away in
    // the tray never resets the local dismiss cache, so the same match
    // could re-fire the next poll cycle. Tie swipe to the same dismiss
    // pipeline as the "Dismiss" action.
    expect(monitorSource).toContain(".setDeleteIntent(");
  });

  it("uses direct PendingIntent.getActivity and setContentIntent to prevent BAL trampoline blocking (#2379)", () => {
    // #2379 — Accept action cannot route through a BroadcastReceiver trampoline
    // because Android 12+ / 16 blocks background activity starts (BAL_BLOCK).
    // It must use PendingIntent.getActivity directly and wire setContentIntent.
    expect(monitorSource).toContain("PendingIntent.getActivity(");
    expect(monitorSource).toContain(".setContentIntent(acceptPending)");
    expect(monitorSource).toContain("FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP");
    // No broadcast trampoline remains: the old action -> receiver ->
    // startActivity path BAL-blocks on Android 16, so the receiver action
    // must be gone from the monitor.
    expect(monitorSource).not.toContain("ACTION_ACCEPT");
    // The deeplink stays scoped to our own package — `packageName` in this
    // scope is the *merchant* package, so the scoping must read the app
    // package explicitly.
    expect(monitorSource).toContain("setPackage(this@GototrackMonitorService.packageName)");
  });
});

describe("GoGoTrack monitor service hardening", () => {
  function functionBody(source: string, signature: string): string {
    const start = source.indexOf(signature);
    expect(start, `${signature} is missing`).toBeGreaterThanOrEqual(0);
    const open = source.indexOf("{", start);
    let depth = 0;
    for (let index = open; index < source.length; index += 1) {
      if (source[index] === "{") depth += 1;
      if (source[index] === "}") depth -= 1;
      if (depth === 0) return source.slice(open, index + 1);
    }
    throw new Error(`${signature} has no closing brace`);
  }

  it("makes every PendingIntent immutable on every supported API level", () => {
    const body = functionBody(monitorSource, "private fun pendingIntentFlags(");
    expect(body).toContain("PendingIntent.FLAG_IMMUTABLE");
    // minSdk 24 already has FLAG_IMMUTABLE (API 23); no version branch.
    expect(body).not.toContain("Build.VERSION");
    const pendingIntentCalls =
      monitorSource.match(/PendingIntent\.get(Activity|Broadcast)\(/g) ?? [];
    expect(pendingIntentCalls).toHaveLength(3);
    expect(monitorSource.match(/pendingIntentFlags\(/g) ?? []).toHaveLength(
      pendingIntentCalls.length + 1,
    );
  });

  it("makes the accept PendingIntent single-use", () => {
    const body = functionBody(monitorSource, "private fun pendingIntentFlags(");
    expect(body).toContain("PendingIntent.FLAG_ONE_SHOT");
    expect(monitorSource).toMatch(
      /val acceptPending =\s*PendingIntent\.getActivity\([^)]*pendingIntentFlags\(oneShot = true\)/,
    );
    expect(monitorSource.match(/oneShot = true/g) ?? []).toHaveLength(1);
  });

  it("stops the foreground service when Usage Access is revoked", () => {
    const body = functionBody(monitorSource, "private fun pollOnce(");
    expect(body).toMatch(
      /if \(!GototrackUsageAccess\.hasUsageAccess\(this\)\) \{\s*stopSelf\(\)\s*return\s*\}/,
    );
  });

  // #2556 device run: skipping GoGoCash's own foreground events made the
  // lookup return the previous app (Shopee, used within the 120 s lookback)
  // while the member was inside GoGoCash. The monitor then prompted "Activate
  // cashback for Shopee" over its own app and spent the 5-minute cooldown, so
  // the real Shopee visit that followed got no prompt.
  it("treats GoGoCash itself in front as foreground, so it never prompts over its own app", () => {
    const lookup = functionBody(
      monitorSource,
      "private fun currentForegroundPackage(",
    );
    // The only condition is the event type: any package filter re-opens it.
    expect(lookup).toMatch(
      /if \(GototrackUsageAccess\.isForegroundEvent\(event\.eventType\)\) \{\s*latestPackage = event\.packageName\s*\}/,
    );
    expect(lookup).not.toMatch(/packageName\s*!=/);

    const poll = functionBody(monitorSource, "private fun pollOnce(");
    expect(poll).toMatch(
      /if \(packageName == applicationContext\.packageName\) \{\s*return\s*\}/,
    );
  });

  it("keeps the in-app detector skipping its own package: it asks what was used just before", () => {
    const lookup = functionBody(
      detectorModuleSource,
      "private fun currentForegroundPackage(",
    );
    expect(lookup).toMatch(/event\.packageName\s*!=\s*context\.packageName/);
  });
});

describe("GototrackPromptPreferences contract", () => {
  it("stores dismissal as a merchant-scoped JSON map with 24h TTL", () => {
    // F4 — dismissals expire after 24h so a user who swiped away one
    // detection isn't muted forever for that merchant. Storing a bare
    // bool would either mute forever (wrong) or forget instantly (also
    // wrong); the JSON map keyed by merchantId with a `dismissUntil`
    // timestamp gives us per-merchant expiry.
    expect(promptPrefsSource).toContain("dismissUntil");
    expect(promptPrefsSource).toContain("isDismissed");
    expect(promptPrefsSource).toMatch(/24[_ ]?\*[_ ]?60[_ ]?\*[_ ]?60[_ ]?\*[_ ]?1000|24L\s*\*\s*60L\s*\*\s*60L\s*\*\s*1000L|86_?400_?000/);
    expect(promptPrefsSource).toMatch(/JSONObject|Json/);
  });
});

describe("GototrackPromptReceiver contract", () => {
  it("handles swipe (delete intent) with the same dismiss pipeline", () => {
    // F4 — the receiver has an ACTION_SWIPE (or reuses ACTION_DISMISS)
    // hooked to setDeleteIntent so both explicit tap-Dismiss and swipe
    // land on the same "mark as dismissed" branch.
    expect(promptReceiverSource).toMatch(/ACTION_DISMISS|ACTION_SWIPE/);
    expect(promptReceiverSource).toContain("markMerchantDismissed");
  });

  it("has no accept trampoline left: nothing sends it and it cannot start activities", () => {
    expect(promptReceiverSource).not.toContain("ACTION_ACCEPT");
    expect(promptReceiverSource).not.toContain("EXTRA_DEEPLINK");
    expect(promptReceiverSource).not.toContain("startActivity(");
  });
});

describe("GototrackDetectorModule contract", () => {
  it("exposes notification permission APIs via NotificationManagerCompat", () => {
    // F3 — the JS side needs a way to (a) check whether Android
    // notifications are enabled and (b) request the runtime permission
    // on 13+. Use NotificationManagerCompat.areNotificationsEnabled so
    // the check covers both channel-level and app-level suppression.
    expect(detectorModuleSource).toContain("hasNotificationPermission");
    expect(detectorModuleSource).toContain("requestNotificationPermission");
    expect(detectorModuleSource).toContain(
      "NotificationManagerCompat.from",
    );
    // No expo-notifications — the mandate is native APIs only.
    expect(detectorModuleSource).not.toContain("expo-notifications");
  });

  it("routes every settings screen launch through an ActivityNotFoundException guard", () => {
    const helper = "private fun startSettingsActivity(";
    expect(detectorModuleSource).toContain(helper);
    expect(detectorModuleSource).toContain("catch (_: ActivityNotFoundException)");
    expect(detectorModuleSource).toContain(
      "Settings.ACTION_APPLICATION_DETAILS_SETTINGS",
    );
    // Only the guarded helper touches startActivity directly.
    const helperStart = detectorModuleSource.indexOf(helper);
    const outsideHelper =
      detectorModuleSource.slice(0, helperStart) +
      detectorModuleSource.slice(
        detectorModuleSource.indexOf("\n  }\n", helperStart),
      );
    expect(outsideHelper).not.toContain(".startActivity(");
    expect(detectorModuleSource.match(/startSettingsActivity\(/g) ?? []).toHaveLength(4);
  });

  it("exposes prompt dismissal for the activate route (#2379)", () => {
    // Accept/body taps open /gototrack/activate directly now, and action
    // taps don't auto-cancel — so the route clears the prompt on arrival
    // through this bridge instead of leaving a served prompt posted.
    expect(detectorModuleSource).toContain("dismissPromptNotification");
    expect(detectorModuleSource).toContain("NotificationManagerCompat.from");
    expect(detectorModuleSource).toContain(".cancel(");
    expect(detectorModuleSource).toContain(
      "GototrackMonitorService.NOTIFICATION_ID_PROMPT",
    );
  });
});
