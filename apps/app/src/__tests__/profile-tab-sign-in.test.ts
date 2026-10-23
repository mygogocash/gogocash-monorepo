import { afterEach, describe, expect, it, vi } from "vitest";

const platformState = { OS: "ios" as "android" | "ios" | "web" };
vi.mock("react-native", () => ({
  get Platform() {
    return { OS: platformState.OS };
  },
}));

const { profileTabSignsInInPlace } = await import("@mobile/navigation/profileTabSignIn");

describe("profileTabSignsInInPlace", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    platformState.OS = "ios";
  });

  it("given the app with the new sign-in design > then the Profile tab signs in in place", () => {
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "guideSignIn");
    for (const os of ["ios", "android"] as const) {
      platformState.OS = os;
      expect(profileTabSignsInInPlace()).toBe(true);
    }
  });

  it("given the web or the old design > then /profile keeps redirecting to /login", () => {
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "guideSignIn");
    platformState.OS = "web";
    expect(profileTabSignsInInPlace()).toBe(false);
    vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "none");
    platformState.OS = "ios";
    expect(profileTabSignsInInPlace()).toBe(false);
  });
});
