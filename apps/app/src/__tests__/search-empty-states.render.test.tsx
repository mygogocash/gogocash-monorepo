import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// Same seam the sibling search render suite mocks (expo-localization needs the
// native `expo` global that does not exist under happy-dom).
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { webHomeSearchPopularPanel } from "@mobile/design/webDesignParity";
import { SearchResultsSections } from "@mobile/screens/search/SearchResultsSections";

// #1864 — a bare <Text> served both the error and the no-results answers, so a
// backend outage read exactly like a typo. The section adopts the shared
// CustomerRouteState: no-results is an empty state (search is ALWAYS
// no-results — a member searching has offers to search over, so "zero" would
// be a lie), and an error is an error, with a retry that actually retries.
function renderSections(
  props: Partial<Parameters<typeof SearchResultsSections>[0]>,
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(SearchResultsSections, {
        matches: [],
        query: "vitamin",
        status: "ready",
        ...props,
      }),
    ),
  );
}

describe("search results — no-results vs error (#1864)", () => {
  it("no-results > shows the shared empty state with the parity copy", () => {
    renderSections({ matches: [], status: "ready" });
    expect(screen.getByTestId("search-no-results")).toBeTruthy();
    expect(screen.getByText("No matches found")).toBeTruthy();
    expect(screen.getByText(webHomeSearchPopularPanel.noMatches)).toBeTruthy();
    // An outage answer must not leak into the typo answer.
    expect(
      screen.queryByText("Search is temporarily unavailable. Try again in a moment."),
    ).toBeNull();
  });

  it("error > shows the shared error state with a retry action", () => {
    renderSections({ status: "error" });
    expect(screen.getByTestId("search-error")).toBeTruthy();
    expect(
      screen.getByText("Search is temporarily unavailable. Try again in a moment."),
    ).toBeTruthy();
    expect(screen.getByText("Try again")).toBeTruthy();
    // The typo answer must not stack under the outage answer.
    expect(screen.queryByText(webHomeSearchPopularPanel.noMatches)).toBeNull();
  });

  it("error > retry re-asks the offer-search query", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    renderSections({ status: "error" }, queryClient);

    fireEvent.click(screen.getByText("Try again"));

    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ["offer-search"] }),
    );
  });

  it("loading > keeps the inline searching hint, not a full state card", () => {
    renderSections({ status: "loading" });
    expect(screen.getByText("Searching brands and shops…")).toBeTruthy();
    expect(screen.queryByTestId("search-error")).toBeNull();
    expect(screen.queryByTestId("search-no-results")).toBeNull();
  });
});
