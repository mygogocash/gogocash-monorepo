// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it } from "vitest";

import {
  ControlButton,
  ControlIconButton,
  ControlInput,
  ControlSelect,
} from "./Control";
import { surface } from "./controlTokens";
import {
  CONTROL_ROLE,
  controlSystemViolations,
} from "../../../../scripts/control-system.mjs";

afterEach(cleanup);

/**
 * The size ladder is asserted on the emitted classes, which for a design-system
 * primitive IS the contract — this component's whole job is to produce one exact
 * class string. Rendered pixel heights are a different claim and are measured in
 * a browser, not here: a token check going green while the real control was less
 * than half its required height is a mistake this repo has already made once.
 */
describe("control sizes", () => {
  it("given size L > then it is 44px on touch and 36px from lg up", () => {
    render(<ControlButton>Save</ControlButton>);

    const cls = screen.getByRole("button").className;
    expect(cls).toContain("h-11");
    expect(cls).toContain("lg:h-9");
  });

  it("given size S > then it is 36px on touch and 28px from lg up", () => {
    render(<ControlButton size="S">Filter</ControlButton>);

    const cls = screen.getByRole("button").className;
    expect(cls).toContain("h-9");
    expect(cls).toContain("lg:h-7");
  });

  /**
   * 28px is below a comfortable tap target, so neither size may ever render at
   * its compact height without a breakpoint guarding it. This is the assertion
   * that fails if someone "simplifies" the ladder back to a single height.
   */
  it.each(["L", "S"] as const)(
    "given size %s > then the compact height is always behind the lg breakpoint",
    (size) => {
      render(<ControlButton size={size}>Go</ControlButton>);

      const cls = screen.getByRole("button").className;
      const bare = cls.split(/\s+/).filter((c) => /^h-\d+$/.test(c));
      const guarded = cls.split(/\s+/).filter((c) => /^lg:h-\d+$/.test(c));
      expect(bare).toHaveLength(1);
      expect(guarded).toHaveLength(1);
      expect(Number(bare[0].replace("h-", ""))).toBeGreaterThan(
        Number(guarded[0].replace("lg:h-", "")),
      );
    },
  );

  it("given no size > then L is the default", () => {
    render(<ControlButton>Default</ControlButton>);

    expect(screen.getByRole("button").className).toContain("h-11");
  });
});

describe("colour roles", () => {
  it("given the default role > then it is primary brand, not the hover step", () => {
    render(<ControlButton>Save</ControlButton>);

    const cls = screen.getByRole("button").className;
    expect(cls).toContain("bg-brand-500");
    expect(cls).toContain("hover:bg-brand-600");
    expect(cls).not.toMatch(/(?<![\w:-])bg-brand-600/);
  });

  it("given the danger role > then it uses the error ramp, never raw red", () => {
    render(<ControlButton role="danger">Delete</ControlButton>);

    const cls = screen.getByRole("button").className;
    expect(cls).toContain("bg-error-500");
    expect(cls).not.toContain("bg-red-");
  });

  it("given the secondary role > then it uses the control border weight", () => {
    render(<ControlButton role="secondary">Cancel</ControlButton>);

    const cls = screen.getByRole("button").className;
    expect(cls).toContain("border-gray-300");
    expect(cls).toContain("dark:border-gray-600");
  });

  /**
   * A neutral-ramp hover needs its own dark twin. `hover:bg-gray-50` is a
   * near-white fill: with no `dark:hover:` override it paints the control
   * white in dark mode while the label stays `dark:text-gray-200`, so the
   * text washes out the moment the pointer lands on it.
   *
   * `check-dark-pairs` cannot catch this — its scope is RESTING state only,
   * and it deliberately ignores tokens behind an interaction variant. Brand
   * ramps (brand/success/error/warning) are theme-neutral and are exempt for
   * the same reason that gate exempts them.
   */
  it.each(Object.entries(CONTROL_ROLE as Record<string, string>))(
    "given the %s role > then a neutral hover fill has a dark twin",
    (_role, classes) => {
      const neutralHover =
        /(?:^|\s)hover:bg-(?:gray|slate|zinc|neutral|stone|white)/;
      if (!neutralHover.test(classes)) return;

      expect(classes).toMatch(/(?:^|\s)dark:hover:bg-/);
    },
  );

  it("given the ghost role > then it carries no fill and no border", () => {
    render(<ControlButton role="ghost">Inline</ControlButton>);

    const cls = screen.getByRole("button").className;
    expect(cls).not.toMatch(/(?<![\w:-])bg-/);
    expect(cls).not.toContain("border-gray");
  });
});

/**
 * The primitive must satisfy the gate that polices everything else. Without
 * this, the one component every screen will adopt is the only one never checked.
 */
