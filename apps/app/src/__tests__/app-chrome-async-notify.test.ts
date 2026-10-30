import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchAppChrome,
  resetAppChromeCacheForTests,
} from "@mobile/navigation/appChrome";

/*
 * A reader of fetchAppChrome must never hear its answer during the call: if
 * the call is reached from a render body, an answer delivered there updates
 * other components mid-render, which React reports as "Cannot update a
 * component while rendering a different component". Here the only channel is
 * the returned promise (useAppChromeStatus starts the fetch in an effect and
 * applies the answer in `.then`); there is no subscriber set and no launch
 * shell source (see CustomerShellProvider.tsx). These pin that the call never
 * answers, and never throws, synchronously.
 */
afterEach(() => {
  resetAppChromeCacheForTests();
});

describe("fetchAppChrome > asynchronous answers", () => {
  it("given no API URL > then the caller hears the answer after the call returns, not during it", async () => {
    const heard = vi.fn();

    const pending = fetchAppChrome("", fetch, "TH").then(heard);
    expect(heard).not.toHaveBeenCalled();

    await pending;
    expect(heard).toHaveBeenCalledWith(undefined);
  });

  it("given a transport that throws synchronously > then the call does not throw and the caller still hears last-good asynchronously", async () => {
    const heard = vi.fn();
    const throwingFetch = (() => {
      throw new Error("no network stack");
    }) as unknown as typeof fetch;

    const pending = fetchAppChrome(
      "https://api.example",
      throwingFetch,
      "TH",
    ).then(heard);
    expect(heard).not.toHaveBeenCalled();

    await pending;
    expect(heard).toHaveBeenCalledWith(undefined);
  });
});
