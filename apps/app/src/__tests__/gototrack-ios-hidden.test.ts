import { afterEach, describe, expect, it, vi } from "vitest";

// The gate reads Platform.OS at call time. The render/node harness aliases
// react-native -> react-native-web (Platform.OS === "web"), so the only way to
// exercise the iOS decision is to mock the module the gate imports.
const platformMock = { OS: "web" as string };
vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
  return { ...actual, Platform: platformMock };
});

const { filterHiddenProfileMenuItems, isGoGoTrackEnabled } = await import(
  "@mobile/config/featureFlags"
);

const MENU = [
  { href: "/wallet" },
  { href: "/gototrack" },
  { href: "/settings" },
] as const;

afterEach(() => {
  platformMock.OS = "web";
  vi.unstubAllEnvs();
});

describe("GoGoTrack is hidden on iOS until DeviceActivity is approved", () => {
  it("gate > given ios > then the surface is off even with the build flag explicitly on", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOTOTRACK", "1");
    platformMock.OS = "ios";

    expect(isGoGoTrackEnabled()).toBe(false);
  });

  it("profile menu > given ios > then the GoGoTrack entry is removed", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOTOTRACK", "1");
    platformMock.OS = "ios";

    const hrefs = filterHiddenProfileMenuItems(MENU).map((item) => item.href);

    expect(hrefs).not.toContain("/gototrack");
    // Hiding one surface must not disturb its neighbours.
    expect(hrefs).toEqual(["/wallet", "/settings"]);
  });

  it("profile menu > given android > then the GoGoTrack entry survives", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOTOTRACK", "1");
    platformMock.OS = "android";

    const hrefs = filterHiddenProfileMenuItems(MENU).map((item) => item.href);

    expect(hrefs).toContain("/gototrack");
  });

  it("gate > given android > then the surface is still available off production", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOTOTRACK", "1");
    platformMock.OS = "android";

    expect(isGoGoTrackEnabled()).toBe(true);
  });
});
