import { createElement } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { storage } = vi.hoisted(() => ({
  storage: {
    getItem: vi.fn<() => Promise<string | null>>(),
    removeItem: vi.fn<() => Promise<void>>(),
    setItem: vi.fn<() => Promise<void>>(),
  },
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: storage,
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { CustomerLegalDocumentScreen } from "@mobile/screens/CustomerLegalDocumentScreen";

/*
 * A legal slug the device has not cached is a normal outcome — a deep link from
 * an email, a slug added server-side after the app shipped. It is not a reason
 * to take the app away from the member.
 *
 * The unavailable branch returned a bare CustomerRouteState, which REPLACES the
 * whole screen: no bottom nav, no back row, nothing but "Try again". If the
 * refresh also fails — and offline is the most likely reason to be here at all
 * — the only way out is the OS back gesture.
 *
 * "program-rules" is the slug runtime-legal-document.render.test.tsx already
 * uses to reach `status: "unavailable"`.
 */
describe("an unavailable legal document", () => {
  beforeEach(() => {
    storage.getItem.mockReset().mockResolvedValue(null);
    storage.removeItem.mockReset().mockResolvedValue(undefined);
    storage.setItem.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  });

  it("still says it is unavailable", async () => {
    render(
      createElement(CustomerLegalDocumentScreen, { slug: "program-rules" }),
    );
    expect(await screen.findByText("Document unavailable")).toBeTruthy();
  });

  it("gives the reader a way back, which this page never had", async () => {
    /*
     * The document page hand-rolled its own chrome and included no back row at
     * all — the only affordance was the bottom nav, which goes somewhere else
     * entirely. On the frame it gets the same back row its three legal
     * siblings have.
     */
    render(
      createElement(CustomerLegalDocumentScreen, { slug: "terms-of-service" }),
    );
    const back = await screen.findByRole("button", { name: /^Back:/ });
    expect(back).toBeTruthy();
  });

  it("keeps the member inside the app instead of stranding them", async () => {
    render(
      createElement(CustomerLegalDocumentScreen, { slug: "program-rules" }),
    );
    await screen.findByText("Document unavailable");
    // The bottom nav is the way back out. Without it this screen is a dead end.
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: /Profile/ }).length,
      ).toBeGreaterThan(0),
    );
  });
});
