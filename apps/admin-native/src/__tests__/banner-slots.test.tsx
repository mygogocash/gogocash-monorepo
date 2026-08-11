// @vitest-environment happy-dom
import { fireEvent, screen, waitFor } from "@testing-library/react";
// Themed components need a provider: useThemedStyles throws without one so
// that unstyled UI fails loudly rather than silently.
import { renderWithTheme as render } from "@admin/test-support/renderWithTheme";
import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.fn();
vi.mock("@admin/api/sharedClient", () => ({
  getSharedAdminApiClient: async () => ({ request }),
}));
let writesEnabled = true;
vi.mock("@admin/auth/AdminSessionProvider", () => ({
  useSharedAdminSession: () => ({
    state: {
      status: "signed-in",
      identity: { _id: "a1", role: "superadmin", writesEnabled },
    },
    signIn: vi.fn(),
    signOut: vi.fn(),
  }),
}));

import {
  type BannerSlot,
  describeSlotSave,
  readSlots,
  saveBannerSlot,
} from "@admin/api/bannerSlotApi";
import { BannerSlotsScreen } from "@admin/screens/BannerSlotsScreen";
import { SCREEN_REGISTRY } from "@admin/migration/screenRegistry";

const client = { request } as never;
const slot = (over: Partial<BannerSlot> = {}): BannerSlot => ({
  slot: 3,
  link: "https://gogocash.co/a",
  enabled: true,
  startDate: "2026-08-01",
  endDate: "2026-12-31",
  hasImage: true,
  ...over,
});

beforeEach(() => request.mockReset());

describe("readSlots", () => {
  it("projects the suffixed object into five slots", () => {
    const rows = readSlots({ link_1: "a", enabled_1: false, image_2: "u.png" });
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({ slot: 1, link: "a", enabled: false });
    expect(rows[1]).toMatchObject({ slot: 2, hasImage: true });
  });

  it("treats an ABSENT enabled flag as enabled", () => {
    // Matches the web form's `?? true`. Defaulting to false here would report
    // live banners as off.
    expect(readSlots({})[0].enabled).toBe(true);
  });

  it("treats the STRING 'false' as disabled", () => {
    // These fields round-trip through form encoding, so a boolean can arrive
    // as text.
    expect(readSlots({ enabled_1: "false" })[0].enabled).toBe(false);
  });

  it("survives a null body", () => {
    expect(readSlots(null)).toHaveLength(5);
  });
});

describe("saveBannerSlot", () => {
  it("sends only that slot's suffixed fields", async () => {
    request.mockResolvedValueOnce({});
    await saveBannerSlot(client, "home", slot({ enabled: false }));

    const [url, init] = request.mock.calls[0];
    expect(url).toBe("/admin/banner-home");
    const body = new URLSearchParams(init.body as string);
    expect([...body.keys()]).toEqual([
      "link_3",
      "enabled_3",
      "start_date_3",
      "end_date_3",
    ]);
    expect(body.get("enabled_3")).toBe("false");
  });

  it("NEVER sends an image field — omission is what preserves artwork", async () => {
    request.mockResolvedValueOnce({});
    await saveBannerSlot(client, "home", slot());
    expect(request.mock.calls[0][1].body).not.toContain("image_");
  });

  it("targets the specific-page endpoint for the other surface", async () => {
    request.mockResolvedValueOnce({});
    await saveBannerSlot(client, "all-brands", slot());
    expect(request.mock.calls[0][0]).toBe(
      "/admin/banner-specific-page/all-brands",
    );
  });
});

describe("describeSlotSave", () => {
  it("names the slot and the surface, not 'save banner'", () => {
    const { effect } = describeSlotSave(
      "home",
      slot(),
      slot({ enabled: false }),
    );
    expect(effect).toBe("Take slot 3 off the Home page banner");
  });

  it("warns that customers stop seeing it", () => {
    const { consequences } = describeSlotSave(
      "home",
      slot({ enabled: true }),
      slot({ enabled: false }),
    );
    expect(consequences).toContain(
      "Customers stop seeing this banner immediately.",
    );
  });

  it("warns when putting an EMPTY slot live", () => {
    // The artwork is not visible in a phone list, so enabling an empty slot is
    // the mistake this screen makes easy.
    const { consequences } = describeSlotSave(
      "home",
      slot({ enabled: false, hasImage: false }),
      slot({ enabled: true, hasImage: false }),
    );
    expect(consequences).toContain(
      "This slot has no image — nothing will render.",
    );
  });
});

describe("BannerSlotsScreen", () => {
  const press = (label: string) =>
    fireEvent.click(
      screen.getAllByRole("button").find((b) => b.textContent === label)!,
    );

  it("ports both surfaces", () => {
    for (const route of ["/banner", "/banner/all-brand-page"]) {
      expect(
        SCREEN_REGISTRY.find((e) => e.route === route)?.status,
        route,
      ).toBe("ported");
    }
  });

  it("does not write on the first press", async () => {
    request.mockResolvedValueOnce({ enabled_1: true, link_1: "x" });
    render(<BannerSlotsScreen surface="home" />);
    await waitFor(() =>
      expect(screen.getAllByText("Take down").length).toBeGreaterThan(0),
    );

    request.mockClear();
    press("Take down");

    await waitFor(() =>
      expect(screen.getByText(/Take slot 1 off/)).toBeTruthy(),
    );
    expect(request.mock.calls.some(([, i]) => i?.method === "POST")).toBe(
      false,
    );
  });

  it("writes after confirmation", async () => {
    request.mockResolvedValueOnce({ enabled_1: true, link_1: "x" });
    render(<BannerSlotsScreen surface="home" />);
    await waitFor(() =>
      expect(screen.getAllByText("Take down").length).toBeGreaterThan(0),
    );

    press("Take down");
    await waitFor(() => expect(screen.getByText("Save")).toBeTruthy());
    request.mockResolvedValue({ enabled_1: false, link_1: "x" });
    press("Save");

    await waitFor(() =>
      expect(request.mock.calls.some(([, i]) => i?.method === "POST")).toBe(
        true,
      ),
    );
  });
});
