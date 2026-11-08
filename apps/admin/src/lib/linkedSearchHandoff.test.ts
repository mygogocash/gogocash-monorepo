// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LINKED_SEARCH_PARKED_MAX,
  linkedSearchHref,
  memberListSearchHref,
  readLinkedSearch,
  readMemberListSearch,
} from "@/lib/linkedSearchHandoff";

/**
 * #5796 (slice 1 review L4): Find linked records takes a typed search without
 * putting it in the address. An exact ID still travels as `?q=<id>`; anything
 * else (an email, a phone number, a name, an order number, digits that may be
 * a phone) is parked in this tab's memory and the address carries only a
 * random reference.
 */

function paramsOf(href: string): URLSearchParams {
  return new URL(href, "http://admin.test").searchParams;
}

/**
 * References drawn from bytes 0xaa to 0xff only, so a reference holds no
 * digit and a test can say no digit of the search reached the address.
 */
function letterOnlyReferences() {
  let next = 0xaa;
  vi.stubGlobal("crypto", {
    getRandomValues<T extends ArrayBufferView>(array: T): T {
      const bytes = new Uint8Array(array.buffer);
      bytes.fill(next);
      next = next === 0xff ? 0xaa : next + 1;
      return array;
    },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("linkedSearchHref", () => {
  it.each([
    ["a member, payout or claim ID", "66F1C2A9E4B07D3A1C5E8F20"],
    ["a tap ID", "t_66f1c2a9e4b07d3a1c5e8f40"],
  ])("keeps %s in the address, trimmed", (_label, id) => {
    expect(linkedSearchHref(`  ${id} `)).toBe(
      `/ops-search?q=${encodeURIComponent(id)}`,
    );
  });

  it.each([
    ["an email", "somchai+th@example.com", ["somchai", "example"]],
    ["a phone number", "+66 81 234 5678", ["812", "5678", "66"]],
    ["a national phone number", "0812345678", ["0812", "5678"]],
    ["digits that may be a phone", "5001", ["5001"]],
    ["an order number", "LZD-555", ["LZD", "555"]],
    ["a name", "Somchai Jaidee", ["Somchai", "Jaidee"]],
  ])(
    "never puts %s in the address, and hands it to the page",
    (_label, typed, parts) => {
      letterOnlyReferences();
      const href = linkedSearchHref(`  ${typed}  `);
      expect(href).toMatch(/^\/ops-search\?ref=[0-9a-f]{16}$/);
      for (const part of parts) expect(href).not.toContain(part);
      expect(readLinkedSearch(paramsOf(href))).toEqual({
        q: typed,
        lost: false,
      });
    },
  );

  it("gives the same search the same reference, and another search another", () => {
    const first = linkedSearchHref("nok@example.com");
    expect(linkedSearchHref(" nok@example.com ")).toBe(first);
    expect(linkedSearchHref("mali@example.com")).not.toBe(first);
  });

  it("opens the page with no search for an empty box", () => {
    expect(linkedSearchHref("   ")).toBe("/ops-search");
  });

  it(`keeps only the latest ${LINKED_SEARCH_PARKED_MAX} searches; an older one is lost`, () => {
    const oldest = linkedSearchHref("first@example.com");
    for (let n = 0; n < LINKED_SEARCH_PARKED_MAX; n += 1) {
      linkedSearchHref(`member${n}@example.com`);
    }
    expect(readLinkedSearch(paramsOf(oldest))).toEqual({ q: "", lost: true });
    const newest = linkedSearchHref("newest@example.com");
    expect(readLinkedSearch(paramsOf(newest)).q).toBe("newest@example.com");
  });

  it("parks nothing on the server, where memory is shared by every admin", () => {
    vi.stubGlobal("window", undefined);
    expect(linkedSearchHref("server@example.com")).toBe("/ops-search");
    expect(linkedSearchHref("66f1c2a9e4b07d3a1c5e8f20")).toBe(
      "/ops-search?q=66f1c2a9e4b07d3a1c5e8f20",
    );
  });
});

describe("readLinkedSearch", () => {
  it("reads an exact-ID address, and an older address that still holds the search", () => {
    expect(
      readLinkedSearch(new URLSearchParams("q=66f1c2a9e4b07d3a1c5e8f20")),
    ).toEqual({ q: "66f1c2a9e4b07d3a1c5e8f20", lost: false });
    expect(readLinkedSearch(new URLSearchParams("q=+LZD-555+"))).toEqual({
      q: "LZD-555",
      lost: false,
    });
  });

  it("says a search is lost when its reference is not in this tab (a reload, a new tab)", () => {
    expect(
      readLinkedSearch(new URLSearchParams("ref=0123456789abcdef")),
    ).toEqual({ q: "", lost: true });
  });

  it("reads no search from an empty or missing address", () => {
    expect(readLinkedSearch(new URLSearchParams(""))).toEqual({
      q: "",
      lost: false,
    });
    expect(readLinkedSearch(null)).toEqual({ q: "", lost: false });
  });
});

/**
 * #5862 P-L4: the top search also opens the Members and MyCashback lists with
 * what was typed (`/users?search=`, `/users/mycashback?search=`). Same rule as
 * Find linked records: an exact ID stays as `?search=<id>`; anything else is
 * parked in this tab's memory under `?ref=`.
 */
describe.each(["/users", "/users/mycashback"] as const)(
  "memberListSearchHref(%s)",
  (path) => {
    it("keeps an exact member ID in the address as ?search=", () => {
      expect(memberListSearchHref(path, " 66f1c2a9e4b07d3a1c5e8f20 ")).toBe(
        `${path}?search=66f1c2a9e4b07d3a1c5e8f20`,
      );
    });

    it.each([
      ["an email", "prajuabmon@gmail.com", ["prajuabmon", "gmail"]],
      ["a phone number", "+66 81 234 5678", ["812", "5678", "66"]],
      ["a national phone number", "0812345678", ["0812", "5678"]],
      ["a name", "Somchai Jaidee", ["Somchai", "Jaidee"]],
    ])(
      "never puts %s in the address, and the list reads it back",
      (_label, typed, parts) => {
        letterOnlyReferences();
        const href = memberListSearchHref(path, `  ${typed}  `);
        expect(href).toMatch(new RegExp(`^${path}\\?ref=[0-9a-f]{16}$`));
        expect(href).not.toContain("search=");
        for (const part of parts) expect(href).not.toContain(part);
        expect(readMemberListSearch(paramsOf(href))).toEqual({
          search: typed,
          lost: false,
        });
      },
    );

    it("opens the list with no search for an empty box, and parks nothing on the server", () => {
      expect(memberListSearchHref(path, "  ")).toBe(path);
      vi.stubGlobal("window", undefined);
      expect(memberListSearchHref(path, "server@example.com")).toBe(path);
    });
  },
);

describe("readMemberListSearch", () => {
  it("reads ?search= as written: an ID, or an older link that still holds the text", () => {
    expect(
      readMemberListSearch(
        new URLSearchParams("search=66f1c2a9e4b07d3a1c5e8f20"),
      ),
    ).toEqual({ search: "66f1c2a9e4b07d3a1c5e8f20", lost: false });
    expect(
      readMemberListSearch(new URLSearchParams("search=+somchai+")),
    ).toEqual({ search: "somchai", lost: false });
  });

  it("says a parked search is lost after a reload or in a new tab", () => {
    expect(
      readMemberListSearch(new URLSearchParams("ref=0123456789abcdef")),
    ).toEqual({ search: "", lost: true });
    expect(readMemberListSearch(null)).toEqual({ search: "", lost: false });
  });

  it("shares the tab's parked searches with Find linked records, one reference per search", () => {
    const linked = linkedSearchHref("nok@example.com");
    const list = memberListSearchHref("/users", "nok@example.com");
    expect(paramsOf(list).get("ref")).toBe(paramsOf(linked).get("ref"));
  });
});
