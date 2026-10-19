import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Plain CJS config plugin — imported directly so the rewrite is testable without a prebuild.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("../../plugins/withFirebaseConfigureIos.js");

// The Expo 58 template AppDelegate after @react-native-firebase/app ran: it added
// the import but found no insertion point, because React Native now starts in
// SceneDelegate (no `factory.startReactNative(` here).
const EXPO_58_APP_DELEGATE = `internal import Expo
import FirebaseCore
import React

@main
class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {
  public override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let delegate = ReactNativeDelegate()
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}
`;

describe("FirebaseApp.configure() on the Expo 58 AppDelegate", () => {
  it("given the vendor plugin skipped it > then it is called before the app delegate returns", () => {
    const patched = plugin.addFirebaseConfigure(EXPO_58_APP_DELEGATE, "swift");

    expect(patched).toMatch(
      /\n {4}FirebaseApp\.configure\(\)\n\/\/ @generated end firebase-configure\n {4}return super\.application\(application, didFinishLaunchingWithOptions: launchOptions\)/,
    );
    expect(patched.match(/import FirebaseCore/g)).toHaveLength(1);
    // A second prebuild changes nothing.
    expect(plugin.addFirebaseConfigure(patched, "swift")).toBe(patched);
  });

  it("given an AppDelegate without the import > then it adds it once", () => {
    const patched = plugin.addFirebaseConfigure(EXPO_58_APP_DELEGATE.replace("import FirebaseCore\n", ""), "swift");
    expect(patched.match(/import FirebaseCore/g)).toHaveLength(1);
    expect(patched).toContain("FirebaseApp.configure()");
  });

  it("given the vendor plugin already inserted it (older template) > then it leaves the file alone", () => {
    const already = EXPO_58_APP_DELEGATE.replace(
      "    let delegate",
      "    FirebaseApp.configure()\n    let delegate",
    );
    expect(plugin.addFirebaseConfigure(already, "swift")).toBe(already);
  });

  it("given the app config > then it rides with the Firebase file, never without it", () => {
    // FirebaseApp.configure() throws at launch when GoogleService-Info.plist is absent.
    const config = readFileSync(join(__dirname, "../../app.config.js"), "utf8");
    const block = config.slice(config.indexOf("...(nativeFirebaseEnabled"), config.indexOf(": []),", config.indexOf("...(nativeFirebaseEnabled")));
    expect(block).toContain('"@react-native-firebase/app"');
    expect(block).toContain('"./plugins/withFirebaseConfigureIos"');
  });
});
