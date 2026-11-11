import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #6058 task 4: the single-choice controls on the form screens. A choice that
 * really changes ticks `segmentChange`; the one already on is silent. Only the
 * policy MOMENT is observed.
 */
const playHaptic = vi.hoisted(() => vi.fn());
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// The OS date picker, stood in for by a component that hands its onChange to the test.
type PickerEvent = { type: "set" | "dismissed" };
const osPicker = vi.hoisted(() => ({ report: null as null | ((event: { type: string }, date?: Date) => void) }));
vi.mock("@react-native-community/datetimepicker", () => ({
  default: (props: { onChange: (event: { type: string }, date?: Date) => void }) => {
    osPicker.report = props.onChange;
    return null;
  },
}));

import { BirthDateField } from "@mobile/components/BirthDateField.native";
import { SpendNewCategorySheet } from "@mobile/components/SpendNewCategorySheet";
import { CustomerAccountSetupScreen } from "@mobile/screens/CustomerAccountSetupScreen";
import { CustomerMyCashbackSignInScreen } from "@mobile/screens/CustomerMyCashbackSignInScreen";

beforeEach(() => {
  playHaptic.mockClear();
});

describe("MyCashback link: phone or email", () => {
  it("channel > given the other channel then the same again > then only the first ticks", () => {
    render(createElement(CustomerMyCashbackSignInScreen));

    // Phone is the channel on when the page opens.
    fireEvent.click(screen.getByRole("radio", { name: "Phone Number" }));
    expect(playHaptic).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("radio", { name: "Email" }));
    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);

    fireEvent.click(screen.getByRole("radio", { name: "Email" }));
    expect(playHaptic).toHaveBeenCalledTimes(1);
  });
});

describe("Account setup: which way to set up PromptPay", () => {
  it("radio card > given another way then the same again > then only the first ticks", () => {
    render(createElement(CustomerAccountSetupScreen));
    const other = () => screen.getByRole("radio", { name: /Change to other Phone Numbers/ });

    fireEvent.click(other());
    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);

    fireEvent.click(other());
    expect(playHaptic).toHaveBeenCalledTimes(1);
  });
});

describe("Spend: the new category sheet's colours", () => {
  it("colour > given a swatch then the same swatch again > then every press ticks (it picks, then clears)", () => {
    render(createElement(SpendNewCategorySheet, { busy: false, onClose: vi.fn(), onCreate: vi.fn() }));
    const swatch = () => screen.getByRole("button", { name: "Colour 1" });

    fireEvent.click(swatch()); // picks it
    fireEvent.click(swatch()); // clears it again: still a change

    expect(playHaptic.mock.calls).toEqual([["segmentChange"], ["segmentChange"]]);
  });
});

describe("Birth date field on a phone (the OS date picker)", () => {
  function open() {
    fireEvent.click(screen.getByRole("button", { name: "Birth date" }));
  }
  function report(event: PickerEvent, date?: Date) {
    act(() => osPicker.report?.(event, date));
  }

  it("date > given a different date, the same date, then a dismissal > then only the different date ticks", () => {
    const onChange = vi.fn();
    render(createElement(BirthDateField, { accessibilityLabel: "Birth date", onChange, value: "01-01-2000" }));

    open();
    report({ type: "set" }, new Date(2001, 0, 1));
    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
    expect(onChange).toHaveBeenLastCalledWith("01-01-2001");

    // The date already in the field again: nothing changes, so nothing is felt.
    open();
    report({ type: "set" }, new Date(2000, 0, 1));
    expect(playHaptic).toHaveBeenCalledTimes(1);

    // Cancelling the picker picks nothing.
    open();
    report({ type: "dismissed" });
    expect(playHaptic).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
