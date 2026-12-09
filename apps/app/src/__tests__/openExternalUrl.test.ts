import { Linking } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

import { openExternalUrl } from "@mobile/components/openExternalUrl";

describe("openExternalUrl", () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      globalThis.window = originalWindow;
    }
  });

  it.each([
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "intent://scan/#Intent;scheme=zxing;end",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "https://user:pass@example.com/path",
    "",
    "   ",
  ])("blocks unsafe URL %j on both web and native", (unsafeUrl) => {
    const windowOpen = vi.fn();
    globalThis.window = { open: windowOpen } as unknown as Window &
      typeof globalThis;
    const linkingSpy = vi
      .spyOn(Linking, "openURL")
      .mockResolvedValue(undefined);

    expect(openExternalUrl(unsafeUrl)).toBe(false);
    expect(windowOpen).not.toHaveBeenCalled();

    delete (globalThis as { window?: unknown }).window;
    expect(openExternalUrl(unsafeUrl)).toBe(false);
    expect(linkingSpy).not.toHaveBeenCalled();
  });

  it("opens safe http(s) URLs via window.open(..., '_blank', 'noopener,noreferrer') on web", () => {
    const windowOpen = vi.fn();
    globalThis.window = { open: windowOpen } as unknown as Window &
      typeof globalThis;
    const linkingSpy = vi
      .spyOn(Linking, "openURL")
      .mockResolvedValue(undefined);

    expect(openExternalUrl("  https://lin.ee/7om5sAr  ")).toBe(true);
    expect(windowOpen).toHaveBeenCalledWith(
      "https://lin.ee/7om5sAr",
      "_blank",
      "noopener,noreferrer",
    );
    expect(linkingSpy).not.toHaveBeenCalled();
  });

  it("opens safe http(s) URLs via Linking.openURL on native", () => {
    delete (globalThis as { window?: unknown }).window;
    const linkingSpy = vi
      .spyOn(Linking, "openURL")
      .mockResolvedValue(undefined);

    expect(openExternalUrl("https://docs.gogocash.co/guide")).toBe(true);
    expect(linkingSpy).toHaveBeenCalledWith("https://docs.gogocash.co/guide");
  });
});
