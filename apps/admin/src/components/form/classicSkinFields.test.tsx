// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SKIN_FOCUS } from "@/redesign/classicSkin";

import InputField from "./input/InputField";
import TextArea from "./input/TextArea";
import Select from "./Select";

/**
 * The classic fields under the classic skin: they keep their 44px boxes and
 * their own states, and take the kit's focus ring (a 2px accent outline), which
 * a keyboard user can see where the classic faint ring was hard to.
 */
const FIELDS = [
  ["InputField", () => render(<InputField ariaLabel="Name" />), "textbox"],
  ["TextArea", () => render(<TextArea placeholder="Note" />), "textbox"],
  [
    "Select",
    () =>
      render(
        <Select
          options={[{ value: "th", label: "Thailand" }]}
          onChange={() => {}}
        />,
      ),
    "combobox",
  ],
] as const;

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("classic fields > the classic skin (classic-skin piece)", () => {
  it.each(FIELDS)(
    "given %s on the production mix > then it has no kit focus ring",
    (_, draw, role) => {
      vi.stubEnv(
        "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
        "frame,auth,errors,account,admin-users",
      );
      draw();

      expect(screen.getByRole(role)).not.toHaveClass(
        "focus-visible:outline-ggc-focus",
      );
    },
  );

  it.each(FIELDS)(
    "given %s with the skin on > then it takes the kit focus ring",
    (_, draw, role) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,classic-skin");
      draw();

      expect(screen.getByRole(role)).toHaveClass(...SKIN_FOCUS.split(" "));
    },
  );
});
