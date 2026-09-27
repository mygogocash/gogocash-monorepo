import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { resolveGoGoPassUpsellEnabled } from "@mobile/config/featureFlags";

/*
 * Brief section 9: EXPO_PUBLIC_ENABLE_GOGOPASS_UPSELL gates the withdrawal-fee
 * and Quest-award GoGoPass moments. It is new and unlaunched, so it fails
 * CLOSED: only the literal "1" turns it on, an omitted Docker ARG or EAS env
 * leaves it off, and every build profile pins "0" explicitly as well.
 */

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const FLAG = "EXPO_PUBLIC_ENABLE_GOGOPASS_UPSELL";

describe("resolveGoGoPassUpsellEnabled", () => {
  it("is on only for the literal '1'", () => {
    expect(resolveGoGoPassUpsellEnabled("1")).toBe(true);
  });

  it.each([undefined, "", "0", "true", "yes", "on", " 1", "1 "])(
    "is off for %j",
    (value) => {
      expect(resolveGoGoPassUpsellEnabled(value)).toBe(false);
    },
  );
});

describe(`${FLAG} build pins`, () => {
  it("pins '0' on every base EAS profile and no profile turns it on", () => {
    const eas = JSON.parse(fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8")) as {
      build: Record<string, { extends?: string; env?: Record<string, string> }>;
    };
    for (const [name, profile] of Object.entries(eas.build)) {
      const value = profile.env?.[FLAG];
      if (profile.extends) {
        // Extending profiles inherit the base pin; none may flip it on.
        expect({ name, value }).not.toEqual({ name, value: "1" });
      } else {
        expect({ name, value }).toEqual({ name, value: "0" });
      }
    }
  });

  it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
    "%s declares ARG=0 and forwards it to the export",
    (file) => {
      const docker = fs.readFileSync(path.join(mobileRoot, file), "utf8");
      expect(docker).toMatch(new RegExp(`^ARG ${FLAG}=0$`, "m"));
      expect(docker).toMatch(new RegExp(`^\\s+${FLAG}=\\$${FLAG} \\\\$`, "m"));
    },
  );

  it("is documented as fail-closed in .env.example", () => {
    const example = fs.readFileSync(path.join(mobileRoot, ".env.example"), "utf8");
    expect(example).toMatch(new RegExp(`^# ${FLAG}=1$`, "m"));
  });
});
