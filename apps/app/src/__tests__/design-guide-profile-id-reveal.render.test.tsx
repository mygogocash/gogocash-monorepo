import { createElement, forwardRef } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideProfile";
});

// Same seams as design-guide-profile-fixes.render.test.tsx.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/observability/client", () => ({ resetObservabilityIdentity: vi.fn() }));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: vi.fn(async () => true) }));
const viewport = { fontScale: 1, height: 568, scale: 2, width: 320 };
// react-native-web drops `hitSlop` on Pressable (only the iPhone build uses it),
// so this probe writes the touch area the control asks for onto the element.
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  const Pressable = forwardRef<unknown, Record<string, unknown>>(function SlopProbe(props, ref) {
    return createElement(actual.Pressable as never, { ...props, dataSet: { hitSlop: JSON.stringify(props.hitSlop ?? null) }, ref });
  });
  return { ...actual, Pressable, useWindowDimensions: () => viewport };
});

import { ToastProvider } from "@mobile/components/Toast";
import { translateCopy } from "@mobile/i18n/messages";
import { copyToClipboard } from "@mobile/lib/clipboard";
const { ProfileGuidePage } = await import("@mobile/screens/guide/profile/ProfileGuide");

// A real member id is 24 hex characters; the header masks all but the last four.
const USER_ID = "507f1f77bcf86cd7994341d4";
const MASKED_ID = "***41d4";

function renderGuidePage() {
  const identity = { amount: "0.00", currency: "THB", maskedId: MASKED_ID, name: "Member", userId: USER_ID };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ToastProvider, {}, createElement(ProfileGuidePage, { identity, items: [], onLogout: () => {} })),
    ),
  );
}

/** The touch area each side gets beyond the drawn box (a number means every side). */
const slopOf = (el: HTMLElement) => {
  const raw = JSON.parse(el.getAttribute("data-hit-slop") ?? "null") as number | Partial<Record<"bottom" | "left" | "right" | "top", number>> | null;
  const all = typeof raw === "number" ? raw : 0;
  const sides = typeof raw === "object" && raw ? raw : {};
  return { bottom: sides.bottom ?? all, left: sides.left ?? all, right: sides.right ?? all, top: sides.top ?? all };
};

afterEach(() => {
  vi.mocked(copyToClipboard).mockClear();
});

describe("Profile member ID eye button (founder request, 2026-11-08)", () => {
  it("given the Profile page opens > then the ID is masked and the eye button offers Show ID, collapsed", async () => {
    renderGuidePage();
    expect(await screen.findByText(`ID ${MASKED_ID}`)).toBeTruthy();
    expect(screen.queryByText(`ID ${USER_ID}`)).toBeNull();
    const eye = screen.getByRole("button", { name: "Show ID" });
    expect(eye.getAttribute("aria-expanded")).toBe("false");
  });

  it("given a tap on Show ID > then the full ID shows and the button turns into Hide ID; a second tap masks it again", async () => {
    renderGuidePage();
    fireEvent.click(await screen.findByRole("button", { name: "Show ID" }));

    expect(await screen.findByText(`ID ${USER_ID}`)).toBeTruthy();
    expect(screen.queryByText(`ID ${MASKED_ID}`)).toBeNull();
    const hide = screen.getByRole("button", { name: "Hide ID" });
    expect(hide.getAttribute("aria-expanded")).toBe("true");
    expect(screen.queryByRole("button", { name: "Show ID" })).toBeNull();

    fireEvent.click(hide);
    expect(await screen.findByText(`ID ${MASKED_ID}`)).toBeTruthy();
    expect(screen.queryByText(`ID ${USER_ID}`)).toBeNull();
    expect(screen.getByRole("button", { name: "Show ID" }).getAttribute("aria-expanded")).toBe("false");
  });

  it("given the copy button > then it copies the full ID whether the ID is masked or shown", async () => {
    renderGuidePage();
    const copy = await screen.findByRole("button", { name: `Copy ${USER_ID}` });
    fireEvent.click(copy);
    expect(vi.mocked(copyToClipboard).mock.calls).toEqual([[USER_ID]]);

    fireEvent.click(screen.getByRole("button", { name: "Show ID" }));
    await screen.findByText(`ID ${USER_ID}`);
    fireEvent.click(screen.getByRole("button", { name: `Copy ${USER_ID}` }));
    expect(vi.mocked(copyToClipboard).mock.calls).toEqual([[USER_ID], [USER_ID]]);
  });

  it("given the ID was shown and the page is left > then the next visit opens masked again", async () => {
    const first = renderGuidePage();
    fireEvent.click(await screen.findByRole("button", { name: "Show ID" }));
    await screen.findByText(`ID ${USER_ID}`);
    first.unmount();

    renderGuidePage();
    expect(await screen.findByText(`ID ${MASKED_ID}`)).toBeTruthy();
    expect(screen.queryByText(`ID ${USER_ID}`)).toBeNull();
    expect(screen.getByRole("button", { name: "Show ID" })).toBeTruthy();
  });

  it("given the eye button > then its drawn box plus its touch margin is at least 44 each way", async () => {
    renderGuidePage();
    const eye = await screen.findByRole("button", { name: "Show ID" });
    const style = getComputedStyle(eye);
    // The drawn box is the larger of its fixed size and its floor (react-native-web paints min 0 by default).
    const drawn = (fixed: string, floor: string) => Math.max(Number.parseFloat(fixed) || 0, Number.parseFloat(floor) || 0);
    const tall = drawn(style.height, style.minHeight);
    const wide = drawn(style.width, style.minWidth);
    const slop = slopOf(eye);
    expect(tall + slop.top + slop.bottom).toBeGreaterThanOrEqual(44);
    expect(wide + slop.left + slop.right).toBeGreaterThanOrEqual(44);
  });

  it("given a long full ID at 320 wide > then the ID words may shrink and wrap instead of pushing the buttons off", async () => {
    renderGuidePage();
    fireEvent.click(await screen.findByRole("button", { name: "Show ID" }));
    const words = await screen.findByText(`ID ${USER_ID}`);
    expect(getComputedStyle(words).flexShrink).toBe("1");
    expect(getComputedStyle(words).minWidth).toBe("0px");
  });

  it("given Thai or Vietnamese > then Show ID and Hide ID read the reviewed words, not English", () => {
    expect(translateCopy("Show ID", "th")).toBe("แสดง ID");
    expect(translateCopy("Hide ID", "th")).toBe("ซ่อน ID");
    expect(translateCopy("Show ID", "vi")).toBe("Hiện ID");
    expect(translateCopy("Hide ID", "vi")).toBe("Ẩn ID");
  });
});
