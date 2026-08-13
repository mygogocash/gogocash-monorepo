import { describe, expect, it } from "vitest";

// Plain CJS config plugin, imported directly for Podfile mutation tests.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("../../plugins/withRNFirebaseDisableSPM.js");

const PODFILE = `require File.join(File.dirname(\`node --print "require.resolve('expo/package.json')"\`), "scripts/autolinking")

platform :ios, podfile_properties['ios.deploymentTarget'] || '16.4'

prepare_react_native_project!

target 'GoGoCash' do
  use_expo_modules!
end
`;

describe("react-native-firebase SPM linkage", () => {
  it("declares the CocoaPods-only global before the first target block", () => {
    const podfile = plugin.disableFirebaseSpm(PODFILE);
    const globalIndex = podfile.indexOf("$RNFirebaseDisableSPM = true");
    const targetIndex = podfile.indexOf("target 'GoGoCash' do");

    expect(globalIndex).toBeGreaterThanOrEqual(0);
    expect(globalIndex).toBeLessThan(targetIndex);
  });

  it("emits the literal true that firebase_spm.rb checks by value", () => {
    // rnfirebase_spm_disabled? compares the value, not defined?, so an emitted
    // `false` silently keeps SPM and reintroduces the static-linkage failure.
    expect(plugin.disableFirebaseSpm(PODFILE)).toMatch(
      /^\$RNFirebaseDisableSPM = true$/m,
    );
  });

  it("stays idempotent across repeated prebuilds", () => {
    const once = plugin.disableFirebaseSpm(PODFILE);
    const twice = plugin.disableFirebaseSpm(once);

    expect(twice.match(/\$RNFirebaseDisableSPM/g)).toHaveLength(1);
    expect(twice).toBe(once);
  });

  it("fails closed when no target block exists to precede", () => {
    // A silent no-op here would hand pod install back to SPM and fail the whole
    // iOS build minutes later, which is how 0.6.0 reached zero iOS binaries.
    expect(() => plugin.disableFirebaseSpm("platform :ios, '16.4'\n")).toThrow(
      /target block/i,
    );
  });
});
