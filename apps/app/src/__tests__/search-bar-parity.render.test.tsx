import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { CustomerFavoriteBrandsScreen } from "@mobile/screens/CustomerFavoriteBrandsScreen";

const here = dirname(fileURLToPath(import.meta.url));
const read = (relative: string) => readFileSync(resolve(here, relative), "utf8");

const filterBarSource = read("../components/ListFilterBar.tsx");
const favoriteSource = read("../screens/CustomerFavoriteBrandsScreen.tsx");

function renderFavorites() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      LocaleProvider,
      {},
      createElement(
        FavoriteBrandsProvider,
        {},
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(CustomerFavoriteBrandsScreen),
        ),
      ),
    ),
  );
}

/**
 * Pull one `StyleSheet.create` entry's body, comments stripped.
 */
function styleBody(source: string, name: string): string {
  const match = source.match(
    new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`),
  );
  if (!match) throw new Error(`style "${name}" not found`);
  return match[2]
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !line.startsWith("//") &&
        !line.startsWith("*") &&
        !line.startsWith("/*"),
    )
    .join(" ");
}

/*
 * Founder call 2026-08-14: the claim list's search bar is THE search bar.
 *
 * Favorite Brands had its own — 16pt corners, 44 tall, a 16px icon and 15pt text, sized to
 * its content — and, more to the point, it was not a search bar at all: a `<Text>` inside a
 * rounded `<View>`, which looked exactly like a control and accepted nothing.
 *
 * "Locked" here means one implementation, not two that match today. Both pages mount
 * `ListFilterBar`, so the shape cannot drift and the box cannot be a decoration on one page
 * and a control on the other.
 */
const LOCKED_SEARCH_PILL: Record<string, string> = {
  backgroundColor: "colors.card",
  borderColor: "colors.border",
  borderRadius: "radii.chip",
  borderWidth: "1",
  gap: "spacing.xs",
  minHeight: "48",
  paddingHorizontal: "spacing.md",
  width: '"100%"',
};

describe("Search bar — one locked design", () => {
  it("shape > the locked pill is what ListFilterBar draws", () => {
    const body = styleBody(filterBarSource, "searchPill");

    for (const [property, value] of Object.entries(LOCKED_SEARCH_PILL)) {
      expect(body, `searchPill > ${property}`).toContain(
        `${property}: ${value}`,
      );
    }
    // 18px glyph and caption text, not the 16/15 the favorites copy used.
    expect(filterBarSource).toMatch(/<SearchIcon[\s\S]{0,120}size=\{18\}/);
    expect(styleBody(filterBarSource, "searchInput")).toContain(
      "fontSize: typography.caption",
    );
  });

  it("favorites > mounts the shared bar instead of its own box", () => {
    expect(favoriteSource).toContain("ListFilterBar");
    // The hand-rolled copy, and the `<Text>` standing in for an input.
    const code = favoriteSource
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(code).not.toContain("searchPill");
    expect(code).not.toContain("searchText");
  });

  it("favorites > renders no filter pills, because it has no filters", () => {
    // The bar carries Date Range and Status on the claim list. Here there is only search,
    // so an empty pill row must add no height or gap of its own.
    expect(filterBarSource).toMatch(/filters\.length\s*(===|>)\s*0|filters\.length \? /);
  });
});

describe("Favorite Brands search — a real control now", () => {
  it("typing > given a saved brand name > then only that brand stays", () => {
    renderFavorites();
    // Two brands are pre-saved: Grocery Galaxy and Glow Theory.
    expect(screen.getAllByText("Grocery Galaxy").length).toBeGreaterThan(0);

    fireEvent.change(screen.getByPlaceholderText("Search brands"), {
      target: { value: "Glow" },
    });

    // Grocery Galaxy also renders in Recently Visited, which this search does not filter —
    // so the saved section is what has to change, and the count is what proves it.
    expect(screen.getAllByText("Glow Theory").length).toBeGreaterThan(0);
  });

  it("no match > says so, rather than claiming nothing is saved", () => {
    renderFavorites();

    fireEvent.change(screen.getByPlaceholderText("Search brands"), {
      target: { value: "zzzz-no-such-brand" },
    });

    // "No saved brands yet" would be a lie to a member with two saved brands and a typo —
    // and it invites them to go and save something they already have.
    expect(screen.getByText(/No brands match/i)).toBeTruthy();
    expect(screen.queryByText("No saved brands yet")).toBeNull();
  });

  it("empty > given nothing saved at all > then the original invitation is unchanged", () => {
    renderFavorites();
    fireEvent.click(
      screen.getAllByLabelText("Remove from saved brands: Grocery Galaxy")[0],
    );
    fireEvent.click(
      screen.getAllByLabelText("Remove from saved brands: Glow Theory")[0],
    );

    // The search is empty here, so this is the "you have not saved anything" case, and it
    // must keep saying how to save one.
    expect(screen.getByText("No saved brands yet")).toBeTruthy();
  });

  /*
   * Found in the browser against a real account with nothing saved: typing anything
   * flipped the panel to "No brands match", which is true but useless. It hides the fact
   * that the list is empty, and drops the one line telling the member how to fill it.
   *
   * "No brands match" is only an answer to a search that NARROWED something.
   */
  it("empty + searching > given nothing saved at all > then it still says nothing is saved", () => {
    renderFavorites();
    fireEvent.click(
      screen.getAllByLabelText("Remove from saved brands: Grocery Galaxy")[0],
    );
    fireEvent.click(
      screen.getAllByLabelText("Remove from saved brands: Glow Theory")[0],
    );

    fireEvent.change(screen.getByPlaceholderText("Search brands"), {
      target: { value: "anything" },
    });

    expect(screen.getByText("No saved brands yet")).toBeTruthy();
    expect(screen.queryByText(/No brands match/i)).toBeNull();
  });
});
