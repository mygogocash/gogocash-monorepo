import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchAppChrome,
  resetAppChromeCacheForTests,
  subscribeAppChrome,
} from "@mobile/navigation/appChrome";

/*
 * fetchAppChrome can be reached from a render body (CustomerShellProvider's
 * launch-variant read asks the shell source, which starts the fetch). Its
 * subscribers are other components (useAppChromeStatus), so it must never
 * notify them synchronously: React reports that as "Cannot update a component
 * while rendering a different component".
 */
afterEach(() => {
  resetAppChromeCacheForTests();
});

describe("fetchAppChrome > subscriber notifications", () => {
  it("given no API URL > then subscribers hear the answer after the call returns, not during it", async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeAppChrome("TH", listener);

    const pending = fetchAppChrome("", fetch, "TH");
    expect(listener).not.toHaveBeenCalled();

    await pending;
    expect(listener).toHaveBeenCalled();
    unsubscribe();
  });

  it("given a transport that throws synchronously > then subscribers are still notified asynchronously", async () => {
    const listener = vi.fn();
    const unsubscribe = subscribeAppChrome("TH", listener);
    const throwingFetch = (() => {
      throw new Error("no network stack");
    }) as unknown as typeof fetch;

    const pending = fetchAppChrome("https://api.example", throwingFetch, "TH");
    expect(listener).not.toHaveBeenCalled();

    await pending;
    expect(listener).toHaveBeenCalled();
    unsubscribe();
  });
});
