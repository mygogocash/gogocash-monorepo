// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Input from "./InputField";

afterEach(cleanup);

describe("InputField user-invalid", () => {
  it("given a required empty field on first paint > then it is not aria-invalid", () => {
    render(
      <Input id="email" type="email" required hint="Format: you@example.com" />,
    );

    const input = screen.getByRole("textbox");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(input).toHaveAttribute("aria-describedby", "email-hint");
  });

  it("given the error prop after a failed submit > then it is aria-invalid and names the hint", () => {
    render(
      <Input
        id="email"
        type="email"
        required
        error
        hint="Enter a valid email"
      />,
    );

    const input = screen.getByRole("textbox");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-errormessage", "email-hint");
    expect(screen.getByText("Enter a valid email")).toHaveAttribute(
      "id",
      "email-hint",
    );
  });

  it("given a user-invalid match after blur > then aria-invalid becomes true", () => {
    render(<Input id="email" type="email" required />);

    const input = screen.getByRole("textbox") as HTMLInputElement;
    vi.spyOn(input, "matches").mockImplementation(
      (sel) => sel === ":user-invalid",
    );
    fireEvent.blur(input);
    expect(input).toHaveAttribute("aria-invalid", "true");
  });
});
