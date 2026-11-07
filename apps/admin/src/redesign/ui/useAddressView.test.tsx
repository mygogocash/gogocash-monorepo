// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import { address, lagAddress, startAt } from "../testing/addressHistory";
import { useAddressView } from "./useAddressView";

function renderAddress(href: string) {
  startAt(href);
  return renderHook(() => useAddressView());
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useAddressView: reading the address", () => {
  it("reads page and the open record from the address", () => {
    const { result } = renderAddress(
      "/withdraw?status=pending&page=3&open=w-7",
    );
    expect(result.current.page).toBe(3);
    expect(result.current.openId).toBe("w-7");
    expect(result.current.params.get("status")).toBe("pending");
  });

  it("with no page or record > page 1 and nothing open", () => {
    const { result } = renderAddress("/withdraw");
    expect(result.current.page).toBe(1);
    expect(result.current.openId).toBeNull();
  });

  it.each([["0"], ["-2"], ["abc"], ["1.5"], ["2e3"], [" 2"], ["1000001"]])(
    "a bad page %j > page 1, removed from the address in place",
    (bad) => {
      const before = window.history.length;
      const { result } = renderAddress(
        `/withdraw?status=pending&page=${encodeURIComponent(bad)}`,
      );
      expect(result.current.page).toBe(1);
      expect(address()).toBe("/withdraw?status=pending");
      expect(window.history.length).toBe(before);
    },
  );

  it("page 1 is the default, so the address drops it", () => {
    const { result } = renderAddress("/withdraw?page=1");
    expect(result.current.page).toBe(1);
    expect(address()).toBe("/withdraw");
  });

  it.each([
    ["an email", "somchai@example.com"],
    ["a phone", "+66812345678"],
    ["markup", "<script>"],
    ["a name with a space", "Somchai P"],
    ["an id over 64 characters", "a".repeat(65)],
  ])(
    "a record that is not an id (%s) > nothing opens, and it leaves the address",
    (_what, bad) => {
      const { result } = renderAddress(
        `/withdraw?page=2&open=${encodeURIComponent(bad)}`,
      );
      expect(result.current.openId).toBeNull();
      expect(address()).toBe("/withdraw?page=2");
    },
  );
});

describe("useAddressView: filters and page rewrite this entry", () => {
  it("replace(patch) sets and removes keys with no new history entry, and page 1 is dropped", () => {
    const { result } = renderAddress("/withdraw?status=pending&page=4");
    const before = window.history.length;
    act(() => result.current.replace({ page: 5 }));
    expect(address()).toBe("/withdraw?status=pending&page=5");
    expect(result.current.page).toBe(5);
    act(() => result.current.replace({ status: null, method: "bank" }));
    expect(address()).toBe("/withdraw?page=5&method=bank");
    const writes = vi.spyOn(window.history, "replaceState");
    act(() => result.current.replace({ page: 1, method: "" }));
    expect(address()).toBe("/withdraw");
    // One write straight to the default, never `page=1` first.
    expect(writes.mock.calls.map(([, , url]) => url)).toEqual(["/withdraw"]);
    expect(window.history.length).toBe(before);
  });

  it("replace(href) rewrites the entry to that address", () => {
    const { result } = renderAddress("/withdraw?page=4&open=w-1");
    const before = window.history.length;
    act(() => result.current.replace("/withdraw?status=returned"));
    expect(address()).toBe("/withdraw?status=returned");
    expect(result.current.openId).toBeNull();
    expect(window.history.length).toBe(before);
  });

  it("each write hands history a state of its own, never history.state with Next's mark", () => {
    const { result } = renderAddress("/withdraw");
    // What Next's router leaves on an entry it wrote.
    window.history.replaceState(
      { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: {} },
      "",
      "/withdraw",
    );
    const replace = vi.spyOn(window.history, "replaceState");
    const push = vi.spyOn(window.history, "pushState");
    act(() => result.current.replace({ page: 2 }));
    act(() => result.current.push("/withdraw?view=pending&tab=review"));
    act(() => result.current.openRecord("w-1"));
    const states = [...replace.mock.calls, ...push.mock.calls].map(
      ([state]) => state as Record<string, unknown> | null,
    );
    expect(states.length).toBe(3);
    for (const state of states) {
      expect(state?.__NA).toBeUndefined();
      expect(state?.__PRIVATE_NEXTJS_INTERNALS_TREE).toBeUndefined();
    }
  });

  it("a write that changes nothing writes nothing", () => {
    const { result } = renderAddress("/withdraw?status=pending");
    const replace = vi.spyOn(window.history, "replaceState");
    act(() => result.current.replace({ page: null }));
    act(() => result.current.replace("/withdraw?status=pending"));
    expect(replace).not.toHaveBeenCalled();
  });
});

