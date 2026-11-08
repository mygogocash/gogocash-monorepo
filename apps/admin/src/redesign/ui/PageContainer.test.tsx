// @vitest-environment happy-dom
/** The page container: wide fills the panel, reading stops at 1040px (#5707). */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import PageContainer from "./PageContainer";

afterEach(() => {
  cleanup();
});

const classes = (el: HTMLElement) => el.className.split(/\s+/);

describe("PageContainer", () => {
  it("given wide > then it fills the panel with no maximum width", () => {
    render(<PageContainer width="wide">Queue</PageContainer>);
    const box = screen.getByText("Queue");
    expect(box.dataset.pageWidth).toBe("wide");
    expect(classes(box)).toEqual(
      expect.arrayContaining(["w-full", "min-w-0", "flex", "flex-col"]),
    );
    expect(classes(box).some((name) => name.startsWith("max-w-"))).toBe(false);
  });

  it("given reading > then it stops at 1040px and is centred", () => {
    render(<PageContainer width="reading">Form</PageContainer>);
    const box = screen.getByText("Form");
    expect(box.dataset.pageWidth).toBe("reading");
    expect(classes(box)).toEqual(
      expect.arrayContaining(["mx-auto", "max-w-[1040px]", "w-full"]),
    );
  });

  it("given a gap and a class > then both are kept", () => {
    render(
      <PageContainer width="wide" gap="tight" className="relative">
        Page
      </PageContainer>,
    );
    expect(classes(screen.getByText("Page"))).toEqual(
      expect.arrayContaining(["gap-5", "relative"]),
    );
  });

  it("given the default gap > then 24px", () => {
    render(<PageContainer width="wide">Page</PageContainer>);
    expect(classes(screen.getByText("Page"))).toContain("gap-6");
  });
});
