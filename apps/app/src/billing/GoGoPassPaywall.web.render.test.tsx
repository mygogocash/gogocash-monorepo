import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  GoGoPassPaywall,
  isGoGoPassPaywallSupported,
} from "./GoGoPassPaywall.web";

describe("GoGoPassPaywall (web)", () => {
  it("reports the paywall as unsupported on web", () => {
    expect(isGoGoPassPaywallSupported).toBe(false);
  });

  it("renders nothing, so callers keep the existing custom checkout", () => {
    const { container } = render(
      createElement(GoGoPassPaywall, {
        performPurchase: vi.fn(async () => "active" as const),
        performRestore: vi.fn(async () => true),
      }),
    );
    expect(container.innerHTML).toBe("");
  });

  it("never references react-native-purchases-ui, so the web bundle stays clean", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const webSource = readFileSync(
      resolve(here, "GoGoPassPaywall.web.tsx"),
      "utf8",
    );
    const facadeSource = readFileSync(
      resolve(here, "GoGoPassPaywall.tsx"),
      "utf8",
    );
    expect(webSource).not.toContain("react-native-purchases-ui");
    expect(facadeSource).not.toContain("react-native-purchases-ui");
    expect(facadeSource).toContain("./GoGoPassPaywall.web");
  });
});
