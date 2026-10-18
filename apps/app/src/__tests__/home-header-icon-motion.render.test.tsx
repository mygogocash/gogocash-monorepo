import { createElement } from "react";
import { act, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The Home bank header's icons answer a tap (owner ask, 2026-10-18: "add
 * animation for icon when click"). The bell rings as it is pressed and still
 * opens the updates feed; the day/night button's sun or moon spins in after a
 * switch, never on the first draw. The render suite runs Reanimated through a
 * stub (vitest.render.config.ts), so these assert wiring and structure, not
 * animation frames.
 */

const nav = vi.hoisted(() => ({ push: vi.fn() }));
const feel = vi.hoisted(() => ({ play: vi.fn() }));
const motionProbe = vi.hoisted(() => ({ ring: vi.fn(), spins: [] as boolean[] }));

vi.mock("expo-router", () => ({
  useRouter: () => ({ back: vi.fn(), navigate: vi.fn(), push: nav.push, replace: vi.fn() }),
}));
vi.mock("@mobile/chat/campaignUpdatesResource", () => ({
  useCampaignUpdatesFeed: () => ({ state: { kind: "off" } }),
}));
vi.mock("@mobile/screens/home/HomeV2ProfileButton", () => ({
  HomeV2ProfileButton: () => null,
}));
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic: feel.play }));
// The icon stub draws every icon as the same bare View; name the three here.
vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const { View } = await vi.importActual<typeof import("react-native")>("react-native");
  const probe = (testID: string) => () => createElement(View as never, { testID });
  return { ...actual, Bell: probe("icon-bell"), Moon: probe("icon-moon"), Sun: probe("icon-sun") };
});
// The real motion, with a record of each ring and of the spin each icon mounts with.
vi.mock("@mobile/design/guide/GuideMotion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/design/guide/GuideMotion")>();
  return {
    ...actual,
    GuideSpinIn: (props: Parameters<typeof actual.GuideSpinIn>[0]) => {
      motionProbe.spins.push(props.spin);
      return createElement(actual.GuideSpinIn, props);
    },
    useGuideRing: () => {
      const real = actual.useGuideRing();
      return {
        ...real,
        ring: () => {
          motionProbe.ring();
          real.ring();
        },
      };
    },
  };
});

import { GUIDE_RING_SWING } from "@mobile/design/guide/GuideMotion";
import { HOME_BANK_UPDATES_HREF, HomeBankHeaderTop } from "@mobile/screens/home/HomeBankHeaderTop";
import { writeStoredThemePreference } from "@mobile/theme/themePreferenceStorage";

/**
 * A mouse event react-native-web's responder system will track (as the
 * floating widget's drag test): happy-dom leaves `pageX`/`pageY` at 0.
 */
function pointer(type: "mouseDown" | "mouseUp", element: Element) {
  const event = createEvent[type](element, { button: 0, buttons: type === "mouseUp" ? 0 : 1, clientX: 10, clientY: 10 });
  Object.defineProperty(event, "pageX", { value: 10 });
  Object.defineProperty(event, "pageY", { value: 10 });
  fireEvent(element, event);
}

/** A full tap: press in, let go, then the click react-native-web turns into onPress. */
function tap(element: Element) {
  act(() => pointer("mouseDown", element));
  act(() => pointer("mouseUp", element));
  act(() => fireEvent.click(element));
}

