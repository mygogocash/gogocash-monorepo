// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { linkedSearchHref } from "@/lib/linkedSearchHandoff";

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
