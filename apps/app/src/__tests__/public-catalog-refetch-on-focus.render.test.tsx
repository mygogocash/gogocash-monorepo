import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const refetchPublicCatalogResources = vi.fn().mockResolvedValue(undefined);

vi.mock("@mobile/account/accountResourcePrefetch", () => ({
  refetchPublicCatalogResources: (...args: unknown[]) =>
    refetchPublicCatalogResources(...args),
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api-staging.gogocash.co",
  }),
}));

import { PublicCatalogRefetchOnFocus } from "@mobile/providers/PublicCatalogRefetchOnFocus";

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => state === "hidden",
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("PublicCatalogRefetchOnFocus on web", () => {
  afterEach(() => {
    refetchPublicCatalogResources.mockClear();
  });

  it("refetches the public catalogue once per tab return, not twice", () => {
    // react-native-web drives AppState from visibilitychange, so the native
    // AppState listener and the web visibility listener both fired: every
    // tab switch fetched all ten catalogue resources twice.
    const client = new QueryClient();
    render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(PublicCatalogRefetchOnFocus),
      ),
    );

    act(() => setVisibility("hidden"));
    act(() => setVisibility("visible"));

    expect(refetchPublicCatalogResources).toHaveBeenCalledTimes(1);
  });
});
