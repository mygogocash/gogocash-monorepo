import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const eas = JSON.parse(
  readFileSync(path.resolve(__dirname, "../../eas.json"), "utf8"),
) as {
  build: Record<string, { channel?: string; env?: Record<string, string> }>;
};

describe("admin-native EAS build profiles", () => {
  it("has NO production profile", () => {
    // Deliberate. This app can credit wallets and change withdrawal fees, and
    // its sign-in endpoint has not had a security review (see
    // knowledge/delivery/admin-native-session-review.md). A production profile
    // sitting ready is an invitation to run it.
    expect(Object.keys(eas.build).sort()).toEqual(["development", "preview"]);
  });

  it("never points a build at the production API", () => {
    for (const [name, profile] of Object.entries(eas.build)) {
      expect(profile.env?.EXPO_PUBLIC_API_URL, name).not.toBe(
        "https://api.gogocash.co",
      );
    }
  });

  it("does not carry the customer app's EAS project id", () => {
    // apps/app's id is for a different application. Copying it would push
    // admin builds into the customer app's project and channel namespace.
    const ids = Object.values(eas.build).map(
      (p) => p.env?.EXPO_PUBLIC_EAS_PROJECT_ID,
    );
    expect(ids.every((id) => id === undefined)).toBe(true);
  });

  it("does not enable the native session flag from a build profile", () => {
    // EXPO_PUBLIC_ADMIN_NATIVE_ENABLED and the API's
    // ADMIN_NATIVE_SESSION_ENABLED are the two halves of the kill switch.
    // Baking either into a build profile removes the ability to throw it
    // without a rebuild.
    for (const [name, profile] of Object.entries(eas.build)) {
      expect(
        profile.env?.EXPO_PUBLIC_ADMIN_NATIVE_ENABLED,
        name,
      ).toBeUndefined();
    }
  });

  it("keeps preview on the staging channel", () => {
    expect(eas.build.preview?.channel).toBe("staging");
    expect(eas.build.preview?.env?.EXPO_PUBLIC_API_URL).toBe(
      "https://api-staging.gogocash.co",
    );
  });
});
