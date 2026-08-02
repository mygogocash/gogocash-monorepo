import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Same seam mocks customer-profile.render.test.tsx uses: expo-localization reaches
// expo-modules-core (no native `expo` global under happy-dom) and the observability
// client statically imports @sentry/react-native (un-aliased Flow-typed react-native).
// Neither is under test here.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));

const viewport = { width: 375, height: 812, scale: 2, fontScale: 1 };
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => viewport,
  };
});

import { ToastProvider } from "@mobile/components/Toast";

const { CustomerProfileScreen } = await import("@mobile/screens/CustomerProfileScreen");

function renderScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ToastProvider, {}, createElement(CustomerProfileScreen))
    )
  );
}

/**
 * A CSS `transform` or a scroll container on an ancestor creates a containing block
 * for `position: fixed` descendants, so the overlay stops being viewport-anchored.
 * react-native-web's ScrollView sets BOTH (`transform: translateZ(0)` plus
 * `overflow-y: auto`) — see react-native-web/dist/exports/ScrollView/index.js.
 */
function describeFixedPositionTraps(node: Element | null): string[] {
  const traps: string[] = [];
  let current = node?.parentElement ?? null;
  while (current && current !== document.body) {
    const computed = getComputedStyle(current);
    const reasons: string[] = [];
    if (computed.transform && computed.transform !== "none") {
      reasons.push(`transform: ${computed.transform}`);
    }
    if (["auto", "scroll"].includes(computed.overflowY)) {
      reasons.push(`overflow-y: ${computed.overflowY}`);
    }
    if (reasons.length > 0) {
      const cls = current.getAttribute("class") ?? "";
      traps.push(`<${current.tagName.toLowerCase()} class="${cls}"> — ${reasons.join(", ")}`);
    }
    current = current.parentElement;
  }
  return traps;
}

beforeEach(() => {
  viewport.width = 375;
});

describe("Logout confirm overlay — viewport anchoring (issue: popup invisible on Seeker)", () => {
  it("opens the confirm dialog when the Log Out row is tapped", () => {
    renderScreen();

    fireEvent.click(screen.getByRole("button", { name: "Log Out" }));

    expect(screen.getByText("Log out of GoGoCash?")).toBeTruthy();
  });

  it("renders the dialog OUTSIDE every scroll/transform ancestor so position:fixed anchors to the viewport", () => {
    renderScreen();

    fireEvent.click(screen.getByRole("button", { name: "Log Out" }));

    const dialog = screen.getByText("Log out of GoGoCash?").closest('[role="dialog"]');
    expect(dialog).toBeTruthy();

    const traps = describeFixedPositionTraps(dialog);
    expect(
      traps,
      `The logout dialog is nested inside ${traps.length} containing-block-creating ancestor(s), ` +
        "so its position:fixed overlay anchors to the scroll content box instead of the viewport " +
        "(the user has to scroll up to find it). Render it as a sibling AFTER </ScrollView>, " +
        `the same slot the bottom nav uses.\n  - ${traps.join("\n  - ")}`
    ).toEqual([]);
  });
});
