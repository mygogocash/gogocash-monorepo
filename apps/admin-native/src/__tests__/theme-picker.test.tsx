// @vitest-environment happy-dom
/**
 * The picker's contract: an exclusive choice that is announced correctly, is
 * actually persisted, and stays hittable.
 *
 * The assertions deliberately go through `getByRole("radio", { checked })` rather
 * than through class names or style objects. That is the one query that fails if
 * someone "tidies" the ARIA props back to the house `accessibilityState` spelling
 * — which react-native-web ignores on `Pressable`, so the control would look right
 * and tell a screen reader nothing about which option is active.
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  createThemePickerStyles,
  ThemePicker,
} from "@admin/settings/ThemePicker";
import { __setColorScheme, Platform } from "@admin/test-support/reactNativeStub";
import {
  AA_NON_TEXT,
  contrastRatio,
  control,
  dayColors,
  flatten,
  layoutFor,
  nightColors,
  ThemeProvider,
  type ThemePreference,
  type ThemePreferenceStore,
} from "@admin/theme";

function storeReturning(stored: ThemePreference | null) {
  const write = vi.fn(() => Promise.resolve());
  const store: ThemePreferenceStore = {
    read: () => Promise.resolve(stored),
    readSync: () => stored,
    write,
  };
  return { store, write };
}

function renderPicker(stored: ThemePreference | null = null) {
  cleanup();
  // readSync is web-only, which is how a stored preference reaches the first paint.
  Platform.OS = "web";
  const { store, write } = storeReturning(stored);
  render(
    <ThemeProvider store={store}>
      <ThemePicker />
    </ThemeProvider>,
  );
  return { write };
}

describe("ThemePicker — the exclusive choice", () => {
  it("offers exactly the three preferences the type allows", () => {
    renderPicker();
    const options = screen.getAllByRole("radio");
    expect(options.map((o) => o.getAttribute("aria-label"))).toEqual([
      "System",
      "Day",
      "Night",
    ]);
  });

  it("marks the stored preference checked, and only that one", () => {
    renderPicker("dark");
    // The whole point of a radio group: exactly one checked.
    expect(screen.getAllByRole("radio", { checked: true })).toHaveLength(1);
    expect(
      screen.getByRole("radio", { checked: true }).getAttribute("aria-label"),
    ).toBe("Night");
  });

  it("defaults to System when nothing is stored", () => {
    renderPicker(null);
    expect(
      screen.getByRole("radio", { checked: true }).getAttribute("aria-label"),
    ).toBe("System");
  });

  it("names the group, so the options are not three bare words", () => {
    renderPicker();
    expect(screen.getByRole("radiogroup").getAttribute("aria-label")).toBe(
      "Appearance",
    );
  });
});

describe("ThemePicker — persistence", () => {
  it("writes the chosen preference through the store", () => {
    const { write } = renderPicker("system");
    fireEvent.click(screen.getByRole("radio", { name: "Night" }));
    expect(write).toHaveBeenCalledWith("dark");
  });

  it("moves the checked state to the option that was pressed", () => {
    renderPicker("system");
    // fireEvent, not a bare .click(): React 19 only flushes the state update
    // inside act(), and a raw DOM click leaves the re-render pending — so the
    // assertion below would read the PREVIOUS selection and pass for the wrong
    // reason if the component were broken.
    fireEvent.click(screen.getByRole("radio", { name: "Day" }));
    expect(screen.getAllByRole("radio", { checked: true })).toHaveLength(1);
    expect(
      screen.getByRole("radio", { checked: true }).getAttribute("aria-label"),
    ).toBe("Day");
  });
});

describe("ThemePicker — keyboard, per the WAI-ARIA radio-group pattern", () => {
  // Measured facts this encodes: react-native-web makes role="radio" focusable by
  // default, so without a roving tabIndex all three become separate tab stops; and
  // its press responder treats only Enter as activation on a div[role="radio"], so
  // Space and every arrow key are inert unless handled. Roving tabIndex WITHOUT the
  // arrow handler is strictly worse than neither — Tab skips tabIndex={-1} and
  // nothing can reach the unselected options. These two tests keep the pair together.

  it("exposes ONE tab stop, on the selected option", () => {
    renderPicker("light");
    const options = screen.getAllByRole("radio");
    const tabStops = options.filter((o) => o.getAttribute("tabindex") === "0");
    expect(tabStops).toHaveLength(1);
    expect(tabStops[0].getAttribute("aria-label")).toBe("Day");
  });

  it("moves the selection with the arrow keys, and wraps", () => {
    renderPicker("system");
    const group = () => screen.getAllByRole("radio");
    const checked = () =>
      group()
        .find((o) => o.getAttribute("aria-checked") === "true")
        ?.getAttribute("aria-label");

    fireEvent.keyDown(screen.getByRole("radio", { name: "System" }), {
      key: "ArrowRight",
    });
    expect(checked()).toBe("Day");

    fireEvent.keyDown(screen.getByRole("radio", { name: "Day" }), {
      key: "ArrowRight",
    });
    expect(checked()).toBe("Night");

    // Wraps forward rather than dead-ending on the last option.
    fireEvent.keyDown(screen.getByRole("radio", { name: "Night" }), {
      key: "ArrowRight",
    });
    expect(checked()).toBe("System");

    // ...and backward.
    fireEvent.keyDown(screen.getByRole("radio", { name: "System" }), {
      key: "ArrowLeft",
    });
    expect(checked()).toBe("Night");
  });

  it("jumps to the ends with Home and End", () => {
    renderPicker("light");
    fireEvent.keyDown(screen.getByRole("radio", { name: "Day" }), {
      key: "End",
    });
    expect(
      screen.getByRole("radio", { checked: true }).getAttribute("aria-label"),
    ).toBe("Night");

    fireEvent.keyDown(screen.getByRole("radio", { name: "Night" }), {
      key: "Home",
    });
    expect(
      screen.getByRole("radio", { checked: true }).getAttribute("aria-label"),
    ).toBe("System");
  });

  it("selects with Space, which the press responder does NOT handle itself", () => {
    const { write } = renderPicker("system");
    fireEvent.keyDown(screen.getByRole("radio", { name: "Night" }), {
      key: " ",
    });
    expect(write).toHaveBeenCalledWith("dark");
  });

  it("ignores keys it does not own, rather than swallowing them", () => {
    const { write } = renderPicker("system");
    fireEvent.keyDown(screen.getByRole("radio", { name: "System" }), {
      key: "Tab",
    });
    fireEvent.keyDown(screen.getByRole("radio", { name: "System" }), {
      key: "a",
    });
    expect(write).not.toHaveBeenCalled();
  });
});

describe("ThemePicker — what it tells the operator", () => {
  it("says which way the device is currently pointing, on System", () => {
    __setColorScheme("dark");
    renderPicker("system");
    // "System" alone is unreadable — it does not say what you will actually get.
    expect(screen.getByText(/Following your device/i).textContent).toMatch(
      /Night/,
    );
  });

  it("says the device setting is ignored once a preference is explicit", () => {
    __setColorScheme("dark");
    renderPicker("light");
    expect(screen.getByText(/device setting is ignored/i)).toBeTruthy();
  });
});

describe("ThemePicker — the 44pt floor", () => {
  it("puts the touch target on BOTH option states, not just one", () => {
    // Against the style objects, not the DOM: the stub strips `style` and
    // happy-dom computes no layout, so nothing rendered here can be measured.
    // What this does catch is the real failure — the target landing on one branch
    // while the other stays short — and it reads the token rather than the number,
    // so it cannot drift from `control.minTouch`.
    const styles = createThemePickerStyles({
      colors: dayColors,
      isDark: false,
      device: "mobile",
      isLandscape: false,
      layout: layoutFor("mobile", false),
    });

    expect(styles.option.minHeight).toBe(control.minTouch);
    expect(styles.optionSelected.minHeight).toBe(control.minTouch);
    // Bounded, or three flex:1 options reach 464pt each at 1440 — measured.
    expect(styles.row.maxWidth).toBeLessThanOrEqual(control.minTouch * 8);
    expect(styles.row.alignSelf).toBe("flex-start");
    // RN defaults flexDirection to `column` and CSS to `row`, so leaving it unset
    // centres vertically on native and horizontally on web. Pin both branches.
    expect(styles.option.flexDirection).toBe("row");
    expect(styles.optionSelected.flexDirection).toBe("row");
  });

  it("keeps BOTH option boundaries above the non-text floor, in both palettes", () => {
    // WCAG 1.4.11: the visual boundary identifying a control needs >=3:1.
    //
    // This exists because the first version used `accentContainerBorder` for the
    // selected edge — a 28% mint over its own 10% mint fill, which composites to
    // roughly 1.2:1 and is nearly invisible. `accentText` measures 4.73:1 (day) and
    // clears the floor in both palettes. It is NOT stronger than the unselected
    // `controlBorder` at 4.76:1 — they are a dead heat, which is fine; the point is
    // that neither edge drops below the floor. A future "use the container token,
    // it's more consistent" tidy-up fails here.
    for (const colors of [dayColors, nightColors]) {
      const styles = createThemePickerStyles({
        colors,
        isDark: colors.isDark,
        device: "mobile" as const,
        isLandscape: false,
        layout: layoutFor("mobile", false),
      });
      const selectedSurface = flatten(
        String(styles.optionSelected.backgroundColor),
        colors.card,
      );

      expect(
        contrastRatio(String(styles.optionSelected.borderColor), selectedSurface),
      ).toBeGreaterThanOrEqual(AA_NON_TEXT);
      expect(
        contrastRatio(String(styles.option.borderColor), colors.card),
      ).toBeGreaterThanOrEqual(AA_NON_TEXT);
    }
  });

  it("distinguishes the chosen option by more than colour", () => {
    // WCAG 1.4.1. Fill and border are both colour; the weight change is the
    // channel that survives a colour-vision deficiency, and the tick survives a
    // monochrome screenshot.
    const styles = createThemePickerStyles({
      colors: dayColors,
      isDark: false,
      device: "mobile",
      isLandscape: false,
      layout: layoutFor("mobile", false),
    });
    expect(styles.optionTextSelected.fontWeight).not.toBe(
      styles.optionText.fontWeight,
    );

    renderPicker("dark");
    expect(screen.getByText("✓")).toBeTruthy();
  });
});
