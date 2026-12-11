import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * Foldable plan, slice 1.6 (knowledge/surfaces/foldable-dual-pane.md).
 *
 * The dual-pane list and its empty detail pane show on tablets and open
 * foldables. Read here in Thai and Vietnamese from the shipped catalogs. The
 * GoGoTrack rate line was built with a template literal before tc(), so no
 * catalog entry could match it and both languages read English. The empty
 * pane's default line never went through tc() at all.
 */
const lang = vi.hoisted(() => ({ current: "th" as "th" | "vi" }));

vi.mock("expo-localization", () => ({
  getLocales: () => [
    lang.current === "th"
      ? { languageTag: "th-TH", languageCode: "th" }
      : { languageTag: "vi-VN", languageCode: "vi" },
  ],
}));

vi.mock("@mobile/i18n/useCopy", async () => {
  const { translateCopy } = await vi.importActual<
    typeof import("@mobile/i18n/messages")
  >("@mobile/i18n/messages");
  const tc = (
    english: string,
    values?: Readonly<Record<string, string | number>>,
  ) => translateCopy(english, lang.current, values);
  return {
    useActiveLocale: () => lang.current,
    useCopy: () => tc,
    useCopyLine:
      () =>
      (line: {
        text: string;
        values?: Readonly<Record<string, string | number>>;
      }) =>
        tc(line.text, line.values),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return { ...actual, useRouter: () => ({ replace: vi.fn() }) };
});

import { DualPaneLayout } from "@mobile/components/layout/DualPaneLayout";
import { GoGoTrackDualPaneList } from "@mobile/components/layout/GoGoTrackDualPaneList";
import type { GoGoTrackMerchant } from "@mobile/gototrack/useGoGoTrackMerchants";
import { translateCopy } from "@mobile/i18n/messages";

const merchant = (o: Partial<GoGoTrackMerchant>): GoGoTrackMerchant => ({
  androidPackages: [],
  domains: [],
  enabled: true,
  id: "m",
  name: "Agoda",
  ...o,
});

const SELECT_ITEM = "Select an item to see details";

const LOCALES = [
  {
    available: "มีเงินคืนรออยู่",
    locale: "th" as const,
    selectItem: "เลือกรายการเพื่อดูรายละเอียด",
    upTo: "เงินคืนสูงสุด 5%",
  },
  {
    available: "Có hoàn tiền",
    locale: "vi" as const,
    selectItem: "Chọn một mục để xem chi tiết",
    upTo: "Hoàn tiền lên đến 5%",
  },
];

afterEach(() => {
  lang.current = "th";
});

describe.each(LOCALES)(
  "dual pane copy in $locale",
  ({ available, locale, selectItem, upTo }) => {
    it("catalog > the empty pane's line has reviewed copy", () => {
      expect(translateCopy(SELECT_ITEM, locale)).toBe(selectItem);
    });

    it("empty detail pane > given nothing is selected > then its line reads in the member's language", () => {
      lang.current = locale;
      render(<DualPaneLayout detail={null} hasDetail={false} list={null} />);
      expect(screen.getByTestId("dual-pane-empty").textContent).toBe(
        selectItem,
      );
    });

    it("GoGoTrack list > given a merchant with a rate and one without > then both lines read in the member's language, with the rate kept", () => {
      lang.current = locale;
      render(
        <GoGoTrackDualPaneList
          merchants={[
            merchant({ cashbackRate: "5%", id: "a", name: "Agoda" }),
            merchant({ id: "b", name: "Klook" }),
          ]}
        />,
      );
      expect(
        screen.getByTestId("gototrack-dual-pane-item-a").textContent,
      ).toContain(upTo);
      expect(
        screen.getByTestId("gototrack-dual-pane-item-b").textContent,
      ).toContain(available);
    });
  },
);
