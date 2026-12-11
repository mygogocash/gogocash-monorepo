import { createElement, StrictMode } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// #3670 s3c-1: the page LINE returns to after "confirm it's you". The flow
// itself is pinned in line-proof-flow.test.ts; here it answers as each test
// says, so these cases pin what the member sees, the 15 second reveal, and
// that sign-in and link callbacks are never routed to the proof page.

const routerState = vi.hoisted(() => ({
  params: {} as Record<string, string>,
  replace: vi.fn(),
}));

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<
    typeof import("../test-support/expoRouterStub")
  >("../test-support/expoRouterStub");
  return {
    ...actual,
    useLocalSearchParams: () => routerState.params,
    useRouter: () => ({ ...actual.router, replace: routerState.replace }),
  };
});

const flow = vi.hoisted(() => ({
  abandon: vi.fn(),
  complete: vi.fn(),
}));

vi.mock("@mobile/auth/lineProofFlow", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/auth/lineProofFlow")
  >("@mobile/auth/lineProofFlow");
  return {
    ...actual,
    abandonLineProof: (...args: unknown[]) => flow.abandon(...args),
    runLineProofReturnOnce: (...args: unknown[]) => flow.complete(...args),
  };
});

// The route is exercised through its two screens, replaced by markers.
vi.mock("@mobile/screens/CustomerLineAuthCallbackScreen", async () => {
  const { createElement: h } = await import("react");
  return {
    CustomerLineAuthCallbackScreen: () =>
      h("div", { "data-testid": "sign-in-or-link-callback-screen" }),
  };
});

import LineAuthCallbackRoute from "../../app/auth/line-callback";
import {
  STEP_UP_BODY_COPY,
  STEP_UP_ERROR_COPY,
  STEP_UP_SUPPORT_COPY,
} from "@mobile/auth/addSignInProof";
import {
  LINE_PROOF_MARKER_KEY,
  startLineProofMarker,
} from "@mobile/auth/lineWebProof";
import { CustomerLineProofCallbackScreen } from "@mobile/screens/CustomerLineProofCallbackScreen";

const RETURN_PATH = "/profile/verify-phone";

function seedMarker() {
  startLineProofMarker({
    addId: "phone_add",
    ownerScope: "user-a",
    purpose: "phone_add",
    returnPath: RETURN_PATH,
  });
}

