import { describe, expect, it, vi } from "vitest";

import { readFromClipboard } from "@mobile/lib/clipboard";

/*
 * #1413 — "Paste and Go" never pasted.
 *
 * The GoGoLink button read `goLinkInput` state, which only `onChangeText`
 * populated, so the member had to paste into the field themselves via the OS
 * keyboard and the button merely validated what they had typed. That keyboard
 * is the bug in the ticket: it covers the sheet and cannot be dismissed.
 *
 * `lib/clipboard.ts` was write-only — a repo-wide search for `getStringAsync`
 * or `readText` returned nothing — so making the field read-only without a
 * clipboard READ would have removed the only way to get a link into it.
 *
 * Mirrors `copyToClipboard`: web API first, lazy native fallback, never throws.
 * A denied or empty clipboard returns null so the caller can say something
 * useful instead of failing silently on a money path.
 */
describe("readFromClipboard (#1413)", () => {
  it("readFromClipboard > given the web clipboard has a link > then returns it trimmed", async () => {
    const webClipboard = {
      readText: vi.fn().mockResolvedValue("  https://s.shopee.co.th/3LPkLZg1iP  "),
    };

    await expect(readFromClipboard({ webClipboard })).resolves.toBe(
      "https://s.shopee.co.th/3LPkLZg1iP",
    );
    expect(webClipboard.readText).toHaveBeenCalledTimes(1);
  });

  it("readFromClipboard > given the web clipboard is empty > then returns null", async () => {
    await expect(
      readFromClipboard({ webClipboard: { readText: async () => "   " } }),
    ).resolves.toBeNull();
  });

  /*
   * Safari and Firefox reject readText without a user gesture, and every
   * browser rejects it when permission is denied. That must fall through to
   * the native reader rather than surfacing as a crash.
   */
  it("readFromClipboard > given the web clipboard rejects > then falls through to the native reader", async () => {
    const nativeReader = vi.fn().mockResolvedValue("https://a.b/c");

    await expect(
      readFromClipboard({
        webClipboard: { readText: async () => Promise.reject(new Error("denied")) },
        nativeReader,
      }),
    ).resolves.toBe("https://a.b/c");
    expect(nativeReader).toHaveBeenCalledTimes(1);
  });

  it("readFromClipboard > given no clipboard is reachable at all > then returns null instead of throwing", async () => {
    await expect(
      readFromClipboard({
        webClipboard: undefined,
        nativeReader: async () => {
          throw new Error("expo-clipboard unavailable");
        },
      }),
    ).resolves.toBeNull();
  });

  it("readFromClipboard > given a non-string clipboard value > then returns null", async () => {
    await expect(
      readFromClipboard({
        webClipboard: { readText: async () => undefined as unknown as string },
        nativeReader: async () => null,
      }),
    ).resolves.toBeNull();
  });
});
