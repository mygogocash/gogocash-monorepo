// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import Button, { ButtonLink, IconButton, buttonClasses } from "./Button";
import { PRESS } from "./interactiveMotion";

afterEach(() => {
  cleanup();
});

describe("redesign Button", () => {
  it("renders a type=button button by default and honours type", () => {
    render(
      <>
        <Button>Review reward</Button>
        <Button type="submit">Add note</Button>
      </>,
    );
    expect(
      screen
        .getByRole("button", { name: "Review reward" })
        .getAttribute("type"),
    ).toBe("button");
    expect(
      screen.getByRole("button", { name: "Add note" }).getAttribute("type"),
    ).toBe("submit");
  });

  it("forwards native props and the ref", () => {
    const onClick = vi.fn();
    const ref = createRef<HTMLButtonElement>();
    render(
      <Button
        ref={ref}
        onClick={onClick}
        aria-describedby="hint"
        data-testid="give"
      >
        Give 2 rewards
      </Button>,
    );
    const button = screen.getByTestId("give");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(button.getAttribute("aria-describedby")).toBe("hint");
    expect(ref.current).toBe(button);
  });

  it("given disabled > then the ink-disabled fill, not-allowed cursor and no click", () => {
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Review reward
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Review reward" });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(button.className).toContain("disabled:bg-ggc-ink-disabled");
    expect(button.className).toContain("disabled:cursor-not-allowed");
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("maps D1 sizes: every boxed size is 36px (md, header and sm)", () => {
    expect(buttonClasses("primary", "md")).toContain("h-9 px-4");
    expect(buttonClasses("secondary", "header")).toContain("h-9 px-3.5");
    expect(buttonClasses("primary", "sm")).toContain("h-9 px-3");
    for (const size of ["md", "header", "sm"] as const) {
      expect(buttonClasses("primary", size)).toContain("h-9");
      expect(buttonClasses("primary", size)).not.toContain("h-8");
      expect(buttonClasses("primary", size)).not.toContain("h-10");
    }
  });

  it("every boxed look at every size has round corners (radius-md, 8px); text looks draw no box", () => {
    for (const variant of [
      "primary",
      "secondary",
      "danger",
      "dangerOutline",
    ] as const) {
      for (const size of ["md", "header", "sm"] as const) {
        const classes = buttonClasses(variant, size).split(/\s+/);
        // The only corner class, breakpoint variants included: a later
        // `rounded-none` or `sm:rounded-none` would square the button.
        expect(classes.filter((c) => /(^|:)rounded-/.test(c))).toEqual([
          "rounded-ggc-md",
        ]);
        expect(classes).toContain("h-9");
      }
    }
    for (const variant of ["text", "textStrong", "textDanger"] as const) {
      const classes = buttonClasses(variant).split(/\s+/);
      expect(classes.filter((c) => /(^|:)rounded-/.test(c))).toEqual([]);
    }
  });

  it("given every boxed size > then body text (13/18 was the old 32px small)", () => {
    expect(buttonClasses("primary", "sm")).toContain("text-ggc-body");
    expect(buttonClasses("primary", "sm")).not.toContain("text-ggc-control-sm");
    expect(buttonClasses("secondary", "md")).toContain("text-ggc-body");
    expect(buttonClasses("secondary", "header")).toContain("text-ggc-body");
  });

  it("maps the card's looks to guide tokens", () => {
    expect(buttonClasses("primary")).toContain("bg-ggc-accent");
    expect(buttonClasses("primary")).toContain("text-ggc-on-accent");
    expect(buttonClasses("secondary")).toContain("border-ggc-line");
    expect(buttonClasses("secondary")).toContain("bg-ggc-surface-raised");
    expect(buttonClasses("danger")).toContain("bg-ggc-danger");
    expect(buttonClasses("dangerOutline")).toContain("text-ggc-danger");
    expect(buttonClasses("textStrong")).toContain("font-bold");
    // Text looks have no height or border.
    expect(buttonClasses("text", "md")).not.toContain("h-9");
    expect(buttonClasses("textDanger")).toContain("text-ggc-danger");
  });

  it("every look presses on the micro utility, and the scale stays behind motion-safe and not-disabled (#5709 M3)", () => {
    for (const variant of [
      "primary",
      "secondary",
      "danger",
      "dangerOutline",
      "text",
      "textStrong",
      "textDanger",
    ] as const) {
      const tokens = buttonClasses(variant).split(/\s+/);
      for (const token of PRESS.split(/\s+/)) {
        expect(tokens, variant).toContain(token);
      }
      const scale = tokens.filter((token) => token.includes("scale"));
      expect(scale, variant).toEqual([
        "motion-safe:not-disabled:active:scale-[0.98]",
      ]);
    }
    expect(buttonClasses("primary")).toContain(
      "not-disabled:hover:bg-ggc-accent-strong",
    );
    expect(buttonClasses("secondary")).toContain(
      "not-disabled:hover:bg-ggc-subtle",
    );
    expect(buttonClasses("danger")).toContain(
      "not-disabled:hover:bg-ggc-danger-strong",
    );
    expect(buttonClasses("dangerOutline")).toContain(
      "not-disabled:hover:bg-ggc-danger-soft",
    );
    expect(buttonClasses("text")).toContain(
      "not-disabled:hover:text-ggc-accent-strong",
    );
    expect(buttonClasses("textDanger")).toContain(
      "not-disabled:hover:text-ggc-danger-strong",
    );
    expect(buttonClasses("text")).not.toContain("h-9");
  });

  it("every look has the 2px focus outline with a 2px offset", () => {
    for (const variant of [
      "primary",
      "secondary",
      "danger",
      "dangerOutline",
      "text",
      "textStrong",
      "textDanger",
    ] as const) {
      expect(buttonClasses(variant)).toContain(
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus",
      );
    }
  });

  it("given an icon > then a decorative svg sits before the label", () => {
    render(
      <Button icon="download" trailingIcon="chevronRight">
        Save photo
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Save photo" });
    const svgs = button.querySelectorAll("svg");
    expect(svgs).toHaveLength(2);
    svgs.forEach((svg) => expect(svg.getAttribute("aria-hidden")).toBe("true"));
  });
});

describe("redesign ButtonLink", () => {
  it("renders a link with the same look", () => {
    render(
      <ButtonLink href="/rewards" variant="text" trailingIcon="chevronRight">
        View all
      </ButtonLink>,
    );
    const link = screen.getByRole("link", { name: "View all" });
    expect(link.getAttribute("href")).toBe("/rewards");
    expect(link.className).toContain("text-ggc-accent");
    expect(link.className).toContain(
      "motion-safe:not-disabled:active:scale-[0.98]",
    );
  });
});

describe("redesign IconButton", () => {
  it("uses the label as both aria-label and title", () => {
    render(<IconButton label="Close claim" icon="close" />);
    const button = screen.getByRole("button", { name: "Close claim" });
    expect(button.getAttribute("title")).toBe("Close claim");
    expect(button.getAttribute("type")).toBe("button");
  });

  it("maps the card's icon sizes and the bordered More actions look", () => {
    render(
      <>
        <IconButton label="Copy user ID" icon="copy" size={28} />
        <IconButton label="Remove somchai.p" icon="close" size={32} />
        <IconButton label="More actions" icon="menu" bordered />
      </>,
    );
    // Icon tiles keep their size (D1: boxes and buttons 36px; tiles stay).
    expect(
      screen.getByRole("button", { name: "Copy user ID" }).className,
    ).toContain("h-7 w-7 rounded-ggc-sm");
    expect(
      screen.getByRole("button", { name: "Remove somchai.p" }).className,
    ).toContain("h-8 w-8");
    const more = screen.getByRole("button", { name: "More actions" });
    expect(more.className).toContain("h-9 w-9");
    expect(more.className).toContain("border-ggc-line");
    expect(more.className).toContain("not-disabled:hover:bg-ggc-subtle");
    expect(more.className).toContain(PRESS);
    const plain = screen.getByRole("button", { name: "Copy user ID" });
    expect(plain.className).toContain("not-disabled:hover:text-ggc-ink");
    expect(plain.className).toContain(
      "motion-safe:not-disabled:active:scale-[0.98]",
    );
  });
});