describe("CustomerLineProofCallbackScreen", () => {
  beforeEach(() => {
    routerState.params = { intent: "proof" };
    routerState.replace.mockReset();
    flow.abandon.mockReset();
    flow.complete.mockReset();
    flow.abandon.mockResolvedValue(undefined);
    window.sessionStorage.clear();
    seedMarker();
  });

  afterEach(() => {
    vi.useRealTimers();
    window.sessionStorage.clear();
  });

  it("while it waits > shows the title and the add's own words, with no button", () => {
    flow.complete.mockReturnValue(new Promise(() => undefined));

    render(createElement(CustomerLineProofCallbackScreen));

    expect(screen.getByText("Confirm it's you")).toBeTruthy();
    expect(screen.getByText(STEP_UP_BODY_COPY.phone_add)).toBeTruthy();
    expect(screen.queryByText("Start again")).toBeNull();
    expect(flow.complete).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    "the route's arrival fact (%s) is passed to the flow as it is, and the flow is asked once",
    async (arrived) => {
      flow.complete.mockReturnValue(new Promise(() => undefined));

      render(
        createElement(CustomerLineProofCallbackScreen, {
          arrivedWithReturnParams: arrived,
        }),
      );
      await act(async () => undefined);

      expect(flow.complete).toHaveBeenCalledTimes(1);
      expect(flow.complete).toHaveBeenCalledWith({
        arrivedWithReturnParams: arrived,
      });
    },
  );

  it("without a route fact it is a final load, never a code load", async () => {
    flow.complete.mockReturnValue(new Promise(() => undefined));

    render(createElement(CustomerLineProofCallbackScreen));
    await act(async () => undefined);

    expect(flow.complete).toHaveBeenCalledWith({
      arrivedWithReturnParams: false,
    });
  });

  it("while it waits > Start again appears after 15 seconds and not before, and the wait itself clears nothing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    flow.complete.mockReturnValue(new Promise(() => undefined));

    render(createElement(CustomerLineProofCallbackScreen));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(14_999);
    });
    expect(screen.queryByText("Start again")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByText("Start again")).toBeTruthy();
    expect(flow.abandon).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(LINE_PROOF_MARKER_KEY)).not.toBeNull();
    expect(routerState.replace).not.toHaveBeenCalled();
  });

  it("while it waits > tapping Start again clears everything, then goes back to where the add began", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    flow.complete.mockReturnValue(new Promise(() => undefined));
    render(createElement(CustomerLineProofCallbackScreen));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });

    await act(async () => {
      fireEvent.click(screen.getByText("Start again"));
    });

    expect(flow.abandon).toHaveBeenCalledTimes(1);
    expect(routerState.replace).toHaveBeenCalledWith(RETURN_PATH);
    expect(flow.abandon.mock.invocationCallOrder[0]).toBeLessThan(
      routerState.replace.mock.invocationCallOrder[0],
    );
  });

  it("navigating > stays on the waiting view: the page is leaving", async () => {
    flow.complete.mockResolvedValue({ kind: "navigating" });

    render(createElement(CustomerLineProofCallbackScreen));
    await act(async () => undefined);

    expect(screen.getByText(STEP_UP_BODY_COPY.phone_add)).toBeTruthy();
    expect(routerState.replace).not.toHaveBeenCalled();
  });

  it("a proof > soft navigates back to the add, never a hard document load (a hard load drops the held proof)", async () => {
    const hardNavigation = vi.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: {
        ...originalLocation,
        assign: hardNavigation,
        replace: hardNavigation,
      },
    });
    flow.complete.mockResolvedValue({ kind: "proof", returnPath: RETURN_PATH });

    render(createElement(CustomerLineProofCallbackScreen));

    await waitFor(() => {
      expect(routerState.replace).toHaveBeenCalledWith(RETURN_PATH);
    });
    expect(routerState.replace).toHaveBeenCalledTimes(1);
    expect(hardNavigation).not.toHaveBeenCalled();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: originalLocation,
    });
  });

  it.each([
    ["expired", STEP_UP_ERROR_COPY.FRESH_SIGN_IN_REQUIRED, "Start again"],
    // No session, or another account's session, on the final load: the design
    // says session-expired words, not "confirm it's you again".
    ["session", STEP_UP_ERROR_COPY.SESSION_REAUTH_REQUIRED, "Start again"],
    // Retrying cannot help until the updated Terms are accepted.
    ["terms", STEP_UP_ERROR_COPY.TERMS_REACCEPTANCE_REQUIRED, "Start again"],
    ["unavailable", STEP_UP_ERROR_COPY.AUTH_SERVICE_UNAVAILABLE, "Start again"],
    ["mismatch", STEP_UP_ERROR_COPY.SIGN_IN_MISMATCH, "Start again"],
    ["cannot-confirm", STEP_UP_SUPPORT_COPY.phone_add, "Back to profile"],
  ])(
    "failed %s > says it in the shipped words and offers %s",
    async (reason, words, label) => {
      flow.complete.mockResolvedValue({
        kind: "failed",
        purpose: "phone_add",
        reason,
        returnPath: RETURN_PATH,
      });

      render(createElement(CustomerLineProofCallbackScreen));

      await waitFor(() => {
        expect(screen.getByText(words)).toBeTruthy();
      });
      expect(screen.getByText(label)).toBeTruthy();
      expect(screen.getByText("Confirm it's you")).toBeTruthy();
      // A failure never sends the member to the sign-in screen.
      expect(routerState.replace).not.toHaveBeenCalled();
    },
  );

  it("failed expired > Start again leaves the page for where the add began", async () => {
    flow.complete.mockResolvedValue({
      kind: "failed",
      purpose: "phone_add",
      reason: "expired",
      returnPath: RETURN_PATH,
    });
    render(createElement(CustomerLineProofCallbackScreen));
    await waitFor(() => expect(screen.getByText("Start again")).toBeTruthy());

    await act(async () => {
      fireEvent.click(screen.getByText("Start again"));
    });

    expect(routerState.replace).toHaveBeenCalledWith(RETURN_PATH);
  });

  it("failed with no known purpose (no marker) > falls back to the generic support words and the default path", async () => {
    window.sessionStorage.clear();
    flow.complete.mockResolvedValue({
      kind: "failed",
      purpose: null,
      reason: "expired",
      returnPath: "/profile/info",
    });
    render(createElement(CustomerLineProofCallbackScreen));
    await waitFor(() => expect(screen.getByText("Start again")).toBeTruthy());

    await act(async () => {
      fireEvent.click(screen.getByText("Start again"));
    });

    expect(routerState.replace).toHaveBeenCalledWith("/profile/info");
  });

  it("an effect that runs again (the router hands over a new replace) asks the flow only once", async () => {
    flow.complete.mockReturnValue(new Promise(() => undefined));
    const view = render(createElement(CustomerLineProofCallbackScreen));
    await act(async () => undefined);

    routerState.replace = vi.fn();
    view.rerender(createElement(CustomerLineProofCallbackScreen));
    await act(async () => undefined);

    expect(flow.complete).toHaveBeenCalledTimes(1);
  });

  it("strict mode > runs the flow once", async () => {
    flow.complete.mockReturnValue(new Promise(() => undefined));

    render(
      createElement(
        StrictMode,
        null,
        createElement(CustomerLineProofCallbackScreen),
      ),
    );
    await act(async () => undefined);

    expect(flow.complete).toHaveBeenCalledTimes(1);
  });

  it("unmounted before the answer > does not navigate afterwards", async () => {
    let resolve!: (value: unknown) => void;
    flow.complete.mockReturnValue(new Promise((r) => (resolve = r)));
    const view = render(createElement(CustomerLineProofCallbackScreen));
    view.unmount();

    await act(async () => {
      resolve({ kind: "proof", returnPath: RETURN_PATH });
    });

    expect(routerState.replace).not.toHaveBeenCalled();
  });
});

