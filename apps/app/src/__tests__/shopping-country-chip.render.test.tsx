import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * "Shopping in 🇹🇭 Thailand" (owner pick A1, 2026-10-24): the chip shows the
 * country whose stores the member sees and whose market a new account joins;
 * tapping it opens "Where do you shop?". The region is mocked so each case
 * pins one source ("detected" or "user") without a device or storage.
 */

const h = vi.hoisted(() => ({
  flag: true,
  region: "TH",
  setRegion: vi.fn(),
  source: "detected" as "detected" | "user",
}));

vi.mock("@mobile/i18n/LocaleProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/i18n/LocaleProvider")>()),
  useRegion: () => ({
    region: h.region,
    regionSource: h.source,
    setRegion: h.setRegion,
  }),
}));

vi.mock("@mobile/analytics/uiFlags", () => ({
  getUiFlag: (_key: string, safeDefault: unknown) => safeDefault,
  useUiFlag: (key: string, safeDefault: unknown) =>
    key === "signin-shopping-country-chip-v1" ? h.flag : safeDefault,
}));

import { ShoppingCountryChip } from "@mobile/screens/guide/signin/ShoppingCountryChip";

const BODY =
  "You'll see stores and cashback for this country. When you sign up, your account is set to this country.";

function chip() {
  return screen.getByRole("button", {
    name: "Shopping in Thailand. Change country",
  });
}

function openSheet() {
  render(<ShoppingCountryChip />);
  fireEvent.click(chip());
  return screen.getByTestId("shopping-country-sheet");
}

function search(value: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Search country" }), {
    target: { value },
  });
}

beforeEach(() => {
  h.flag = true;
  h.region = "TH";
  h.source = "detected";
  h.setRegion.mockReset();
});

describe("ShoppingCountryChip", () => {
  it("given the flag on > shows the current country with its flag, as a button", () => {
    render(<ShoppingCountryChip />);
    expect(chip().textContent).toContain("Shopping in");
    expect(chip().textContent).toContain("🇹🇭");
    expect(chip().textContent).toContain("Thailand");
  });

  it("given another region > the chip follows it", () => {
    h.region = "JP";
    render(<ShoppingCountryChip />);
    const button = screen.getByRole("button", {
      name: "Shopping in Japan. Change country",
    });
    expect(button.textContent).toContain("🇯🇵");
  });

  it("given the flag off > renders nothing", () => {
    h.flag = false;
    const { container } = render(<ShoppingCountryChip />);
    expect(screen.queryByRole("button", { name: /Shopping in/ })).toBeNull();
    expect(container.textContent).toBe("");
  });

  it("given a tap > opens 'Where do you shop?' with its line and a search box", () => {
    const sheet = openSheet();
    expect(within(sheet).getByText("Where do you shop?")).toBeTruthy();
    expect(within(sheet).getByText(BODY)).toBeTruthy();
    expect(
      within(sheet).getByRole("textbox", { name: "Search country" }),
    ).toBeTruthy();
  });

  it("given the sheet > the current country is first and ticked, the rest A to Z, Southeast Asia last", () => {
    const sheet = openSheet();
    const radios = within(sheet).getAllByRole("radio");
    const names = radios.map((radio) => radio.getAttribute("aria-label"));
    expect(names[0]).toMatch(/^Thailand ไทย/);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
    expect(names.slice(1, -1)).toEqual([
      "China 中国",
      "Indonesia",
      "Japan 日本",
      "Laos ລາວ",
      "Malaysia",
      "Myanmar မြန်မာ",
      "Philippines Pilipinas",
      "Singapore",
      "Taiwan 台灣",
      "Vietnam Việt Nam",
    ]);
    expect(names.at(-1)).toBe(
      "Southeast Asia, Browse stores from every country",
    );
    for (const radio of radios.slice(1))
      expect(radio.getAttribute("aria-checked")).toBe("false");
    expect(within(sheet).getByText("All countries")).toBeTruthy();
  });

  it("given a detected region > the top row says it came from the device", () => {
    const sheet = openSheet();
    expect(
      within(sheet).getByText("Based on your device settings"),
    ).toBeTruthy();
    expect(
      within(sheet).getAllByRole("radio")[0]?.getAttribute("aria-label"),
    ).toBe("Thailand ไทย, Based on your device settings");
  });

  it("given a region the member picked > no 'device settings' caption", () => {
    h.source = "user";
    const sheet = openSheet();
    expect(
      within(sheet).queryByText("Based on your device settings"),
    ).toBeNull();
    expect(
      within(sheet).getAllByRole("radio")[0]?.getAttribute("aria-label"),
    ).toBe("Thailand ไทย");
  });

  it("given a search in English > keeps only the matching countries", () => {
    const sheet = openSheet();
    search("jap");
    const names = within(sheet)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("aria-label"));
    expect(names).toEqual(["Japan 日本"]);
  });

  it("given a search by the country's own name > finds it", () => {
    const sheet = openSheet();
    search("ລາວ");
    expect(
      within(sheet)
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("aria-label")),
    ).toEqual(["Laos ລາວ"]);
  });

  it("given a search with no match > says so instead of an empty sheet", () => {
    const sheet = openSheet();
    search("zzz");
    expect(within(sheet).queryAllByRole("radio")).toHaveLength(0);
    expect(within(sheet).getByText("No matching countries")).toBeTruthy();
  });

  it("given a country picked > sets the region to its code and closes", async () => {
    const sheet = openSheet();
    fireEvent.click(within(sheet).getByRole("radio", { name: "Japan 日本" }));
    expect(h.setRegion).toHaveBeenCalledTimes(1);
    expect(h.setRegion).toHaveBeenCalledWith("JP");
    await waitFor(() =>
      expect(screen.queryByTestId("shopping-country-sheet")).toBeNull(),
    );
  });

  it("given Southeast Asia picked > sets SEA", () => {
    const sheet = openSheet();
    fireEvent.click(
      within(sheet).getByRole("radio", { name: /^Southeast Asia/ }),
    );
    expect(h.setRegion).toHaveBeenCalledWith("SEA");
  });

  it("given the detected country confirmed > sets it, so it becomes the member's own choice", () => {
    const sheet = openSheet();
    fireEvent.click(within(sheet).getAllByRole("radio")[0]!);
    expect(h.setRegion).toHaveBeenCalledWith("TH");
  });

  it("given Close > closes without changing the region", async () => {
    const sheet = openSheet();
    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByTestId("shopping-country-sheet")).toBeNull(),
    );
    expect(h.setRegion).not.toHaveBeenCalled();
  });

  it("given the sheet opened again > the last search is gone", async () => {
    openSheet();
    search("jap");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByTestId("shopping-country-sheet")).toBeNull(),
    );
    fireEvent.click(chip());
    const sheet = screen.getByTestId("shopping-country-sheet");
    expect(within(sheet).getAllByRole("radio")).toHaveLength(12);
  });

  it("given every country row > it is at least 44 tall", () => {
    const sheet = openSheet();
    for (const radio of within(sheet).getAllByRole("radio")) {
      const minHeight = Number.parseFloat(
        getComputedStyle(radio).minHeight || "0",
      );
      const height = Number.parseFloat(getComputedStyle(radio).height || "0");
      expect(Math.max(minHeight, height)).toBeGreaterThanOrEqual(44);
    }
  });
});
