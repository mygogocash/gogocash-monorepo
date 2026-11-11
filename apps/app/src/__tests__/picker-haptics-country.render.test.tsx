import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { webAuthPage } from "@mobile/design/webDesignParity";

/*
 * #6058 task 4: a picker ticks `segmentChange` when the choice really changes,
 * and stays silent when the option already on is pressed again. Only the policy
 * MOMENT is observed here: `segmentChange` and `stepTick` both play the
 * `valueChanged` kind, so an engine stub could not tell them apart.
 */
const playHaptic = vi.hoisted(() => vi.fn());
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic }));

import { RegionPickerList } from "@mobile/components/RegionPickerList";
import { ShoppingCountrySheet } from "@mobile/screens/guide/signin/ShoppingCountrySheet";
import { SignInCountrySheet } from "@mobile/screens/guide/signin/SignInCountrySheet";
import { AuthCountrySheetV2 } from "@mobile/screens/v2/auth/AuthCountrySheetV2";

const COUNTRIES = webAuthPage.countries.slice(0, 3); // Thailand, Singapore, Malaysia
const REGIONS = [
  { code: "TH", flag: "🇹🇭", label: "Thailand" },
  { code: "SG", flag: "🇸🇬", label: "Singapore" },
  { code: "MY", flag: "🇲🇾", label: "Malaysia" },
] as const;

beforeEach(() => {
  playHaptic.mockClear();
});

describe("language and region lists (LocaleOption, shared by the sheet, the globe popover and Settings)", () => {
  it("pick > given another region > then one segmentChange and the choice is reported", () => {
    const onSelect = vi.fn();
    render(createElement(RegionPickerList, { onSelect, options: REGIONS, selectedCode: "TH" }));

    fireEvent.click(screen.getByText("Singapore"));

    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
    expect(onSelect).toHaveBeenCalledWith("SG");
  });

  it("pick > given the region already on > then nothing is felt, and the caller still hears it", () => {
    const onSelect = vi.fn();
    render(createElement(RegionPickerList, { onSelect, options: REGIONS, selectedCode: "TH" }));

    fireEvent.click(screen.getByText("Thailand"));

    expect(playHaptic).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith("TH");
  });
});

describe("sign-in country sheet (guide)", () => {
  function renderSheet(onSelect = vi.fn()) {
    render(
      createElement(SignInCountrySheet, {
        countries: COUNTRIES,
        onClose: vi.fn(),
        onSelect,
        selectedCode: "TH",
        visible: true,
      }),
    );
    return onSelect;
  }

  it("pick > given another country > then one segmentChange", () => {
    const onSelect = renderSheet();

    fireEvent.click(screen.getByRole("radio", { name: "Singapore +65" }));

    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ code: "SG" }));
  });

  it("pick > given the country already on > then nothing is felt", () => {
    renderSheet();

    fireEvent.click(screen.getByRole("radio", { name: "Thailand +66" }));

    expect(playHaptic).not.toHaveBeenCalled();
  });
});

describe("where do you shop sheet (guide)", () => {
  function renderSheet(onSelect = vi.fn()) {
    render(
      createElement(ShoppingCountrySheet, {
        onClose: vi.fn(),
        onSelect,
        options: REGIONS,
        region: "TH",
        regionSource: "user",
        visible: true,
      }),
    );
    return onSelect;
  }

  it("pick > given another country > then one segmentChange", () => {
    const onSelect = renderSheet();

    fireEvent.click(screen.getByTestId("shopping-country-row-SG"));

    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
    expect(onSelect).toHaveBeenCalledWith("SG");
  });

  it("pick > given the current country on top > then nothing is felt", () => {
    renderSheet();

    fireEvent.click(screen.getByTestId("shopping-country-row-TH"));

    expect(playHaptic).not.toHaveBeenCalled();
  });
});

describe("sign-in country sheet (v2 auth)", () => {
  function renderSheet(props: { disabled?: boolean } = {}) {
    const onSelect = vi.fn();
    render(
      createElement(AuthCountrySheetV2, {
        countries: COUNTRIES,
        disabled: props.disabled ?? false,
        onClose: vi.fn(),
        onSelect,
        selectedCode: "TH",
        visible: true,
      }),
    );
    return onSelect;
  }

  it("pick > given another country > then one segmentChange", () => {
    const onSelect = renderSheet();

    fireEvent.click(screen.getByTestId("auth-v2-country-option-SG"));

    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ code: "SG" }));
  });

  it("pick > given the country already on > then nothing is felt", () => {
    renderSheet();

    fireEvent.click(screen.getByTestId("auth-v2-country-option-TH"));

    expect(playHaptic).not.toHaveBeenCalled();
  });

  it("pick > given the sheet is disabled while a request is in flight > then nothing is felt and nothing is chosen", () => {
    const onSelect = renderSheet({ disabled: true });

    fireEvent.click(screen.getByTestId("auth-v2-country-option-SG"));

    expect(playHaptic).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });
});
