// @vitest-environment happy-dom
import { screen, waitFor } from "@testing-library/react";
// Themed components need a provider: useThemedStyles throws without one so
// that unstyled UI fails loudly rather than silently.
import { renderWithTheme as render } from "@admin/test-support/renderWithTheme";
import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.fn();
vi.mock("@admin/api/sharedClient", () => ({
  getSharedAdminApiClient: async () => ({ request }),
}));
let role = "superadmin";
vi.mock("@admin/auth/AdminSessionProvider", () => ({
  useSharedAdminSession: () => ({
    state: {
      status: "signed-in",
      identity: { _id: "a1", role, writesEnabled: true },
    },
    signIn: vi.fn(),
    signOut: vi.fn(),
  }),
}));

import {
  InvalidQuestError,
  assertQuestCampaignValid,
  createQuestCampaign,
  fetchQuestCapabilities,
  questRequestKey,
  updateQuestCampaign,
} from "@admin/api/questCampaignApi";
import { canAdminister, canApprove } from "@admin/auth/adminRole";
import { QuestCampaignScreen } from "@admin/screens/QuestCampaignScreen";
import { SCREEN_REGISTRY } from "@admin/migration/screenRegistry";

const client = { request } as never;
const IMG = { uri: "file:///b.png", name: "b.png", type: "image/png" };
const FUTURE = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);

const BASE = {
  requestKey: "quest:abcd1234",
  campaignRevision: 0,
  configRevision: 0,
  startDate: FUTURE,
  endDate: "2027-01-01",
  facebookPage: "",
  facebookPost: "",
  line: "",
  banners: {
    banner_en: IMG,
    banner_th: IMG,
    sub_banner_en: IMG,
    sub_banner_th: IMG,
  },
};

const picker = {
  requestMediaLibraryPermissionsAsync: vi.fn(async () => ({ granted: true })),
  launchImageLibraryAsync: vi.fn(async () => ({
    canceled: false,
    assets: [
      {
        uri: "file:///b.png",
        fileName: "b.png",
        mimeType: "image/png",
        fileSize: 10,
      },
    ],
  })),
};

beforeEach(() => request.mockReset());

describe("canAdminister", () => {
  it("is STRICTER than canApprove", () => {
    // Quest writes are @Roles('superadmin') server-side. Gating on canApprove
    // would show an approver controls that 403.
    expect(canApprove("approver")).toBe(true);
    expect(canAdminister("approver")).toBe(false);
    expect(canAdminister("superadmin")).toBe(true);
    expect(canAdminister("super_admin")).toBe(true);
  });
});

describe("fetchQuestCapabilities", () => {
  it("DEFAULT DENIES direct create on an unexpected answer", async () => {
    request.mockResolvedValueOnce({});
    // Offering a form that will 409 is worse than offering none.
    await expect(fetchQuestCapabilities(client)).resolves.toEqual({
      revision_workflow_enabled: false,
      direct_create_enabled: false,
    });
  });

  it("reads both flags when present", async () => {
    request.mockResolvedValueOnce({
      revision_workflow_enabled: true,
      direct_create_enabled: false,
    });
    await expect(fetchQuestCapabilities(client)).resolves.toMatchObject({
      revision_workflow_enabled: true,
    });
  });
});

describe("assertQuestCampaignValid", () => {
  it("requires all four banners on CREATE", () => {
    expect(() =>
      assertQuestCampaignValid(
        { ...BASE, banners: { banner_en: IMG } },
        "create",
      ),
    ).toThrow(/four banners/i);
  });

  it("allows an edit with NO banners at all", () => {
    // A fileless save takes the server's no-upload branch and just CAS-updates.
    expect(() =>
      assertQuestCampaignValid({ ...BASE, banners: {} }, "edit"),
    ).not.toThrow();
  });

  it("refuses a non-future start on create, naming the reason", () => {
    // The server answers 409 QUEST_TASK_CONFIG_FROZEN; the operator gets the
    // actual cause instead of a conflict code.
    expect(() =>
      assertQuestCampaignValid({ ...BASE, startDate: "2020-01-01" }, "create"),
    ).toThrow(InvalidQuestError);
  });

  it("does NOT impose the future-start rule on an edit", () => {
    expect(() =>
      assertQuestCampaignValid(
        { ...BASE, startDate: "2020-01-01", banners: {} },
        "edit",
      ),
    ).not.toThrow();
  });
});

