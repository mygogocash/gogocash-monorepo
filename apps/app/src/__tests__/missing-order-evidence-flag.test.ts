import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isMissingOrderEvidenceUploadEnabled,
  resolveMissingOrderEvidenceUploadEnabled,
} from "@mobile/config/featureFlags";

// #1861 slice 2 — EXPO_PUBLIC_MISSING_ORDER_EVIDENCE, the client half of the
// evidence-upload flag pair. INVERTED from the file's default-on contract on
// purpose (the GoLink coming-soon precedent): a member-facing upload surface
// must never appear because a Dockerfile ARG was omitted, so only the literal
// "1" opens it. The platform is INJECTED (the GoGoTrack precedent) so the
// web-only decision is assertable per platform: the native picker is a separate
// store-build slice, and a native build with the env var set must stay dark.

describe("resolveMissingOrderEvidenceUploadEnabled", () => {
  it.each([undefined, "", "0", "true", "yes", "on"])(
    "given %j on web > then OFF (only the literal '1' enables)",
    (value) => {
      expect(resolveMissingOrderEvidenceUploadEnabled(value, "web")).toBe(
        false,
      );
    },
  );

  it('given the literal "1" on web > then ON', () => {
    expect(resolveMissingOrderEvidenceUploadEnabled("1", "web")).toBe(true);
  });

  it.each(["ios", "android"])(
    'given the literal "1" on %s > then still OFF (native picker is a separate store-build slice)',
    (platformOS) => {
      expect(resolveMissingOrderEvidenceUploadEnabled("1", platformOS)).toBe(
        false,
      );
    },
  );
});

describe("isMissingOrderEvidenceUploadEnabled", () => {
  // This suite aliases react-native -> react-native-web, so Platform.OS is
  // "web" here and the env var alone decides. The per-platform matrix above is
  // the native evidence.
  afterEach(() => vi.unstubAllEnvs());

  it("given nothing set > then OFF by default (an omitted build ARG cannot open the surface)", () => {
    delete process.env.EXPO_PUBLIC_MISSING_ORDER_EVIDENCE;
    expect(isMissingOrderEvidenceUploadEnabled()).toBe(false);
  });

  it('given the literal "1" > then ON in the web harness', () => {
    vi.stubEnv("EXPO_PUBLIC_MISSING_ORDER_EVIDENCE", "1");
    expect(isMissingOrderEvidenceUploadEnabled()).toBe(true);
  });

  it('given a non-"1" value > then OFF', () => {
    vi.stubEnv("EXPO_PUBLIC_MISSING_ORDER_EVIDENCE", "true");
    expect(isMissingOrderEvidenceUploadEnabled()).toBe(false);
  });
});
