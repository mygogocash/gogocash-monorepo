// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import CountryPicker from "./CountryPicker";

const TABS = [
  { code: "TH", name: "Thailand" },
  { code: "SG", name: "Singapore" },
];
const MORE = [
  { code: "VN", name: "Vietnam" },
  { code: "JP", name: "Japan" },
];

afterEach(cleanup);

/** The picker beside a control that is not part of it. */
function renderPicker() {
  render(
    <>
      <button type="button">Outside</button>
      <CountryPicker
        tabs={TABS}
        more={MORE}
        countUnit={{ one: "brand", many: "brands" }}
        current="TH"
      />
    </>,
  );
  return {
    more: screen.getByRole("button", { name: "More countries" }),
    outside: screen.getByRole("button", { name: "Outside" }),
  };
}

/**
 * Opens the menu and returns its search box, which takes focus as the menu
 * opens. Checking that first keeps the tests below from passing on a menu that
 * never had focus.
 */
function openMenu(more: HTMLElement) {
  fireEvent.click(more);
  const menu = screen.getByRole("dialog", { name: "Pick a country" });
  const search = within(menu).getByRole("searchbox", {
    name: "Search countries",
  });
  expect(document.activeElement).toBe(search);
  return { menu, search };
}

describe("Brands CountryPicker: where focus goes when the menu closes (#5307 C3)", () => {
  it("given Escape in the search box > then the menu closes and focus is back on More countries, not the page", () => {
    const { more } = renderPicker();
    const { search } = openMenu(more);

    fireEvent.keyDown(search, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(more);
  });

  it("given a country picked from the menu > then the menu closes and focus is on the button, not the page", () => {
    const { more } = renderPicker();
    const { menu } = openMenu(more);
    const vietnam = within(menu).getByRole("link", { name: /Vietnam/ });
    // A real anchor would make happy-dom navigate; the page's router does that.
    vietnam.addEventListener("click", (event) => event.preventDefault());

    fireEvent.click(vietnam);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it("given the admin moved focus to another control and then pressed Escape > then the menu closes and focus stays there", () => {
    const { more, outside } = renderPicker();
    openMenu(more);
    outside.focus();

    fireEvent.keyDown(outside, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(outside);
  });

  it("given a press outside the menu > then it closes and focus is not pulled to the button", () => {
    const { more, outside } = renderPicker();
    openMenu(more);
    outside.focus();

    fireEvent.pointerDown(outside);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(outside);
  });
});
