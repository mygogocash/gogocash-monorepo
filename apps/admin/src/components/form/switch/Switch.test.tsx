// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * One click, one change.
 *
 * The component wraps its switch button in a <label> AND puts its own click
 * handler on the label text. A <button> is a labelable element, so the browser
 * forwards the label's click to it — the handler fires twice and the switch
 * lands back where it started. Every switch in the admin is this component.
 */

import Switch from "./Switch";

afterEach(cleanup);

describe("Switch", () => {
  it("given the switch itself is clicked > then it reports one change", async () => {
    const onChange = vi.fn();
    render(<Switch label="Running" checked onChange={onChange} />);

    await userEvent.click(screen.getByRole("switch"));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it("given the LABEL TEXT is clicked > then it also reports exactly one change", async () => {
    const onChange = vi.fn();
    render(<Switch label="Running" checked onChange={onChange} />);

    await userEvent.click(screen.getByText("Running"));

    // The bug: this fires twice, so an operator clicking the word sees the
    // switch flick and settle back, and nothing is saved.
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it("given an uncontrolled switch > then clicking the text actually moves it", async () => {
    render(<Switch label="Off" defaultChecked={false} />);

    await userEvent.click(screen.getByText("Off"));

    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe(
      "true",
    );
  });
});
