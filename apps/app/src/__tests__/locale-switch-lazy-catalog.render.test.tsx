import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en", regionCode: "US" }],
}));

import { useIntl } from "react-intl";

import { LocaleProvider, useLocale } from "@mobile/i18n/LocaleProvider";
import { EN_VALUE_TO_KEY, translateCopy } from "@mobile/i18n/messages";
import { isSupportedLocale } from "@mobile/i18n/locales";

// The Thai and Vietnamese catalogs now load on first use. The language picker
// must still flip copy in the same commit as the tap: no frame of English, no
// await, no loading state.
//
// The render config aliases `useCopy` to a passthrough stub, so this probe does
// what the real hook does (translateCopy with the IntlProvider locale) and also
// reads the IntlProvider's own messages, which LocaleProvider now feeds from
// the lazily loaded catalog.

const ENGLISH = "Get started earning cashback";

function Probe() {
  const intl = useIntl();
  const { setLocale } = useLocale();
  const locale = isSupportedLocale(intl.locale) ? intl.locale : "en";
  const key = EN_VALUE_TO_KEY.get(ENGLISH) ?? "";
  return createElement(
    "div",
    null,
    createElement("p", { "data-testid": "copy" }, translateCopy(ENGLISH, locale)),
    createElement("p", { "data-testid": "intl" }, String(intl.messages[key] ?? "")),
    createElement("button", { onClick: () => setLocale("th"), type: "button" }, "to-th"),
    createElement("button", { onClick: () => setLocale("vi"), type: "button" }, "to-vi"),
    createElement("button", { onClick: () => setLocale("en"), type: "button" }, "to-en"),
  );
}

describe("LocaleProvider with lazily loaded catalogs", () => {
  beforeEach(() => {
    globalThis.localStorage?.clear();
  });

  afterEach(() => {
    globalThis.localStorage?.clear();
  });

  it("switches en -> th -> vi -> en synchronously on each tap", () => {
    render(createElement(LocaleProvider, null, createElement(Probe)));
    const copy = () => screen.getByTestId("copy").textContent;
    const intlMessage = () => screen.getByTestId("intl").textContent;

    expect(copy()).toBe(ENGLISH);
    expect(intlMessage()).toBe(ENGLISH);

    fireEvent.click(screen.getByText("to-th"));
    expect(copy()).toBe("เริ่มรับเงินคืนได้เลย");
    expect(intlMessage()).toBe("เริ่มรับเงินคืนได้เลย");

    fireEvent.click(screen.getByText("to-vi"));
    expect(copy()).toBe("Bắt đầu nhận hoàn tiền ngay");
    expect(intlMessage()).toBe("Bắt đầu nhận hoàn tiền ngay");

    fireEvent.click(screen.getByText("to-en"));
    expect(copy()).toBe(ENGLISH);
    expect(intlMessage()).toBe(ENGLISH);
  });
});
