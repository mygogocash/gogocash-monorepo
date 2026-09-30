import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider, useLocale } from "@mobile/i18n/LocaleProvider";
import {
  THAI_UI_FONT_FAMILY,
  getUiFontFamily,
  syncUiFontFamily,
  useUiFontFamilyVersion,
} from "@mobile/theme/uiFontFamily";

// Bypass the harness's already-hydrated LocaleProvider so the real one renders.
const { render } = await vi.importActual<
  typeof import("@testing-library/react")
>("@testing-library/react");

afterEach(() => {
  syncUiFontFamily("en");
  vi.restoreAllMocks();
});

// Stands in for BottomNavIcon: any mounted useThemedStyles consumer.
function FontProbe() {
  const version = useUiFontFamilyVersion();
  return <span>{`font:${version}:${getUiFontFamily()}`}</span>;
}

// A locale consumer that reads the face during render without subscribing to
// the font store (as ShortcutCard / BirthDateField do).
const readsDuringRender: string[] = [];
function RenderTimeReader() {
  const { locale } = useLocale();
  readsDuringRender.push(`${locale}:${getUiFontFamily()}`);
  return null;
}

function SwitchToThai() {
  const { setLocale } = useLocale();
  return (
    <button type="button" onClick={() => setLocale("th")}>
      Thai
    </button>
  );
}

describe("LocaleProvider > UI font family sync", () => {
  it("given a mounted font subscriber > when the locale flips en to th > then no component is updated during LocaleProvider's render", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    syncUiFontFamily("en");
    render(
      <LocaleProvider>
        <FontProbe />
        <RenderTimeReader />
        <SwitchToThai />
      </LocaleProvider>,
    );
    await act(async () => {
      await Promise.resolve();
    });

    await act(async () => {
      fireEvent.click(screen.getByText("Thai"));
    });

    const renderPhaseUpdates = errors.mock.calls.filter((args) =>
      String(args[0]).includes("Cannot update a component"),
    );
    expect(renderPhaseUpdates).toEqual([]);
    expect(getUiFontFamily()).toBe(THAI_UI_FONT_FAMILY);
    expect(screen.getByText(/^font:/).textContent).toContain(
      THAI_UI_FONT_FAMILY,
    );
    // The render that first sees locale "th" already reads the Thai face.
    const firstThai = readsDuringRender.find((r) => r.startsWith("th:"));
    expect(firstThai).toBe(`th:${THAI_UI_FONT_FAMILY}`);
  });
});