beforeEach(() => {
  nav.push.mockClear();
  feel.play.mockClear();
  motionProbe.ring.mockClear();
  motionProbe.spins.length = 0;
  // The theme persists to storage and a cookie on web; start every test in day mode.
  void writeStoredThemePreference("light");
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Home bank header icon motion (owner, 2026-10-18)", () => {
  it("bell > given the header is drawn > then the bell icon sits inside the ringing wrapper on the Notifications button", () => {
    render(createElement(HomeBankHeaderTop, {}));
    const button = screen.getByLabelText("Notifications");
    const wrapper = screen.getByTestId("home-bank-bell");
    expect(button.contains(wrapper)).toBe(true);
    expect(wrapper.contains(screen.getByTestId("icon-bell"))).toBe(true);
  });

  it("bell > given a press > then the bell rings as the finger lands and the tap still opens the updates feed", () => {
    vi.useFakeTimers();
    render(createElement(HomeBankHeaderTop, {}));
    const button = screen.getByLabelText("Notifications");

    act(() => pointer("mouseDown", button));
    // react-native-web holds onPressIn back 50 ms (its default press delay).
    act(() => {
      vi.advanceTimersByTime(60);
    });
    // Rings on the press itself, while the finger is still down and before the page slides in.
    expect(motionProbe.ring).toHaveBeenCalledTimes(1);
    expect(nav.push).not.toHaveBeenCalled();

    act(() => pointer("mouseUp", button));
    act(() => fireEvent.click(button));
    expect(nav.push).toHaveBeenCalledWith(HOME_BANK_UPDATES_HREF);
    expect(HOME_BANK_UPDATES_HREF).toBe("/wallet/updates");
    // The ring leaves the bell where it was, inside its wrapper.
    expect(screen.getByTestId("home-bank-bell").contains(screen.getByTestId("icon-bell"))).toBe(true);
  });

  it("theme button > given the first draw > then the sun is shown and does not spin", () => {
    render(createElement(HomeBankHeaderTop, {}));
    const button = screen.getByLabelText("Switch to night mode");
    const icon = screen.getByTestId("home-bank-theme-icon");
    expect(button.contains(icon)).toBe(true);
    expect(icon.contains(screen.getByTestId("icon-sun"))).toBe(true);
    expect(motionProbe.spins.length).toBeGreaterThan(0);
    expect(motionProbe.spins.every((spin) => !spin)).toBe(true);
    expect(feel.play).not.toHaveBeenCalled();
  });

  it("theme button > given a tap in day mode > then a toggle haptic plays, the app turns to night and the moon spins in on a fresh icon", () => {
    render(createElement(HomeBankHeaderTop, {}));
    const sunIcon = screen.getByTestId("home-bank-theme-icon");
    motionProbe.spins.length = 0;

    tap(screen.getByLabelText("Switch to night mode"));

    expect(feel.play).toHaveBeenCalledTimes(1);
    expect(feel.play).toHaveBeenCalledWith("toggle");
    expect(screen.getByLabelText("Switch to day mode")).toBeTruthy();
    expect(screen.queryByLabelText("Switch to night mode")).toBeNull();
    const moonIcon = screen.getByTestId("home-bank-theme-icon");
    // Keyed by the icon: the switch remounts the wrapper rather than reusing it.
    expect(moonIcon).not.toBe(sunIcon);
    expect(moonIcon.contains(screen.getByTestId("icon-moon"))).toBe(true);
    expect(screen.queryByTestId("icon-sun")).toBeNull();
    expect(motionProbe.spins.at(-1)).toBe(true);
    // The theme button is no bell.
    expect(motionProbe.ring).not.toHaveBeenCalled();
    expect(nav.push).not.toHaveBeenCalled();
  });

  it("theme button > given a second tap in night mode > then it turns back to day and the sun spins in", () => {
    render(createElement(HomeBankHeaderTop, {}));
    tap(screen.getByLabelText("Switch to night mode"));
    tap(screen.getByLabelText("Switch to day mode"));

    expect(feel.play).toHaveBeenCalledTimes(2);
    expect(feel.play).toHaveBeenNthCalledWith(2, "toggle");
    expect(screen.getByLabelText("Switch to night mode")).toBeTruthy();
    const icon = screen.getByTestId("home-bank-theme-icon");
    expect(icon.contains(screen.getByTestId("icon-sun"))).toBe(true);
    expect(motionProbe.spins.at(-1)).toBe(true);
  });
});

describe("bell ring swing (GUIDE_RING_SWING)", () => {
  it("swing > given the ring ends > then the bell comes to rest at 0 degrees", () => {
    expect(GUIDE_RING_SWING.at(-1)).toBe(0);
  });

  it("swing > given each step > then it goes back past centre and gets smaller every time", () => {
    const sizes = GUIDE_RING_SWING.map((deg) => Math.abs(deg));
    for (let i = 1; i < sizes.length; i += 1) {
      expect(sizes[i]).toBeLessThan(sizes[i - 1]);
    }
    // Out one way, then the other: every swing before rest flips direction.
    const swings = GUIDE_RING_SWING.slice(0, -1);
    for (let i = 1; i < swings.length; i += 1) {
      expect(Math.sign(swings[i])).toBe(-Math.sign(swings[i - 1]));
    }
  });
});
