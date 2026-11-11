import { createElement, type ReactElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The kit's buttons and the haptic language (owner, 2026-11-10, #6058 task 6).
 *
 * A primary button plays `primaryPress` when its caller says nothing; a
 * secondary or text button stays silent; a caller that passes `haptic`
 * explicitly decides for itself, and `haptic={undefined}` written out is an
 * answer too (nothing here: the handler plays its own, or the tap only
 * navigates). The real `playHaptic` and the real policy table run, so what is
 * observed is the KIND the engine is asked for. Only the engine is faked.
 */
const moment = vi.hoisted(() => vi.fn(async (_kind: string) => {}));
vi.mock("@mobile/lib/haptics", () => ({ haptics: { moment } }));

import { GuideButton, GuideShopNowButton, GuideTextLink } from "@mobile/design/guide/GuideControls";
import { AuthPrimaryButtonV2 } from "@mobile/screens/v2/auth/AuthPrimaryButtonV2";
import { AuthTextButtonV2 } from "@mobile/screens/v2/auth/authV2Parts";
import { GoLinkPrimaryPillV2, GoLinkSecondaryPillV2 } from "@mobile/screens/v2/golink/goLinkV2Parts";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

type Extra = Record<string, unknown>;
type KitButton = {
  readonly name: string;
  readonly role: "button" | "link";
  /** The accessible name the button is found by. */
  readonly label: string;
  readonly build: (onPress: () => void, extra: Extra) => ReactElement;
};

const guide = (label: string, extra: Extra, onPress: () => void) =>
  createElement(GuideButton, { label, onPress, ...extra } as never);

const PRIMARY: readonly KitButton[] = [
  {
    name: "GuideButton (main is the default kind)",
    role: "button",
    label: "Save",
    build: (onPress, extra) => guide("Save", extra, onPress),
  },
  {
    name: "GuideButton kind main",
    role: "button",
    label: "Save",
    build: (onPress, extra) => guide("Save", { kind: "main", ...extra }, onPress),
  },
  {
    name: "GuideShopNowButton",
    role: "link",
    label: "Shop now",
    build: (onPress, extra) => createElement(GuideShopNowButton, { label: "Shop now", onPress, ...extra } as never),
  },
  {
    name: "AuthPrimaryButtonV2",
    role: "button",
    label: "Continue",
    build: (onPress, extra) =>
      createElement(AuthPrimaryButtonV2, { label: "Continue", onPress, disabled: false, ...extra } as never),
  },
  {
    name: "GoLinkPrimaryPillV2",
    role: "button",
    label: "Go",
    build: (onPress, extra) =>
      createElement(GoLinkPrimaryPillV2, { label: "Go", onPress, testID: "pill", ...extra } as never),
  },
];

const SILENT: readonly KitButton[] = [
  {
    name: "GuideButton kind outline (secondary)",
    role: "button",
    label: "Manage",
    build: (onPress, extra) => guide("Manage", { kind: "outline", ...extra }, onPress),
  },
  {
    name: "GuideButton kind bandBig (on the band)",
    role: "button",
    label: "Invite",
    build: (onPress, extra) => guide("Invite", { kind: "bandBig", ...extra }, onPress),
  },
  {
    name: "GuideButton kind bandSmall (on the band)",
    role: "button",
    label: "Apply",
    build: (onPress, extra) => guide("Apply", { kind: "bandSmall", ...extra }, onPress),
  },
  {
    name: "GuideTextLink (text)",
    role: "link",
    label: "See all",
    build: (onPress, extra) => createElement(GuideTextLink, { label: "See all", onPress, ...extra } as never),
  },
  {
    name: "AuthTextButtonV2 (text)",
    role: "button",
    label: "Use email instead",
    build: (onPress, extra) =>
      createElement(AuthTextButtonV2, { label: "Use email instead", onPress, disabled: false, ...extra } as never),
  },
  {
    name: "GoLinkSecondaryPillV2 (secondary)",
    role: "button",
    label: "Close",
    build: (onPress, extra) =>
      createElement(GoLinkSecondaryPillV2, { label: "Close", onPress, testID: "pill", ...extra } as never),
  },
];

function tap(button: KitButton, extra: Extra = {}) {
  const onPress = vi.fn();
  render(createElement(ThemeProvider, {}, button.build(onPress, extra)));
  fireEvent.click(screen.getByRole(button.role, { name: button.label }));
  return onPress;
}

beforeEach(() => {
  moment.mockClear();
});

describe("kit primary buttons", () => {
  it.each(PRIMARY)("$name > given a tap and no haptic prop > then one press, and the handler still runs", (button) => {
    const onPress = tap(button);

    expect(moment.mock.calls).toEqual([["press"]]);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it.each(PRIMARY)("$name > given haptic={undefined} written out > then nothing plays, and the handler still runs", (button) => {
    const onPress = tap(button, { haptic: undefined });

    expect(moment).not.toHaveBeenCalled();
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it.each(["navigate", "sheetOpen", "scroll"] as const)(
    "a primary button named %s (a moment the policy keeps silent) > then nothing plays",
    (haptic) => {
      for (const button of PRIMARY) {
        moment.mockClear();
        tap(button, { haptic });
        expect(moment, `${button.name} named ${haptic}`).not.toHaveBeenCalled();
        cleanup();
      }
    },
  );

  it("a primary button can name another moment, and that moment alone plays", () => {
    for (const button of PRIMARY) {
      moment.mockClear();
      tap(button, { haptic: "commit" });
      expect(moment.mock.calls, button.name).toEqual([["commit"]]);
      cleanup();
    }
  });

  it("a button that cannot be pressed plays nothing and does not run its handler", () => {
    const onPress = vi.fn();
    const disabled: ReadonlyArray<ReactElement> = [
      guide("Save", { disabled: true }, onPress),
      guide("Save", { loading: true }, onPress),
      createElement(AuthPrimaryButtonV2, { label: "Save", onPress, disabled: true } as never),
    ];
    for (const element of disabled) {
      const { unmount } = render(createElement(ThemeProvider, {}, element));
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      unmount();
    }

    expect(moment).not.toHaveBeenCalled();
    expect(onPress).not.toHaveBeenCalled();
  });
});

describe("kit secondary and text buttons", () => {
  it.each(SILENT)("$name > given a tap and no haptic prop > then nothing plays, and the handler still runs", (button) => {
    const onPress = tap(button);

    expect(moment).not.toHaveBeenCalled();
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("a secondary button can still name a moment, and that moment plays", () => {
    const onPress = tap(SILENT[0], { haptic: "primaryPress" });

    expect(moment.mock.calls).toEqual([["press"]]);
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
