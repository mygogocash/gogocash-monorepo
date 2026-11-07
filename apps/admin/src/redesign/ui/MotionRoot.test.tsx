// @vitest-environment happy-dom
/**
 * The kit's motion root (#5709 M2): the frame wraps every page in it. It
 * gives `motion` the `reducedMotion="user"` setting, loads motion's features
 * lazily, and tells the kit when they have arrived. Until then, and outside
 * the root, the kit draws without motion, never stuck at a starting frame.
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MotionConfigContext, useIsPresent } from "motion/react";
import * as m from "motion/react-m";
import { useContext, useState } from "react";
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

  it("given a part opened while motion is still loading > then the features landing keeps that same part with its state and focus, never drawing it afresh (review round 2, L2)", async () => {
    function Field() {
      const [text, setText] = useState("");
      return (
        <input
          aria-label="Reason"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      );
    }
    render(
      <MotionRoot>
        <MotionReadyProbe />
        <KitPresence>
          <m.div key="part">
            <Field />
          </m.div>
        </KitPresence>
      </MotionRoot>,
    );
    expect(screen.getByTestId("motion-ready").textContent).toBe("loading");
    const box = screen.getByRole("textbox", { name: "Reason" });
    fireEvent.change(box, { target: { value: "typed before motion" } });
    box.focus();
    await waitForMotion();
    expect(screen.getByRole("textbox", { name: "Reason" })).toBe(box);
    expect(box).toHaveValue("typed before motion");
    expect(box).toHaveFocus();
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

describe("KitPresence nested in a leaving part", () => {
  /** A part that says whether it is still present. */
  function Inner() {
    const present = useIsPresent();
    return (
      <m.span
        data-testid="inner"
        data-present={String(present)}
        exit={{ opacity: 0, transition: { duration: 0.1 } }}
      >
        Inner
      </m.span>
    );
  }

  /**
   * An outer part that leaves, with a KitPresence of its own inside it, which
   * holds a part or (`empty`) nothing, as a closed ConfirmDialog in a panel.
   */
  function Outer({ open, empty = false }: { open: boolean; empty?: boolean }) {
    return (
      <KitPresence>
        {open ? (
          <m.div
            key="outer"
            data-testid="outer"
            exit={{ opacity: 0, transition: { duration: 0.1 } }}
          >
            <KitPresence>{empty ? null : <Inner key="inner" />}</KitPresence>
          </m.div>
        ) : null}
      </KitPresence>
    );
  }

  it("given a loaded motion root and an outer part closed whose own KitPresence holds nothing > then the empty one never holds the outer part back", async () => {
    const view = render(
      <MotionRoot>
        <MotionReadyProbe />
        <Outer open empty />
      </MotionRoot>,
    );
    await waitForMotion();
    const outer = screen.getByTestId("outer");
    view.rerender(
      <MotionRoot>
        <MotionReadyProbe />
        <Outer open={false} empty />
      </MotionRoot>,
    );
    await waitFor(() => expect(outer.isConnected).toBe(false), {
      timeout: 5000,
    });
  });

  it("given a loaded motion root and the outer part closed > then the inner part is let go at once too (a dialog in a leaving side panel), and both go once their exits have played", async () => {
    const view = render(
      <MotionRoot>
        <MotionReadyProbe />
        <Outer open />
      </MotionRoot>,
    );
    await waitForMotion();
    const inner = screen.getByTestId("inner");
    const outer = screen.getByTestId("outer");
    expect(inner.dataset.present).toBe("true");
    view.rerender(
      <MotionRoot>
        <MotionReadyProbe />
        <Outer open={false} />
      </MotionRoot>,
    );
    expect(outer.isConnected).toBe(true);
    expect(inner.dataset.present).toBe("false");
    await waitFor(
      () => {
        expect(outer.isConnected).toBe(false);
        expect(inner.isConnected).toBe(false);
      },
      { timeout: 5000 },
    );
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

  /**
   * A browser's blur() lets go of a focused control that has turned disabled
   * (a decision's button while its request runs); happy-dom's refused, so the
   * kit's close never moved focus out of a leaving part in tests (review
   * round 3 of PR #5748). vitest.setup.ts makes it blur like a browser.
   */
  it("given a focused button that turns disabled > then blur() lets go of it, with its blur and focusout, as a browser's does", () => {
    const button = document.createElement("button");
    button.textContent = "Keep on hold";
    document.body.append(button);
    const events: string[] = [];
    button.addEventListener("blur", () => events.push("blur"));
    button.addEventListener("focusout", () => events.push("focusout"));
    button.focus();
    expect(button).toHaveFocus();
    button.disabled = true;
    button.blur();
    expect(document.activeElement).toBe(document.body);
    expect(events).toEqual(["blur", "focusout"]);
    expect(button.disabled).toBe(true);
    expect(button.hasAttribute("disabled")).toBe(true);
    button.remove();
  });

  it("given a disabled button that does not hold focus > then blur() leaves focus where it is", () => {
    const field = document.createElement("input");
    const button = document.createElement("button");
    button.disabled = true;
    document.body.append(field, button);
    field.focus();
    button.blur();
    expect(field).toHaveFocus();
    expect(button.disabled).toBe(true);
    field.remove();
    button.remove();
  });
});
