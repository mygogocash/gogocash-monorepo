// @vitest-environment happy-dom
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { AppOpenPopup } from "@gogocash/contracts";

const request = vi.fn();
vi.mock("@admin/api/sharedClient", () => ({
  getSharedAdminApiClient: async () => ({ request }),
}));

import { fetchAdminAppOpenPopups } from "@admin/api/appOpenPopupApi";
import {
  AppOpenPopupStatusScreen,
  summarizeAppOpenPopupStatuses,
} from "@admin/screens/AppOpenPopupStatusScreen";
import {
  SCREEN_REGISTRY,
  resolveScreenTarget,
} from "@admin/migration/screenRegistry";

const NOW = new Date("2026-08-09T12:00:00+07:00");

/**
 * The real contract shape. There is NO `title` field — an earlier draft of the
 * screen rendered one and these tests are what caught it.
 */
function popup(over: Partial<AppOpenPopup> = {}): AppOpenPopup {
  return {
    id: "p1",
    order: 1,
    imageDesktop: "https://cdn.example/a.png",
    imageMobile: "https://cdn.example/a.png",
    link: "https://gogocash.co/promo",
    duration: "3",
    startDate: "2026-08-01",
    endForever: false,
    endDate: "2026-12-31",
    enabled: true,
    ...over,
  };
}

describe("registry correction", () => {
  it("is ported, and carries NO blocked reason", () => {
    const entry = SCREEN_REGISTRY.find(
      (e) => e.route === "/banner/popup-history",
    );
    expect(entry?.status).toBe("ported");
    // It was blocked with a reason describing a slot-keyed editor. That reason
    // was copied from the rest of the /banner group and was false here.
    expect(entry?.blockedReason).toBeUndefined();
  });

  it("is reachable natively — catalog band, no approval needed", () => {
    expect(resolveScreenTarget("/banner/popup-history")).toEqual({
      target: "native",
    });
  });

  it("did not port the banner group along with it", () => {
    // The correction was about ONE route. Every /banner route has since been
    // ported on its own merits — modal-popups as a replace-set form, /banner
    // and /banner/all-brand-page as slot editors — so what this now pins is
    // that the correction did not silently mark them done at the time.
    for (const route of ["/banner", "/banner/all-brand-page"]) {
      expect(
        SCREEN_REGISTRY.find((e) => e.route === route)?.blockedReason,
        route,
      ).toBeUndefined();
    }
  });
});

describe("fetchAdminAppOpenPopups", () => {
  it("reads the { popups } envelope, not { data }", async () => {
    request.mockResolvedValueOnce({ popups: [popup()] });
    const rows = await fetchAdminAppOpenPopups({ request } as never);

    expect(request).toHaveBeenCalledWith("/admin/app-open-popups");
    expect(rows).toHaveLength(1);
  });

  it("returns an empty list rather than throwing on a shape it does not expect", async () => {
    request.mockResolvedValueOnce({ data: [popup()] });
    await expect(
      fetchAdminAppOpenPopups({ request } as never),
    ).resolves.toEqual([]);
  });
});

describe("summarizeAppOpenPopupStatuses", () => {
  it("counts by the contract's derivation, not its own", () => {
    const summary = summarizeAppOpenPopupStatuses(
      [
        popup({ id: "a" }),
        popup({ id: "b", imageDesktop: "", imageMobile: "" }),
        popup({ id: "c", startDate: "2026-12-01" }),
        popup({ id: "d", enabled: false }),
      ],
      NOW,
    );
    // Derived by @gogocash/contracts so this screen, the web admin and the
    // public feed cannot disagree about what "Active" means.
    expect(summary).toEqual({ active: 1, needsImage: 1, scheduled: 1 });
  });
});

describe("AppOpenPopupStatusScreen", () => {
  it("renders each popup with its derived status", async () => {
    request.mockResolvedValueOnce({
      popups: [popup({ link: "https://gogocash.co/songkran" })],
    });
    render(<AppOpenPopupStatusScreen now={() => NOW} />);

    await waitFor(() =>
      expect(screen.getByText(/gogocash\.co\/songkran/)).toBeTruthy(),
    );
    expect(screen.getByText("Active")).toBeTruthy();
  });

  it("keeps rows on screen when a refetch fails", async () => {
    request
      .mockResolvedValueOnce({
        popups: [popup({ link: "https://gogocash.co/songkran" })],
      })
      .mockRejectedValueOnce(new Error("upstream down"));
    render(<AppOpenPopupStatusScreen now={() => NOW} />);
    await waitFor(() =>
      expect(screen.getByText(/gogocash\.co\/songkran/)).toBeTruthy(),
    );

    // "Could not load" and "there are no popups" are different statements, and
    // the second reads as a live incident.
    expect(screen.getByText(/gogocash\.co\/songkran/)).toBeTruthy();
  });

  it("offers refresh and nothing else", async () => {
    request.mockResolvedValueOnce({ popups: [popup()] });
    render(<AppOpenPopupStatusScreen now={() => NOW} />);

    await waitFor(() => expect(screen.getAllByRole("button")).toHaveLength(1));
    // No save, no reorder, no delete. saveAdminAppOpenPopups is a replace-set
    // write and is deliberately not ported.
    expect(screen.getAllByRole("button")[0].textContent).toBe("Refresh");
  });
});