describe("the /auth/line-callback route", () => {
  const PROOF_LIFF = "2008237916-PROOF001";

  beforeEach(() => {
    routerState.params = {};
    window.sessionStorage.clear();
    flow.complete.mockReset();
    flow.complete.mockReturnValue(new Promise(() => undefined));
    vi.stubEnv("EXPO_PUBLIC_LIFF_PROOF_ID", PROOF_LIFF);
  });

  afterEach(() => {
    window.sessionStorage.clear();
    vi.unstubAllEnvs();
  });

  it("intent=proof > the proof page, and this document arrived without LIFF return parameters", async () => {
    routerState.params = { intent: "proof" };

    render(createElement(LineAuthCallbackRoute));
    await act(async () => undefined);

    expect(screen.queryByTestId("sign-in-or-link-callback-screen")).toBeNull();
    expect(screen.getByText("Confirm it's you")).toBeTruthy();
    expect(flow.complete).toHaveBeenCalledWith({
      arrivedWithReturnParams: false,
    });
  });

  it.each([
    ["intent=proof", { intent: "proof" }],
    [
      "the intent only inside a same-origin liffRedirectUri",
      {
        liffRedirectUri: `${window.location.origin}/auth/line-callback?intent=proof`,
      },
    ],
  ])(
    "the proof LIFF id is not set (%s) > the route is exactly as before: the sign-in and link page, and the proof flow never runs",
    (_name, params) => {
      vi.stubEnv("EXPO_PUBLIC_LIFF_PROOF_ID", "");
      routerState.params = params as Record<string, string>;

      render(createElement(LineAuthCallbackRoute));

      expect(
        screen.getByTestId("sign-in-or-link-callback-screen"),
      ).toBeTruthy();
      expect(screen.queryByText("Confirm it's you")).toBeNull();
      expect(flow.complete).not.toHaveBeenCalled();
    },
  );

  it("the proof LIFF id is only blanks > the same as not set", () => {
    vi.stubEnv("EXPO_PUBLIC_LIFF_PROOF_ID", "   ");
    routerState.params = { intent: "proof" };

    render(createElement(LineAuthCallbackRoute));

    expect(screen.getByTestId("sign-in-or-link-callback-screen")).toBeTruthy();
    expect(flow.complete).not.toHaveBeenCalled();
  });

  it.each([
    ["a plain sign-in return", {}],
    ["a link return", { intent: "link" }],
    [
      "a link return nested in liffRedirectUri",
      {
        liffRedirectUri:
          "https://app.gogocash.co/auth/line-callback?intent=link",
      },
    ],
    [
      "a cross-origin proof intent",
      {
        liffRedirectUri: "https://evil.example/auth/line-callback?intent=proof",
      },
    ],
  ])(
    "%s > the sign-in and link page, never the proof page",
    (_name, params) => {
      routerState.params = params as Record<string, string>;

      render(createElement(LineAuthCallbackRoute));

      expect(
        screen.getByTestId("sign-in-or-link-callback-screen"),
      ).toBeTruthy();
      expect(flow.complete).not.toHaveBeenCalled();
    },
  );

  it("a stale marker does not capture a sign-in: without intent=proof the sign-in page is shown and the marker is untouched", () => {
    seedMarker();
    routerState.params = {};

    render(createElement(LineAuthCallbackRoute));

    expect(screen.getByTestId("sign-in-or-link-callback-screen")).toBeTruthy();
    expect(flow.complete).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(LINE_PROOF_MARKER_KEY)).not.toBeNull();
  });
});
