import { createElement } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// #3670 s3c-1: the /auth/line-callback route reads "did this document ARRIVE
// with LIFF return parameters" once, when its module is evaluated, and keeps that
// fact. Expo Router can clean the address bar before the route renders, so the
// fact must not be read again. Here the address bar already holds a LIFF code
// return when the route module is first imported (vi.hoisted runs before the
// imports), and the test cleans the bar before it renders, as the router does.
// The other arrival value, false, is pinned in
// customer-line-proof-callback.render.test.tsx.

vi.hoisted(() => {
  window.history.pushState(
    {},
    "",
    "/auth/line-callback?intent=proof&code=one-time-code&state=s1&liffClientId=2008237916",
  );
});

const routerState = vi.hoisted(() => ({
  params: { intent: "proof" } as Record<string, string>,
}));

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<
    typeof import("../test-support/expoRouterStub")
  >("../test-support/expoRouterStub");
  return {
    ...actual,
    useLocalSearchParams: () => routerState.params,
    useRouter: () => ({ ...actual.router, replace: vi.fn() }),
  };
});

const flow = vi.hoisted(() => ({
  complete: vi.fn(),
}));

vi.mock("@mobile/auth/lineProofFlow", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/auth/lineProofFlow")
  >("@mobile/auth/lineProofFlow");
  return {
    ...actual,
    abandonLineProof: vi.fn(),
    runLineProofReturnOnce: (...args: unknown[]) => flow.complete(...args),
  };
});

vi.mock("@mobile/screens/CustomerLineAuthCallbackScreen", async () => {
  const { createElement: h } = await import("react");
  return {
    CustomerLineAuthCallbackScreen: () =>
      h("div", { "data-testid": "sign-in-or-link-callback-screen" }),
  };
});

import LineAuthCallbackRoute from "../../app/auth/line-callback";

describe("the /auth/line-callback route, a document that arrived with LIFF return parameters", () => {
  afterEach(() => {
    window.sessionStorage.clear();
    vi.unstubAllEnvs();
  });

  it("tells the proof flow it is a code load, even after the address bar was cleaned before the render", async () => {
    vi.stubEnv("EXPO_PUBLIC_LIFF_PROOF_ID", "2008237916-PROOF001");
    flow.complete.mockReturnValue(new Promise(() => undefined));
    // What Expo Router does before the route renders.
    window.history.replaceState({}, "", "/auth/line-callback?intent=proof");
    expect(window.location.search).toBe("?intent=proof");

    render(createElement(LineAuthCallbackRoute));
    await act(async () => undefined);

    expect(flow.complete).toHaveBeenCalledTimes(1);
    expect(flow.complete).toHaveBeenCalledWith({
      arrivedWithReturnParams: true,
    });
  });
});