describe("useAddressView: views and the open record are history entries", () => {
  it("push(href) adds an entry, and Back returns", () => {
    const { result } = renderAddress("/withdraw");
    const before = window.history.length;
    act(() => result.current.push("/withdraw?view=pending&tab=review"));
    expect(window.history.length).toBe(before + 1);
    expect(result.current.params.get("view")).toBe("pending");
    act(() => window.history.back());
    expect(address()).toBe("/withdraw");
    expect(result.current.params.get("view")).toBeNull();
  });

  it("openRecord adds an entry: Back closes the record, and Back again steps to the earlier view", () => {
    const { result } = renderAddress("/withdraw");
    act(() => result.current.push("/withdraw?view=pending&tab=review"));
    const before = window.history.length;
    act(() => result.current.openRecord("w-9"));
    expect(window.history.length).toBe(before + 1);
    expect(address()).toBe("/withdraw?view=pending&tab=review&open=w-9");
    expect(result.current.openId).toBe("w-9");
    act(() => window.history.back());
    expect(result.current.openId).toBeNull();
    expect(address()).toBe("/withdraw?view=pending&tab=review");
    act(() => window.history.back());
    expect(address()).toBe("/withdraw");
  });

  it("opening another record while one is open rewrites that entry, so one Back still closes it", () => {
    const { result } = renderAddress("/withdraw?page=2");
    act(() => result.current.openRecord("w-1"));
    const before = window.history.length;
    act(() => result.current.openRecord("w-2"));
    expect(window.history.length).toBe(before);
    expect(result.current.openId).toBe("w-2");
    act(() => window.history.back());
    expect(result.current.openId).toBeNull();
    expect(address()).toBe("/withdraw?page=2");
  });

  it("openRecord writes only an id: a value that is not one never reaches the address", () => {
    const { result } = renderAddress("/withdraw");
    const before = window.history.length;
    act(() => result.current.openRecord("somchai@example.com"));
    expect(address()).toBe("/withdraw");
    expect(window.history.length).toBe(before);
  });

  it("closeRecord after openRecord steps Back, so no extra entry is left", () => {
    const { result } = renderAddress("/withdraw?status=pending");
    act(() => result.current.openRecord("w-3"));
    const back = vi.spyOn(window.history, "back");
    act(() => result.current.closeRecord());
    expect(back).toHaveBeenCalledTimes(1);
    expect(result.current.openId).toBeNull();
    expect(address()).toBe("/withdraw?status=pending");
  });

  it("closeRecord on a deep link rewrites the entry without the record and never leaves the page", () => {
    const { result } = renderAddress("/withdraw?page=2&open=w-4");
    const before = window.history.length;
    const back = vi.spyOn(window.history, "back");
    act(() => result.current.closeRecord());
    expect(back).not.toHaveBeenCalled();
    expect(result.current.openId).toBeNull();
    expect(address()).toBe("/withdraw?page=2");
    expect(window.history.length).toBe(before);
  });

  it("closeRecord after the entry was rewritten (a page change) rewrites too, so Back keeps the page change", () => {
    const { result } = renderAddress("/withdraw");
    act(() => result.current.openRecord("w-5"));
    act(() => result.current.replace({ page: 2 }));
    const back = vi.spyOn(window.history, "back");
    act(() => result.current.closeRecord());
    expect(back).not.toHaveBeenCalled();
    expect(address()).toBe("/withdraw?page=2");
  });

  it("a second close while Back is on its way does not step Back twice", () => {
    const { result } = renderAddress("/withdraw");
    act(() => result.current.openRecord("w-6"));
    // A browser answers Back later, with popstate.
    const back = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => undefined);
    act(() => {
      result.current.closeRecord();
      result.current.closeRecord();
    });
    expect(back).toHaveBeenCalledTimes(1);
  });

  it("once Back has landed, the same record opened again closes with Back again", () => {
    const { result } = renderAddress("/withdraw");
    const back = vi.spyOn(window.history, "back");
    act(() => result.current.openRecord("w-7"));
    act(() => result.current.closeRecord());
    act(() => result.current.openRecord("w-7"));
    act(() => result.current.closeRecord());
    expect(back).toHaveBeenCalledTimes(2);
    expect(result.current.openId).toBeNull();
  });

  it("another record opened over a deep-linked one still closes in place, never stepping off the page", () => {
    const { result } = renderAddress("/withdraw?open=w-1");
    act(() => result.current.openRecord("w-2"));
    expect(result.current.openId).toBe("w-2");
    const back = vi.spyOn(window.history, "back");
    act(() => result.current.closeRecord());
    expect(back).not.toHaveBeenCalled();
    expect(address()).toBe("/withdraw");
  });

  it("Close after opening another record still steps Back, so no dead Back step is left", () => {
    const { result } = renderAddress("/withdraw?page=2");
    act(() => result.current.openRecord("w-1"));
    act(() => result.current.openRecord("w-2"));
    const back = vi.spyOn(window.history, "back");
    const replace = vi.spyOn(window.history, "replaceState");
    act(() => result.current.closeRecord());
    expect(back).toHaveBeenCalledTimes(1);
    expect(replace).not.toHaveBeenCalled();
    expect(result.current.openId).toBeNull();
    expect(address()).toBe("/withdraw?page=2");
  });

  it("closeRecord reads the record as closed at once, before the browser answers Back", async () => {
    const { result } = renderAddress("/withdraw?status=pending");
    act(() => result.current.openRecord("w-8"));
    // A browser answers Back a task later, with popstate.
    const realBack = window.history.back.bind(window.history);
    const pending: ReturnType<typeof setTimeout>[] = [];
    vi.spyOn(window.history, "back").mockImplementation(() => {
      pending.push(setTimeout(realBack, 20));
    });
    onTestFinished(() => pending.forEach(clearTimeout));
    act(() => result.current.closeRecord());
    expect(result.current.openId).toBeNull();
    expect(address()).toBe("/withdraw?status=pending&open=w-8");
    await act(() => new Promise((resolve) => setTimeout(resolve, 40)));
    expect(address()).toBe("/withdraw?status=pending");
    expect(result.current.openId).toBeNull();
    // Once Back has landed, the same record opens again.
    act(() => result.current.openRecord("w-8"));
    expect(result.current.openId).toBe("w-8");
  });

  it("closeRecord on a deep link reads the record as closed at once too, before the rewrite lands", async () => {
    const { result } = renderAddress("/withdraw?page=2&open=w-4");
    lagAddress();
    act(() => result.current.closeRecord());
    expect(address()).toBe("/withdraw?page=2");
    expect(result.current.openId).toBeNull();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(result.current.openId).toBeNull();
    // Once the rewrite has landed, the same record opens again.
    act(() => result.current.openRecord("w-4"));
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(result.current.openId).toBe("w-4");
  });

  it("dropRecord drops the record in place only while the address still names it", () => {
    const { result } = renderAddress("/withdraw?page=2&open=w-1");
    const before = window.history.length;
    act(() => result.current.dropRecord("w-9"));
    expect(address()).toBe("/withdraw?page=2&open=w-1");
    act(() => result.current.dropRecord("w-1"));
    expect(address()).toBe("/withdraw?page=2");
    expect(result.current.openId).toBeNull();
    expect(window.history.length).toBe(before);
  });

  it("push to the address already shown adds no entry, as Next's router.push does", () => {
    const { result } = renderAddress("/withdraw?view=pending&tab=review");
    const before = window.history.length;
    act(() => result.current.push("/withdraw?view=pending&tab=review"));
    expect(window.history.length).toBe(before);
    act(() => result.current.push("/withdraw"));
    expect(window.history.length).toBe(before + 1);
  });
});

describe("useAddressView: the address as Next's router hands it over", () => {
  it("params are read-only, as Next's are: a write goes through replace or push", () => {
    const { result } = renderAddress("/withdraw?status=pending");
    // @ts-expect-error Next's ReadonlyURLSearchParams.set takes no arguments.
    expect(() => result.current.params.set("status", "approved")).toThrow();
    expect(address()).toBe("/withdraw?status=pending");
    expect(result.current.params.get("status")).toBe("pending");
  });

  it("in the app the address lands a task after a write: the page reads the old one until then", async () => {
    const { result } = renderAddress("/withdraw");
    lagAddress();
    act(() => result.current.openRecord("w-3"));
    expect(address()).toBe("/withdraw?open=w-3");
    expect(result.current.openId).toBeNull();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(result.current.openId).toBe("w-3");
  });
});
