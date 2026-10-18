import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "goLink";
});

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: 390 }) };
});

vi.mock("@mobile/hooks/useReducedMotion", () => ({ useReducedMotion: () => true }));

vi.mock("@mobile/navigation/appChrome", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/navigation/appChrome")>()),
  useMarketGoLinkMode: () => "enabled",
}));

import GolinkRoute from "../../app/golink";
import { ToastProvider } from "@mobile/components/Toast";

describe("GoLink route in the local design mix (owner, 2 Oct: the new GoLink on the old base)", () => {
  it("given the goLink piece on the old (legacy) shell > then the new GoLink sheet renders", () => {
    render(createElement(ToastProvider, null, createElement(GolinkRoute)));
    expect(screen.getByTestId("golink-v2-sheet")).toBeTruthy();
  });
});
