// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import Label from "./Label";

afterEach(cleanup);

describe("Label required marker", () => {
  it("given required > then renders a visible asterisk marked aria-hidden", () => {
    render(
      <Label htmlFor="quest-start" required>
        Start date
      </Label>,
    );

    const marker = screen.getByText("*");
    expect(marker).toBeInTheDocument();
    expect(marker).toHaveAttribute("aria-hidden", "true");
  });

  it("given required > then exposes an accessible (required) hint not tied to the glyph", () => {
    render(
      <Label htmlFor="quest-start" required>
        Start date
      </Label>,
    );

    expect(screen.getByText("(required)")).toBeInTheDocument();
  });

  it("given no required prop > then renders no asterisk", () => {
    render(<Label htmlFor="quest-status">Status</Label>);

    expect(screen.queryByText("*")).not.toBeInTheDocument();
  });
});

/**
 * The mirror of the asterisk. A blank space beside a label is not a statement
 * — it is an absence, and an operator reading it has to guess. The Facebook
 * page, Facebook post and LINE link are genuinely optional, and being unsure
 * about exactly that cost a launch, so the page says it out loud.
 */
describe("Label optional marker", () => {
  it("given optional > then it says so beside the label", () => {
    render(
      <Label htmlFor="quest-line" optional>
        LINE link
      </Label>,
    );

    expect(screen.getByText("(optional)")).toBeInTheDocument();
  });

  it("given optional > then it is quieter than the required asterisk", () => {
    render(
      <Label htmlFor="quest-line" optional>
        LINE link
      </Label>,
    );

    // Grey, not the error red the asterisk uses: this is a reassurance, not a
    // demand, and it must not read as a second kind of warning.
    expect(screen.getByText("(optional)").className).toContain("text-gray");
    expect(screen.queryByText("*")).not.toBeInTheDocument();
  });

  it("given neither prop > then nothing is added", () => {
    render(<Label htmlFor="quest-status">Status</Label>);

    expect(screen.queryByText("(optional)")).not.toBeInTheDocument();
    expect(screen.queryByText("*")).not.toBeInTheDocument();
  });

  it("given both props > then required wins and optional is not shown", () => {
    // Contradictory input is a caller mistake. Showing both would tell the
    // operator two opposite things at once, so the stricter one stands.
    render(
      <Label htmlFor="quest-start" required optional>
        Start date
      </Label>,
    );

    expect(screen.getByText("*")).toBeInTheDocument();
    expect(screen.queryByText("(optional)")).not.toBeInTheDocument();
  });
});