describe("questRequestKey", () => {
  it("is stable for an identical payload and differs when it changes", () => {
    // The server keys its durable media-write journal on it: stable means a
    // retry is idempotent, different means a new payload is not swallowed.
    const a = questRequestKey({
      startDate: "a",
      endDate: "b",
      bannerNames: ["x"],
    });
    expect(
      questRequestKey({ startDate: "a", endDate: "b", bannerNames: ["x"] }),
    ).toBe(a);
    expect(
      questRequestKey({ startDate: "a", endDate: "c", bannerNames: ["x"] }),
    ).not.toBe(a);
  });

  it("matches the server's allowed pattern", () => {
    const key = questRequestKey({
      startDate: "a",
      endDate: "b",
      bannerNames: [],
    });
    expect(key).toMatch(/^[A-Za-z0-9][A-Za-z0-9:._/-]{7,255}$/);
  });
});

describe("createQuestCampaign", () => {
  it("POSTs multipart with the server's exact field names", async () => {
    request.mockResolvedValueOnce({});
    await createQuestCampaign(client, BASE);

    const [url, init] = request.mock.calls[0];
    expect(url).toBe("/point/create-quest");
    const form = init.body as FormData;
    for (const field of [
      "request_key",
      "campaign_revision",
      "expected_config_revision",
      "start_date",
      "end_date",
      "facebook_page",
      "facebook_post",
      "line",
      "banner_en",
      "sub_banner_th",
    ]) {
      expect(form.has(field), field).toBe(true);
    }
    // Blank name is OMITTED — the API treats absent as "leave it alone".
    expect(form.has("name")).toBe(false);
  });
});

describe("updateQuestCampaign", () => {
  it("PATCHes the campaign route and does NOT send _id in the body", async () => {
    request.mockResolvedValueOnce({});
    await updateQuestCampaign(client, "q 1", { ...BASE, banners: {} });

    const [url, init] = request.mock.calls[0];
    expect(url).toBe("/point/admin-quest/q%201/campaign");
    expect(init.method).toBe("PATCH");
    // The route takes the id from the URL; the DTO rejects it in the body.
    expect((init.body as FormData).has("_id")).toBe(false);
  });

  it("always sends the social fields — the server $sets them unconditionally", async () => {
    request.mockResolvedValueOnce({});
    await updateQuestCampaign(client, "q1", {
      ...BASE,
      banners: {},
      facebookPage: "page",
      line: "line",
    });
    const form = request.mock.calls[0][1].body as FormData;
    // Omitting them would silently blank the stored values.
    expect(form.get("facebook_page")).toBe("page");
    expect(form.get("line")).toBe("line");
  });
});

describe("QuestCampaignScreen", () => {
  it("keeps both entrypoints on web fallback until revision parity exists", () => {
    for (const route of ["/quest/create", "/quest/[questId]/edit"]) {
      const entry = SCREEN_REGISTRY.find((e) => e.route === route);
      expect(entry?.status, route).toBe("blocked");
      expect(entry?.blockedReason, route).toMatch(/revision/i);
    }
  });

  it("EXPLAINS instead of rendering a form that would 409", async () => {
    request.mockResolvedValueOnce({
      revision_workflow_enabled: true,
      direct_create_enabled: false,
    });
    render(<QuestCampaignScreen picker={picker} />);

    await waitFor(() =>
      expect(screen.getByText(/switched off on this server/i)).toBeTruthy(),
    );
    // No form: the point of the probe.
    expect(screen.queryByLabelText("Start date")).toBeNull();
  });

  it("renders the create form when direct create IS enabled", async () => {
    request.mockResolvedValueOnce({
      revision_workflow_enabled: false,
      direct_create_enabled: true,
    });
    render(<QuestCampaignScreen picker={picker} />);

    await waitFor(() =>
      expect(screen.getByLabelText("Start date")).toBeTruthy(),
    );
  });

  it("renders EDIT regardless of the direct-create flag", async () => {
    request.mockResolvedValueOnce({
      revision_workflow_enabled: true,
      direct_create_enabled: false,
    });
    render(<QuestCampaignScreen picker={picker} questId="q1" />);

    // The block only fires when `_id` is absent, so edit is never gated.
    await waitFor(() =>
      expect(screen.getByText("Edit quest campaign")).toBeTruthy(),
    );
    expect(screen.getByLabelText("Campaign revision")).toBeTruthy();
  });

  it("refuses quest authoring below superadmin", async () => {
    role = "approver";
    render(<QuestCampaignScreen picker={picker} />);
    await waitFor(() =>
      expect(screen.getByText(/restricted to superadmins/i)).toBeTruthy(),
    );
    role = "superadmin";
  });

  it("default-denies creation when the capability probe FAILS", async () => {
    request.mockRejectedValueOnce(new Error("offline"));
    render(<QuestCampaignScreen picker={picker} />);
    // A probe failure is not a create licence.
    await waitFor(() =>
      expect(screen.getByText(/switched off on this server/i)).toBeTruthy(),
    );
  });
});
