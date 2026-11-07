// @vitest-environment happy-dom
/**
 * The kit's motion root (#5709 M2): the frame wraps every page in it. It
 * gives `motion` the `reducedMotion="user"` setting, loads motion's features
 * lazily, and tells the kit when they have arrived. Until then, and outside
 * the root, the kit draws without motion, never stuck at a starting frame.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MotionConfigContext } from "motion/react";
import * as m from "motion/react-m";
import { useContext } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MotionReadyProbe, stubMedia, waitForMotion } from "../testing/motion";
import MotionRoot, { KitPresence, useKitMotion } from "./MotionRoot";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Readout() {
  const { ready, reduced } = useKitMotion();
  const { reducedMotion } = useContext(MotionConfigContext);
  return (
    <p data-testid="readout">{`ready=${ready} reduced=${reduced} config=${reducedMotion}`}</p>
  );
}

const readout = () => screen.getByTestId("readout").textContent;

describe("MotionRoot", () => {
  it("given the root > then motion follows the device's reduced-motion setting everywhere inside it", () => {
    render(
      <MotionRoot>
        <Readout />
      </MotionRoot>,
    );
    expect(readout()).toContain("config=user");
  });

  it("given the root > then the kit is told to move only once motion's lazily loaded features have arrived", async () => {
    render(
      <MotionRoot>
        <MotionReadyProbe />
        <Readout />
      </MotionRoot>,
    );
    expect(readout()).toContain("ready=false");
    await waitForMotion();
    expect(readout()).toContain("ready=true");
  });

  it("given no root (a page outside the frame) > then the kit never moves", async () => {
    render(<Readout />);
    expect(readout()).toBe("ready=false reduced=false config=never");
  });

  it("given a device that asks for reduced motion > then the kit hears it inside the root", async () => {
    stubMedia({ reduced: true });
    render(
      <MotionRoot>
        <MotionReadyProbe />
        <Readout />
      </MotionRoot>,
    );
    await waitForMotion();
    expect(readout()).toBe("ready=true reduced=true config=user");
  });

  it("given a device that does not > then reduced is off", async () => {
    stubMedia({ reduced: false });
    render(
      <MotionRoot>
        <MotionReadyProbe />
        <Readout />
      </MotionRoot>,
    );
    await waitForMotion();
    expect(readout()).toBe("ready=true reduced=false config=user");
  });
});

describe("KitPresence", () => {
  function Part({ open }: { open: boolean }) {
    return (
      <KitPresence>
        {open ? (
          <m.p
            key="part"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.1 } }}
          >
            Part
          </m.p>
        ) : null}
      </KitPresence>
    );
  }

  it("given no motion root, or one still loading > then a closed part goes in the same render, as plain conditional drawing does", () => {
    const outside = render(<Part open />);
    outside.rerender(<Part open={false} />);
    expect(screen.queryByText("Part")).toBeNull();
    outside.unmount();

    const loading = render(
      <MotionRoot>
        <Part open />
      </MotionRoot>,
    );
    loading.rerender(
      <MotionRoot>
        <Part open={false} />
      </MotionRoot>,
    );
    expect(screen.queryByText("Part")).toBeNull();
  });

  it("given a loaded motion root > then a closed part plays its exit before it goes", async () => {
    const view = render(
      <MotionRoot>
        <MotionReadyProbe />
        <Part open />
      </MotionRoot>,
    );
    await waitForMotion();
    view.rerender(
      <MotionRoot>
        <MotionReadyProbe />
        <Part open={false} />
      </MotionRoot>,
    );
    const part = screen.getByText("Part");
    await waitFor(() => expect(part.isConnected).toBe(false), {
      timeout: 5000,
    });
  });
});

describe("the test realm", () => {
  /**
   * happy-dom's Web Animations leave a cancelled animation's `finished`
   * promise unhandled (the spec marks it handled) and never finish a
   * transform, so vitest.setup.ts takes `animate` away and motion runs its
   * own frame-by-frame animations, as it does in a browser without them.
   */
  it("given happy-dom > then elements have no Web Animations, so motion animates frame by frame", () => {
    expect("animate" in window.Element.prototype).toBe(false);
  });
});
