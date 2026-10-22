---
name: gogocash-ios-build
description: >
  Build and run the GoGoCash customer app (apps/app) on the iOS Simulator on a
  Mac. Use whenever the task is to launch, preview, smoke-test, or debug the
  mobile app in the simulator, or when an `expo run:ios`, CocoaPods,
  code-signing, or Metro failure comes up while doing so, or when the
  simulator freezes or Simulator.app is missing. Encodes the one command
  chain that works, the eight failures baked into it, and the host-memory
  recovery steps.
---

# Run GoGoCash on the iOS Simulator

The customer app is an Expo (managed-workflow) React Native app in `apps/app`
(slug `gogocash-mobile`). Getting it onto the simulator hits eight separate
walls; this is the sequence that clears all of them. Verified twice: an iPhone 17
Pro simulator (Expo CLI 57.0.12, CocoaPods 1.17.0, Ruby 4.0.6), and again
2026-09-13 from a **fresh git worktree** on an iPhone 17 Pro Max (Expo CLI
57.0.21, Xcode 26.6, CocoaPods 1.17.0, Ruby 3.4.7) — that second run is where
walls #7 and #8 surfaced, because a fresh worktree starts with no `ios/` at all.
On 2026-10-21 the reuse path below was verified on Xcode 27.1 with the iOS 27.0
runtime (iPhone 17 simulator) on an 8 GB Mac, which is where the host-memory and
DeviceHub notes come from.

## Fast path: reuse an existing build

The native build only changes when native dependencies or `app.config.js`
change; JS always comes from Metro. If a `.app` already exists in DerivedData
and `ios/` is in place with the entitlements stripped, skip the build entirely:

```bash
APP=$(ls -d ~/Library/Developer/Xcode/DerivedData/GoGoCash-*/Build/Products/Debug-iphonesimulator/GoGoCash.app)
xcrun simctl list devices available | grep -i iphone   # names differ per Mac
xcrun simctl boot <sim-udid>
xcrun simctl install <sim-udid> "$APP"
curl -s localhost:8081/status            # reuse a running Metro if it says packager-status:running
xcrun simctl openurl <sim-udid> "exp+gogocash-mobile://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081"
```

Compare the `.app` timestamp with `git log` for the native inputs if unsure. If
`openurl` times out, use `xcrun simctl launch <sim-udid> co.gogocash.app`
instead: the dev client reconnects to the last Metro URL on its own.

## The recipe

