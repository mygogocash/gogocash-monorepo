import { afterEach, describe, expect, it, vi } from "vitest";

import { environmentManager } from "@tanstack/react-query";

import { getQueryClient } from "./queryClient";

/**
 * Pins the server/browser split.
 *
 * `'use client'` does not mean browser-only — this module is evaluated in the
 * Node server bundle during SSR, so a module-level singleton would be shared by
 * every operator's render for the life of the server process. With
 * `refetchOnMount: false` and a two minute `staleTime`, a shared server cache
 * would serve one operator's withdrawal and dashboard data into another
 * operator's initial HTML rather than refetching it.
 *
 * The property under test is therefore an identity one: NEVER reuse a client on
 * the server, ALWAYS reuse it in the browser.
 */
describe("getQueryClient", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("given the server > then every call returns a distinct client", () => {
    vi.spyOn(environmentManager, "isServer").mockReturnValue(true);

    const first = getQueryClient();
    const second = getQueryClient();

    expect(first).not.toBe(second);
  });

  it("given the browser > then calls share one client", () => {
    vi.spyOn(environmentManager, "isServer").mockReturnValue(false);

    const first = getQueryClient();
    const second = getQueryClient();

    expect(first).toBe(second);
  });

  // The leak this guards: a browser client must never be handed out to a
  // server render, which is what a bare module-level singleton would do.
  it("given a browser client already created > then the server still gets its own", () => {
    vi.spyOn(environmentManager, "isServer").mockReturnValue(false);
    const browserClient = getQueryClient();

    vi.spyOn(environmentManager, "isServer").mockReturnValue(true);
    const serverClient = getQueryClient();

    expect(serverClient).not.toBe(browserClient);
  });

  it("preserves the read-query defaults on whichever client it hands back", () => {
    vi.spyOn(environmentManager, "isServer").mockReturnValue(true);

    const defaults = getQueryClient().getDefaultOptions().queries;

    expect(defaults).toMatchObject({
      refetchOnWindowFocus: false,
      refetchOnMount: false,
      refetchOnReconnect: false,
      staleTime: 1000 * 60 * 2,
      gcTime: 1000 * 60 * 30,
    });
  });
});
