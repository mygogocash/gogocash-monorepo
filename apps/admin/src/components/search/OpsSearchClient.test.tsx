// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LINKED_SEARCH_NOT_KEPT,
  LINKED_SEARCH_PARKED_MAX,
  linkedSearchHref,
  readLinkedSearch,
} from "@/lib/linkedSearchHandoff";

import OpsSearchClient from "./OpsSearchClient";

/**
 * #5796 (slice 1 review L4): the classic Find linked records page reads the
 * search the top search box hands over in memory, as the redesigned page
 * does, and still reads an exact ID from the address.
 */

const navigation = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

const results = vi.hoisted(() => ({ queries: [] as string[] }));
vi.mock("@/components/search/UniversalSearchResults", () => ({
  default: ({ query }: { query: string }) => {
    results.queries.push(query);
    return <p>results for {query || "nothing"}</p>;
  },
}));

function renderAt(href: string) {
  navigation.search = new URL(href, "http://admin.test").search;
  render(<OpsSearchClient />);
}

afterEach(() => {
  cleanup();
  navigation.search = "";
  results.queries = [];
});

describe("OpsSearchClient (#5796 L4)", () => {
  it("searches what the top search box handed over, though the address does not hold it", () => {
    const href = linkedSearchHref("somchai@example.com");
    expect(href).not.toContain("somchai");
    renderAt(href);
    expect(results.queries.at(-1)).toBe("somchai@example.com");
    expect(screen.getByText(/Results for/)).toHaveTextContent(
      'Results for "somchai@example.com"',
    );
  });

  it("searches an exact ID from the address", () => {
    renderAt("/ops-search?q=66f1c2a9e4b07d3a1c5e8f20");
    expect(results.queries.at(-1)).toBe("66f1c2a9e4b07d3a1c5e8f20");
  });

  // #5862 review L2: the tab keeps only the last LINKED_SEARCH_PARKED_MAX
  // typed searches, so typing in the top search box can drop the one this
  // page opened with while it is still on screen.
  it("keeps the handed-over search when the top search drops it from memory", () => {
    const href = linkedSearchHref("mali.k@example.com");
    navigation.search = new URL(href, "http://admin.test").search;
    const { rerender } = render(<OpsSearchClient />);
    expect(results.queries.at(-1)).toBe("mali.k@example.com");

    for (let n = 0; n < LINKED_SEARCH_PARKED_MAX; n += 1) {
      linkedSearchHref(`typed${n}@example.com`);
    }
    expect(readLinkedSearch(new URLSearchParams(navigation.search)).lost).toBe(
      true,
    );

    rerender(<OpsSearchClient />);
    expect(results.queries.at(-1)).toBe("mali.k@example.com");
    expect(screen.queryByText(LINKED_SEARCH_NOT_KEPT)).toBeNull();
  });

  it("says a search this tab no longer holds was not kept, and searches nothing", () => {
    renderAt("/ops-search?ref=0123456789abcdef");
    expect(
      screen.getByText(
        "The search is not kept in the address, so it is gone after a reload or in a new tab. Type it again.",
      ),
    ).toBeInTheDocument();
    expect(results.queries.at(-1)).toBe("");
  });
});
