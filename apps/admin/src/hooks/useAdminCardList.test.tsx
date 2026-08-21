// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useAdminCardList } from "./useAdminCardList";

afterEach(cleanup);

function setViewportWidth(widthPx: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: widthPx,
  });
  window.dispatchEvent(new Event("resize"));
}

describe("useAdminCardList", () => {
  it("given width 800 > then phone/tablet lists use cards", async () => {
    setViewportWidth(800);
    const { result } = renderHook(() => useAdminCardList());
    await waitFor(() => {
      expect(result.current).toBe(true);
    });
  });

  it("given width 1280 > then desktop lists keep the table", async () => {
    setViewportWidth(1280);
    const { result } = renderHook(() => useAdminCardList());
    await waitFor(() => {
      expect(result.current).toBe(false);
    });
  });
});