Run from **`apps/app`** — the working directory matters (wall #5):

```bash
xcrun simctl boot <sim-udid>            # panel/attach only works on a booted device
cd apps/app
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 SENTRY_DISABLE_AUTO_UPLOAD=true
# Wall #8 — keep these three set for BOTH pod install and the build.
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
export SDKROOT="$(xcrun --sdk macosx --show-sdk-path)"
export PATH="$DEVELOPER_DIR/Toolchains/XcodeDefault.xctoolchain/usr/bin:$PATH"

# First run in a fresh checkout or git worktree only — `ios/` is gitignored, so a
# new worktree has zero native state and `--no-install` will NOT create Pods (#7).
npx expo prebuild -p ios --no-install
/usr/libexec/PlistBuddy -c "Delete :com.apple.developer.applesignin" \
  ios/GoGoCash/GoGoCash.entitlements                                  # wall #2
/usr/libexec/PlistBuddy -c "Delete :com.apple.developer.associated-domains" \
  ios/GoGoCash/GoGoCash.entitlements                                  # wall #2
(cd ios && pod install)                                               # wall #7

npx expo run:ios -d "iPhone 17 Pro" --no-install   # builds + installs, then CRASHES (harmless)
npx expo start --port 8081              # Metro standalone, because of that crash
```

`expo run:ios` prints `** BUILD FAILED **` and still **exits 0**; so does a
`pod install` that dies in a script phase. Never trust the exit code here —
check for `** BUILD SUCCEEDED **` and for an actual `.app` under
`~/Library/Developer/Xcode/DerivedData/GoGoCash-*/Build/Products/Debug-iphonesimulator/`.

Then open the dev-client deep link and tap **Open** on the iOS dialog:

```
exp+gogocash-mobile://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081
```

Check which API the app talks to before starting anything:
`grep ^EXPO_PUBLIC_API_URL= apps/app/.env.local`. If it points at
`localhost:8080`, also start the local API (dev-server name `api`, port 8080);
the app shows offline cards without it. If it points at
`https://api-preview.gogocash.co`, no local API is needed.

## Why each flag is there — every one is a real wall

1. **`LANG`/`LC_ALL`** — CocoaPods 1.17.0 on Ruby 4.0.6 dies with `Unicode
   Normalization not appropriate for ASCII-8BIT` when the locale is unset.
2. **Entitlements must be stripped for the simulator.** `app.config.js` sets
   `usesAppleSignIn: true` and `associatedDomains`, which compile to the
   `com.apple.developer.applesignin` and `associated-domains` entitlements.
   `expo run:ios` then demands a signing identity *even for a simulator build*,
   and this Mac has none. Fix: delete both keys from
   `apps/app/ios/GoGoCash/GoGoCash.entitlements` (PlistBuddy `Delete`). `ios/` is
   gitignored prebuild output, so this is **local-only, and any future
   `expo prebuild` regenerates the file and the error returns.** The error text
   says "physical iOS devices" — it is not about the device.
3. **`SENTRY_DISABLE_AUTO_UPLOAD=true`** — otherwise the Sentry build phase tries
   to upload source maps and dies on a missing org. Also kept in
   `apps/app/.env.local` so local builds stay side-effect-free.
4. **`--no-install`** — otherwise expo prompts "Install the updated
   dependencies?" (it wants to rewrite `package.json`) and dies non-interactively.
5. **cwd must be `apps/app`.** Launched from `apps/app/ios`, expo walks up to the
   monorepo root, mislabels the project `gogocashmonorepo`, and fails with a
   bogus "sandbox is not in sync with Podfile.lock" while the lockfiles are
   identical. Sanity signal: the run must print `env: load .env.local`.
6. **The final crash is expected.** After install, expo runs AppleScript to front
   Simulator.app; that doesn't run headless and kills the process *and* Metro.
   Build + install are already done — just start Metro standalone (above).

7. **`--no-install` skips `pod install`, not just the npm prompt.** On Expo CLI
   57.0.21 the flag suppresses CocoaPods too, so a checkout with no `ios/Pods`
   builds against nothing and dies with
   `ExpoWidgetsTarget/index.swift:3:17: error: Unable to resolve module
   dependency: 'ExpoWidgets'`. `ExpoWidgets` is a pod
   (`node_modules/expo-widgets/ios/ExpoWidgets.podspec`, `s.name = 'ExpoWidgets'`),
   and `app.config.js` sets `widgets: []` but the plugin still emits the
   `ExpoWidgetsTarget` Live Activity extension — so the pod is mandatory even
   with zero widgets configured. Run `pod install` explicitly after prebuild.
   This only bites on a **fresh checkout or git worktree**: `ios/` is gitignored,
   so nothing carries over and the original recipe's single `expo run:ios`
   silently assumed pods from an earlier build. Sanity signal: `ls ios/Pods | wc -l`
   should be ~40, and `xcodebuild` must run with `-workspace GoGoCash.xcworkspace`,
   never `-project GoGoCash.xcodeproj` — the project target does not link pods.

8. **Command Line Tools newer than Xcode breaks the pod build.** If
   `/Library/Developer/CommandLineTools/SDKs` carries a higher SDK than Xcode
   (observed: CLT `MacOSX27.0.sdk` vs Xcode 26.6 topping out at `MacOSX26.5.sdk`),
   `pod install` dies in a script phase with
   `ld: tapi error: malformed file ... libSystem.B.tbd: error: unknown architecture
   arm64e.x1-macos`. Cause: `expo-modules-jsi/apple/scripts/create-stub-xcframework.sh`
   pipes into **bare `clang`** — no `xcrun`, no `-isysroot` — so it resolves
   through `PATH` to `/usr/bin/clang` and picks the CLT SDK. A correct
   `xcode-select -p` does **not** protect you. Fix without touching the Xcode
   install (no password needed): export `SDKROOT`, which `clang` honours directly.
   Keep `SDKROOT`/`DEVELOPER_DIR`/`PATH` exported for the **`xcodebuild` run too**
   — the pod script phases re-execute during the build and the same failure
   returns at compile time otherwise.

**Both of these failures exit 0.** `expo run:ios` prints `** BUILD FAILED **`
and `pod install` prints `[!] ... linker command failed`, and each returns
success. Verify by artifact — a `.app` in DerivedData, `ios/Pods` populated —
never by exit code.

## Simulator gotchas

- `-d <sim-UDID>` is misclassified as a physical device by this CLI version — pass
  the **device name** (`"iPhone 17 Pro"`), not the UDID. Device names vary per
  Mac; list them with `xcrun simctl list devices available`.
- **Xcode 27.1 has no `Simulator.app`.** The device window is
  `/Applications/Xcode.app/Contents/Applications/DeviceHub.app` (bundle id
  `com.apple.dt.Devices`); `open -a Simulator` fails with "Unable to find
  application named 'Simulator'". Open DeviceHub so the human can see and tap
  the device.
- iOS may show an "Open in GoGoCash?" dialog on the deep link that must be tapped.
- On the first launch the dev client opens its developer menu over the app. It
  is not a hang: tap the **X** to dismiss it.
- Apple sign-in cannot work in this build (entitlement stripped) — use **mock
  sign-in** from `.env.local` to get in.

## Host memory: a frozen simulator is usually the Mac, not the app

The iOS 27.0 runtime runs 210-230 processes once booted, and its first boots
keep Siri, Reminders, Health, Fitness, Weather, and ad-privacy daemons busy for
several minutes. On an 8 GB Mac that already runs super.engineering and a few
Claude sessions, the host swaps until the simulator's SpringBoard stalls.

Symptoms: the simulator's status-bar clock stops advancing, `simctl openurl`
or `simctl launch` times out after 60s, and `ps` shows SpringBoard in state `U`.
The app process may disappear while the last frame stays on screen.

Check before booting and whenever it freezes:

```bash
top -l 1 -n 0 | grep -E "Load Avg|CPU usage|PhysMem"
sysctl vm.swapusage
top -l 1 -n 15 -o mem -stats pid,command,mem   # footprint, including swapped pages
```

`ps` RSS is misleading under heavy swap because swapped pages do not count;
use `top -o mem`. Fixes that worked, in order:

1. Kill leaking daemons. `sharingd` was observed at 7 GB and watchman at
   3.5 GB: `killall sharingd` (launchd respawns it; it interrupts any AirDrop
   or Handoff in progress) and `watchman shutdown-server`, then restart Metro.
   Ask the human first; these are their processes.
2. Close other Claude Code sessions. Closing a super.engineering tab can leave
   the `claude` process running; confirm with `ps` and terminate only with the
   human's go-ahead.
3. If SpringBoard is still stuck, `xcrun simctl shutdown <sim-udid>` and
   `boot` again, wait for the home screen, then run
   `xcrun simctl launch <sim-udid> co.gogocash.app`.

If it still will not stay responsive, fall back to the web build
(`npx expo start --web` from `apps/app`). It skips native modules (LINE SDK,
GoGoTrack native module, Apple sign-in) but is far lighter.

## Native dependency gotcha

`npx expo install <pkg>` run from `apps/app` delegates to npm, which walks to the
**monorepo root** and declares the dependency there — wrong workspace — and can
silently skip required companions (a missing `react-native-worklets` surfaces as
the pod error "Failed to validate worklets version"). Instead, declare native
deps by hand in `apps/app/package.json` using the exact pins from
`node_modules/expo/bundledNativeModules.json`, then `npm install` at the root. Do
**not** set `REACT_NATIVE_NODE_MODULES_DIR` to fix pod resolution — reanimated and
Sentry read it with incompatible meanings and it breaks RNSentry.
