import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";

/*
 * Accepting product analytics swaps in the live PostHog client. PostHogRoot used
 * to wrap the app in PostHogSurveyProvider only once that client existed, so the
 * tap changed the tree's shape and React rebuilt the whole app: on a first
 * launch the member saw the splash again for about two seconds right after the
 * consent banner. The app must keep its place when the client arrives.
 */

let vendor: object | null = null;

vi.mock("@mobile/analytics/createPostHogClient.native", () => ({
  getNativePostHogVendor: () => vendor,
}));

vi.mock("posthog-react-native", async () => {
  const { createElement, Fragment } = await import("react");
  return {
    PostHogProvider: ({ children }: { children?: React.ReactNode }) =>
      createElement(Fragment, null, children),
    PostHogSurveyProvider: ({ children }: { children?: React.ReactNode }) =>
      createElement(
        Fragment,
        null,
        createElement("span", { "data-testid": "survey-layer" }),
        children,
      ),
  };
});

const { render } = await vi.importActual<typeof import("@testing-library/react")>(
  "@testing-library/react",
);
const { PostHogRoot } = await import("@mobile/analytics/PostHogRoot.native");

describe("PostHogRoot (native)", () => {
  it("given analytics consent is granted after launch > when the live client arrives > then the app is not rebuilt and surveys still mount", () => {
    const lifecycle = { mounts: 0, unmounts: 0 };
    function App() {
      useEffect(() => {
        lifecycle.mounts += 1;
        return () => {
          lifecycle.unmounts += 1;
        };
      }, []);
      return null;
    }

    vendor = null;
    const { rerender, queryByTestId } = render(
      <PostHogRoot client={{ kind: "bus-before-consent" } as never}>
        <App />
      </PostHogRoot>,
    );
    expect(queryByTestId("survey-layer")).toBeNull();

    vendor = { kind: "live-client" };
    rerender(
      <PostHogRoot client={{ kind: "bus-after-consent" } as never}>
        <App />
      </PostHogRoot>,
    );

    expect(lifecycle).toEqual({ mounts: 1, unmounts: 0 });
    expect(queryByTestId("survey-layer")).not.toBeNull();
  });
});
