// @vitest-environment happy-dom
/**
 * The Button in the Loopo look (`loopo` piece): Loopo's pill button, its
 * corners fully round and the filled looks on the button shadow. Text looks
 * stay text, colours stay the card's, and without the piece every look keeps
 * the card's corners.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import Button, { buttonClasses } from "./Button";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

function classes(name: string): string[] {
  return screen.getByRole("button", { name }).className.split(/\s+/);
}

describe("Button > the Loopo look", () => {
  it("given frame and loopo > then the boxed looks are pills and the filled ones carry the shadow", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,loopo");
    render(
      <>
        <Button>Approve</Button>
        <Button variant="secondary">Cancel</Button>
      </>,
    );

    expect(classes("Approve")).toEqual(
      expect.arrayContaining([
        "rounded-ggc-pill",
        "shadow-ggc-selected",
        "bg-ggc-accent",
      ]),
    );
    expect(classes("Approve")).not.toContain("rounded-ggc-md");
    expect(classes("Cancel")).toContain("rounded-ggc-pill");
    expect(classes("Cancel")).not.toContain("shadow-ggc-selected");
  });

  it("given frame and loopo > then a text look stays text", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,loopo");
    expect(buttonClasses("text")).not.toContain("rounded-ggc-pill");
  });

  it("given production's mix > then every boxed look keeps the card's corners", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    render(<Button>Approve</Button>);

    expect(classes("Approve")).toContain("rounded-ggc-md");
    expect(classes("Approve")).not.toContain("rounded-ggc-pill");
  });
});
