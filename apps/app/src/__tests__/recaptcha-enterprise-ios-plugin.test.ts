import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Plain CJS config plugin — imported directly so the Podfile rewrite is testable without a prebuild.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("../../plugins/withRecaptchaEnterpriseIos.js");

const EXPO_58_PODFILE = `$RNFirebaseDisableSPM = true

target 'GoGoCash' do
  use_expo_modules!

  config = use_native_modules!(config_command)
end

target "ExpoWidgetsTarget" do
    use_expo_modules_widgets!
end
`;

describe("reCAPTCHA Enterprise for iOS phone sign-in", () => {
  it("given the Expo 58 Podfile > then the SDK pod joins the app target only, once", () => {
    // Without it Firebase iOS fails phone sign-in with
    // "[auth/unknown] The reCAPTCHA SDK is not linked to your app".
    const patched = plugin.addRecaptchaEnterprisePod(EXPO_58_PODFILE);

    const appTarget = patched.slice(patched.indexOf("target 'GoGoCash'"), patched.indexOf('target "ExpoWidgetsTarget"'));
    expect(appTarget).toContain("pod 'RecaptchaEnterprise', '~> 18.9'");
    expect(patched.match(/pod 'RecaptchaEnterprise'/g)).toHaveLength(1);
    expect(plugin.addRecaptchaEnterprisePod(patched)).toBe(patched);
  });

  it("given an older pin > then it is normalised rather than duplicated", () => {
    const older = EXPO_58_PODFILE.replace("  use_expo_modules!", "  use_expo_modules!\n  pod 'RecaptchaEnterprise', '18.7.0'");
    const patched = plugin.addRecaptchaEnterprisePod(older);
    expect(patched.match(/pod 'RecaptchaEnterprise'/g)).toHaveLength(1);
    expect(patched).toContain("pod 'RecaptchaEnterprise', '~> 18.9'");
  });

  it("given a Podfile without the app target > then prebuild stops", () => {
    expect(() => plugin.addRecaptchaEnterprisePod("platform :ios, '15.1'\n")).toThrow(/could not find/);
  });

  it("given the app config > then it rides with the native Firebase plugins", () => {
    const config = readFileSync(join(__dirname, "../../app.config.js"), "utf8");
    const block = config.slice(config.indexOf("...(nativeFirebaseEnabled"), config.indexOf(": []),", config.indexOf("...(nativeFirebaseEnabled")));
    expect(block).toContain('"./plugins/withRecaptchaEnterpriseIos"');
  });
});