describe("the primitive obeys its own gate", () => {
  it.each([
    ["primary L", <ControlButton key="a">Save</ControlButton>],
    [
      "secondary S",
      <ControlButton key="b" size="S" role="secondary">
        Cancel
      </ControlButton>,
    ],
    [
      "danger L",
      <ControlButton key="c" role="danger">
        Delete
      </ControlButton>,
    ],
    [
      "ghost S",
      <ControlButton key="d" size="S" role="ghost">
        Inline
      </ControlButton>,
    ],
    [
      "icon button",
      <ControlIconButton key="e" aria-label="Copy">
        <span />
      </ControlIconButton>,
    ],
  ])("given %s > then the lint gate finds nothing", (_name, element) => {
    const { container } = render(element);
    const cls = container.querySelector("button")?.className ?? "";

    expect(controlSystemViolations(cls)).toEqual([]);
  });

  it.each([
    ["input", <ControlInput key="f" placeholder="Search" />],
    [
      "select",
      <ControlSelect key="g">
        <option>One</option>
      </ControlSelect>,
    ],
  ])("given a %s > then the lint gate finds nothing", (_name, element) => {
    const { container } = render(element);
    const cls =
      container.querySelector("input,select")?.getAttribute("class") ?? "";

    expect(controlSystemViolations(cls)).toEqual([]);
  });
});

describe("control behaviour", () => {
  /**
   * A bare <button> inside a form defaults to type="submit", which is how a
   * filter control ends up posting the form it happens to sit in.
   */
  it("given no type > then it is a button, not a submit", () => {
    render(<ControlButton>Filter</ControlButton>);

    expect(screen.getByRole("button").getAttribute("type")).toBe("button");
  });

  it("given an explicit type > then it is respected", () => {
    render(<ControlButton type="submit">Send</ControlButton>);

    expect(screen.getByRole("button").getAttribute("type")).toBe("submit");
  });

  it("given an icon button > then its accessible name comes from aria-label", () => {
    render(
      <ControlIconButton aria-label="Copy to clipboard">
        <span />
      </ControlIconButton>,
    );

    expect(
      screen.getByRole("button", { name: "Copy to clipboard" }),
    ).toBeTruthy();
  });

  it("given an icon button > then it is square at both sizes", () => {
    render(
      <ControlIconButton size="S" aria-label="Close">
        <span />
      </ControlIconButton>,
    );

    const cls = screen.getByRole("button").className;
    expect(cls).toContain("h-9");
    expect(cls).toContain("w-9");
    expect(cls).toContain("lg:h-7");
    expect(cls).toContain("lg:w-7");
  });

  it("given an input and a button at the same size > then their heights match", () => {
    const { container } = render(
      <div>
        <ControlButton size="S">Go</ControlButton>
        <ControlInput size="S" />
      </div>,
    );

    const heightOf = (cls: string) =>
      cls
        .split(/\s+/)
        .filter((c) => /^(?:lg:)?h-\d+$/.test(c))
        .sort();

    expect(heightOf(container.querySelector("button")!.className)).toEqual(
      heightOf(container.querySelector("input")!.className),
    );
  });

  it("given extra classes > then they are appended, not replaced", () => {
    render(<ControlButton className="ml-auto">Save</ControlButton>);

    const cls = screen.getByRole("button").className;
    expect(cls).toContain("ml-auto");
    expect(cls).toContain("h-11");
  });
});

/**
 * The three surfaces, pinned to the values `docs/DESIGN_SYSTEM.md` prescribes.
 *
 * These are what the lint gate holds up as correct while it rejects the twelve
 * dark surfaces the tree grew. If a token here drifted, the gate would go on
 * passing while quietly enforcing something the design system never said — the
 * one failure mode a linter cannot report on itself.
 */
describe("surfaces match the design system", () => {
  it("given the card surface > then it is the documented card, not one of the greys", () => {
    expect(surface("card")).toContain("dark:bg-white/[0.03]");
    expect(surface("card")).toContain("dark:border-gray-800");
    expect(surface("card")).not.toContain("gray-700");
  });

  it("given the inset surface > then it is the lighter of the two white washes", () => {
    expect(surface("inset")).toContain("dark:bg-white/[0.02]");
  });

  it("given the page surface > then gray-900 is kept, being the page and input fill", () => {
    expect(surface("page")).toBe("bg-gray-50 dark:bg-gray-900");
  });

  it.each(["page", "card", "inset"] as const)(
    "given the %s surface > then the lint gate accepts it",
    (kind) => {
      expect(controlSystemViolations(surface(kind))).toEqual([]);
    },
  );
});

/**
 * A dialog that opens has to focus its own confirm button, so the primitive has
 * to accept a ref. `PolicyTable`'s lifecycle dialog does exactly that, and a
 * dropped ref is a regression neither the type checker nor any lint rule
 * reports — it simply lands on nothing and focus stays behind.
 */
describe("ref forwarding", () => {
  it("given a ref > then it reaches the underlying button", () => {
    const ref = createRef<HTMLButtonElement>();
    render(<ControlButton ref={ref}>Confirm</ControlButton>);

    expect(ref.current).toBe(screen.getByRole("button", { name: "Confirm" }));
  });

  it("given a forwarded ref > then focus() actually moves focus", () => {
    const ref = createRef<HTMLButtonElement>();
    render(<ControlButton ref={ref}>Confirm</ControlButton>);

    ref.current?.focus();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Confirm" }),
    );
  });
});
