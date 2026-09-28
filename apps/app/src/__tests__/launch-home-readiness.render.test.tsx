import {
  act,
  render as renderWithProviders,
  screen,
  waitFor,
} from "@testing-library/react";
import { Text, View } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shell = vi.hoisted(() => ({ variant: "legacy" as "legacy" | "v2" }));
vi.mock("@mobile/navigation/CustomerShellProvider", () => ({
  useCustomerShellVariant: () => shell.variant,
}));
vi.mock("@mobile/navigation/HostedBottomNav", () => ({
  HostedBottomNav: () => null,
}));

// Observe the entrance START, not its frames: the Reanimated double collapses
// every animation to its end value, so the call itself is the signal.
const reanimated = vi.hoisted(() => ({ entranceStarts: 0 }));
vi.mock("react-native-reanimated", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    withDelay: (_delay: number, animation: unknown) => {
      reanimated.entranceStarts += 1;
      return animation;
    },
  };
});

import {
  resetSessionEntrances,
  useSessionEntrance,
} from "@mobile/components/v2/useSessionEntrance";
import {
  claimLaunchOverlay,
  isLaunchDestinationReady,
  markLaunchRevealed,
  resetLaunchStoreForTests,
} from "@mobile/launch/launchStore";
import { CustomerMenuScreen } from "@mobile/navigation/CustomerMenuScreen";

const { render } = await vi.importActual<
  typeof import("@testing-library/react")
>("@testing-library/react");

beforeEach(() => {
  resetLaunchStoreForTests();
  resetSessionEntrances();
  shell.variant = "legacy";
});

afterEach(() => {
  resetLaunchStoreForTests();
});

function EntranceProbe() {
  const { firstPlay } = useSessionEntrance("launch-probe");
  return (
    <View>
      <Text testID="first-play">{String(firstPlay)}</Text>
    </View>
  );
}

describe("useSessionEntrance waits for the launch reveal", () => {
  beforeEach(() => {
    reanimated.entranceStarts = 0;
  });

  it("given no launch overlay > then the first-load entrance starts at mount, as today", () => {
    render(<EntranceProbe />);
    expect(reanimated.entranceStarts).toBe(1);
  });

  it("given the overlay still covers the app > then the entrance holds, and starts at the reveal", () => {
    claimLaunchOverlay();
    render(<EntranceProbe />);
    expect(reanimated.entranceStarts).toBe(0);

    act(() => markLaunchRevealed());
    expect(reanimated.entranceStarts).toBe(1);
  });

  it("firstPlay (ServiceTile's greeting cue) is false under the overlay and true from the reveal", () => {
    claimLaunchOverlay();
    render(<EntranceProbe />);
    expect(screen.getByTestId("first-play").textContent).toBe("false");
    act(() => markLaunchRevealed());
    expect(screen.getByTestId("first-play").textContent).toBe("true");
  });

  it("an entrance held under the overlay is not spent: a remount before the reveal still plays", () => {
    claimLaunchOverlay();
    const first = render(<EntranceProbe />);
    first.unmount();
    act(() => markLaunchRevealed());
    render(<EntranceProbe />);
    expect(reanimated.entranceStarts).toBe(1);
  });
});

describe("CustomerMenuScreen reports the home destination once painted", () => {
  it("legacy shell > reports home after its first frame", async () => {
    renderWithProviders(
      <CustomerMenuScreen title="Home">
        <Text>home content</Text>
      </CustomerMenuScreen>,
    );
    expect(await screen.findByText("home content")).toBeTruthy();
    await waitFor(() => expect(isLaunchDestinationReady("home")).toBe(true));
    expect(isLaunchDestinationReady("welcome")).toBe(false);
  });

  // The deferral is frame-driven (two rAFs before the content mounts, one more
  // before the paint is reported). Real rAF keeps ticking while an async query
  // polls, so under suite load the content could replace the skeleton before
  // the "not ready" assertion ran. Queue frames and hand them out one by one.
  describe("v2 shell", () => {
    let frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    beforeEach(() => {
      frames = new Map();
      vi.stubGlobal(
        "requestAnimationFrame",
        (callback: FrameRequestCallback) => {
          frames.set(++nextFrame, callback);
          return nextFrame;
        },
      );
      vi.stubGlobal("cancelAnimationFrame", (id: number) => {
        frames.delete(id);
      });
    });
    afterEach(() => vi.unstubAllGlobals());

    function paintFrame() {
      act(() => {
        const callbacks = [...frames.values()];
        frames.clear();
        callbacks.forEach((callback) => callback(performance.now()));
      });
    }

    it("reports home only once the deferred content has replaced the skeleton", () => {
      shell.variant = "v2";
      renderWithProviders(
        <CustomerMenuScreen title="Home">
          <Text>home content</Text>
        </CustomerMenuScreen>,
      );
      expect(screen.getByTestId("customer-menu-skeleton")).toBeTruthy();
      expect(isLaunchDestinationReady("home")).toBe(false);

      // Frame 1: the skeleton reaches the display; content still deferred.
      paintFrame();
      expect(screen.getByTestId("customer-menu-skeleton")).toBeTruthy();
      expect(isLaunchDestinationReady("home")).toBe(false);

      // Frame 2: content replaces the skeleton, but its frame is not painted yet.
      paintFrame();
      expect(screen.queryByTestId("customer-menu-skeleton")).toBeNull();
      expect(screen.getByText("home content")).toBeTruthy();
      expect(isLaunchDestinationReady("home")).toBe(false);

      // Frame 3: the content frame is on screen, so home is reported.
      paintFrame();
      expect(isLaunchDestinationReady("home")).toBe(true);
      expect(frames.size).toBe(0);
    });
  });
});
