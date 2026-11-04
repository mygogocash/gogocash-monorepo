// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import type { FormEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveGlobalSearchHref } from "@/lib/globalDashboardSearch";

const api = vi.hoisted(() => ({
  getUsers: vi.fn(),
  getOffers: vi.fn(),
  getWithdraws: vi.fn(),
  listMyCashbackUsers: vi.fn(),
  universalSearch: vi.fn(),
  push: vi.fn(),
}));

vi.mock("@/hooks/useApi", () => ({
  useApi: () => ({
    getUsers: api.getUsers,
    getOffers: api.getOffers,
    getWithdraws: api.getWithdraws,
  }),
}));

vi.mock("@/lib/api/myCashbackUsersApi", () => ({
  listMyCashbackUsers: api.listMyCashbackUsers,
}));

// Keep the real query helpers (the catalog search imports them); only the
// network call is replaced.
vi.mock("@/lib/api/universalSearchApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/universalSearchApi")>()),
  universalSearch: api.universalSearch,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: api.push }),
}));

import { useGlobalAdminSearch } from "./useGlobalAdminSearch";

const USER = { _id: "652a3ed1d92d82000b8b5035", email: "a@example.com" };

beforeEach(() => {
  vi.useFakeTimers();
  for (const fn of Object.values(api)) fn.mockReset();
  api.getUsers.mockResolvedValue({ data: [USER] });
  api.getOffers.mockResolvedValue({ data: [] });
  api.getWithdraws.mockResolvedValue({ data: [] });
  api.listMyCashbackUsers.mockResolvedValue({ data: [] });
});

// vitest globals are off, so testing-library never registers its own cleanup.
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Let the debounce fire and the settled search land. */
async function settle(ms = 300) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("useGlobalAdminSearch", () => {
  it("given quick typing > then searches once, for the last text, after the debounce", async () => {
    const { result } = renderHook(() => useGlobalAdminSearch());

    act(() => result.current.setSearchQuery("a"));
    await settle(100);
    act(() => result.current.setSearchQuery("ab"));
    await settle(100);
    act(() => result.current.setSearchQuery("abc"));
    expect(api.getUsers).not.toHaveBeenCalled();

    await settle();

    expect(api.getUsers).toHaveBeenCalledTimes(1);
    expect(api.getUsers).toHaveBeenCalledWith({
      search: "abc",
      limit: 5,
      page: 1,
    });
    expect(result.current.previewOpen).toBe(true);
    expect(result.current.searchLoading).toBe(false);
    expect(result.current.previewResults.users).toEqual([USER]);
  });

  it("given a submit > then routes to resolveGlobalSearchHref and closes the preview", async () => {
    const { result } = renderHook(() => useGlobalAdminSearch());

    act(() => result.current.setSearchQuery("  abc  "));
    await settle();
    const expected = resolveGlobalSearchHref(
      "abc",
      result.current.previewResults,
    );

    const preventDefault = vi.fn();
    act(() =>
      result.current.onSubmit({ preventDefault } as unknown as FormEvent),
    );

    expect(preventDefault).toHaveBeenCalled();
    expect(api.push).toHaveBeenCalledWith(expected);
    expect(expected).toBe(`/users?highlight=${USER._id}`);
    expect(result.current.previewOpen).toBe(false);
  });

  it("given an empty submit > then stays put", () => {
    const { result } = renderHook(() => useGlobalAdminSearch());
    act(() =>
      result.current.onSubmit({
        preventDefault: vi.fn(),
      } as unknown as FormEvent),
    );
    expect(api.push).not.toHaveBeenCalled();
  });

  it("given the text is cleared > then the preview closes without a search", async () => {
    const { result } = renderHook(() => useGlobalAdminSearch());
    act(() => result.current.setSearchQuery("abc"));
    await settle();
    expect(result.current.previewOpen).toBe(true);

    act(() => result.current.setSearchQuery("   "));
    await settle();

    expect(api.getUsers).toHaveBeenCalledTimes(1);
    expect(result.current.previewOpen).toBe(false);
    expect(result.current.previewResults.users).toEqual([]);
  });

  it("given a press outside the search box > then the preview closes", () => {
    const { result } = renderHook(() => useGlobalAdminSearch());
    act(() => result.current.setPreviewOpen(true));

    act(() => {
      document.body.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true }),
      );
    });

    expect(result.current.previewOpen).toBe(false);
  });
});
