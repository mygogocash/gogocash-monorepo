// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { FRAME_ICON_PATHS } from "../frame/frameIcons";
import AuthPasswordField from "./AuthPasswordField";

afterEach(() => {
  cleanup();
});

/** The one picture the eye button draws now. */
function eyePath(button: HTMLElement) {
  const paths = button.querySelectorAll("svg path");
  expect(paths).toHaveLength(1);
  return paths[0].getAttribute("d");
}

describe("AuthPasswordField's eye (#5739 I1)", () => {
  it("given a hidden password > then the eye is crossed out, and pressing it shows the open eye and the password", () => {
    render(
      <AuthPasswordField label="Password" value="secret" onChange={() => {}} />,
    );
    const input = screen.getByLabelText("Password");

    // Hidden: the crossed eye, and the button offers to show it.
    expect(input).toHaveAttribute("type", "password");
    const show = screen.getByRole("button", { name: "Show password" });
    expect(eyePath(show)).toBe(FRAME_ICON_PATHS.eyeOff);

    // Shown: the open eye, and the button offers to hide it again.
    fireEvent.click(show);
    expect(input).toHaveAttribute("type", "text");
    const hide = screen.getByRole("button", { name: "Hide password" });
    expect(eyePath(hide)).toBe(FRAME_ICON_PATHS.eye);

    fireEvent.click(hide);
    expect(input).toHaveAttribute("type", "password");
    expect(eyePath(screen.getByRole("button", { name: "Show password" }))).toBe(
      FRAME_ICON_PATHS.eyeOff,
    );
  });

  it("given the eye > then it is hidden from screen readers, and the button carries the name", () => {
    render(<AuthPasswordField label="Password" value="" onChange={() => {}} />);
    const button = screen.getByRole("button", { name: "Show password" });
    expect(button.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });
});
