import { afterEach, describe, expect, it, vi } from "vitest";

import {
  mapQuestTaskCatalog,
  questTaskCatalogEndpoint,
} from "@mobile/quest/questTaskCatalogMapper";

const catalogPayload = {
  contract_version: 1,
  quest_id: "quest-july",
  config_revision: 4,
  catalog_source: "legacy_compatibility",
  tasks: [
    {
      task_key: "legacy-system",
      task_kind: "points_threshold_bonus",
      points: 50,
      sort_order: 20,
      wording_en: "Earn 300 quest points",
      wording_th: "รับคะแนนภารกิจ 300 คะแนน",
      target: { kind: "quest_points_threshold", threshold_points: 300 },
    },
    {
      task_key: "klook",
      task_kind: "brand_purchase",
      points: 50,
      sort_order: 10,
      wording_en: "Shop with Klook",
      wording_th: "ช้อปกับ Klook",
      offer: {
        id: "offer-klook",
        name: "Klook Travel",
        logo_uri: "https://cdn.example/klook.png",
        href: "/shop/offer-klook",
      },
    },
  ],
};

describe("mapQuestTaskCatalog", () => {
  it("uses the server-owned public catalog endpoint", () => {
    expect(questTaskCatalogEndpoint).toBe("/point/quest-task-catalog");
  });

  it("maps and sorts sanitized definitions with stable quest/task identity", () => {
    const catalog = mapQuestTaskCatalog(catalogPayload);

    expect(catalog).toMatchObject({
      catalogSource: "legacy_compatibility",
      configRevision: 4,
      questId: "quest-july",
    });
    expect(catalog?.rows).toEqual([
      {
        current: 0,
        href: "/shop/offer-klook",
        icon: "go",
        key: "quest-july:klook",
        logoUri: "https://cdn.example/klook.png",
        points: "+50 Points",
        pointsValue: 50,
        progressLabel: "",
        questId: "quest-july",
        state: "not_started",
        stateLabel: "",
        target: 1,
        taskKey: "klook",
        taskType: "brand_purchase",
        title: "Shop with Klook",
        unit: "purchase",
      },
      {
        current: 0,
        icon: "go",
        key: "quest-july:legacy-system",
        points: "+50 Points",
        pointsValue: 50,
        progressLabel: "",
        questId: "quest-july",
        state: "not_started",
        stateLabel: "",
        target: 300,
        taskKey: "legacy-system",
        taskType: "points_threshold_bonus",
        title: "Earn 300 quest points",
        unit: "quest_points",
      },
    ]);
  });

  it("prefers Thai wording while retaining the English fallback", () => {
    expect(mapQuestTaskCatalog(catalogPayload, "th")?.rows[0].title).toBe(
      "ช้อปกับ Klook",
    );
    expect(
      mapQuestTaskCatalog(
        {
          ...catalogPayload,
          tasks: [
            {
              ...catalogPayload.tasks[0],
              wording_en: "English fallback",
              wording_th: "",
            },
          ],
        },
        "th",
      )?.rows[0].title,
    ).toBe("English fallback");
  });

  it("rejects external destinations and derives a safe shop path from offer id", () => {
    const catalog = mapQuestTaskCatalog({
      ...catalogPayload,
      tasks: [
        {
          ...catalogPayload.tasks[1],
          offer: {
            id: "offer-safe",
            name: "Safe",
            href: "https://malicious.example/phish",
          },
        },
      ],
    });

    expect(catalog?.rows[0].href).toBe("/shop/offer-safe");
  });

  it("maps friend_referral and spend_target to whitelisted internal destinations", () => {
    const catalog = mapQuestTaskCatalog({
      ...catalogPayload,
      tasks: [
        {
          task_key: "invite",
          task_kind: "friend_referral",
          points: 75,
          sort_order: 1,
          wording_en: "Invite friends",
          wording_th: "ชวนเพื่อน",
          target: {
            kind: "referral",
            completion_rule: "account_created",
          },
        },
        {
          task_key: "spend",
          task_kind: "spend_target",
          points: 100,
          sort_order: 2,
          wording_en: "Spend THB 1,500",
          wording_th: "ใช้จ่าย 1,500 บาท",
          target: {
            kind: "spend_thb_minor",
            spend_scope: "any_shop_via_ggc",
            target_thb_minor: 150000,
          },
        },
      ],
    });

    expect(catalog?.rows).toEqual([
      expect.objectContaining({
        href: "/referral",
        taskKey: "invite",
        taskType: "friend_referral",
      }),
      expect.objectContaining({
        href: "/shops",
        taskKey: "spend",
        taskType: "spend_target",
      }),
    ]);
  });

  it("keeps points_threshold_bonus without an href even when an offer is present", () => {
    const catalog = mapQuestTaskCatalog({
      ...catalogPayload,
      tasks: [
        {
          ...catalogPayload.tasks[0],
          offer: {
            id: "should-not-link",
            name: "Bonus decoy",
            href: "/shop/should-not-link",
          },
        },
      ],
    });

    expect(catalog?.rows).toHaveLength(1);
    expect(catalog?.rows[0]).toMatchObject({
      taskType: "points_threshold_bonus",
      taskKey: "legacy-system",
    });
    expect(catalog?.rows[0]).not.toHaveProperty("href");
  });

  it("rejects hostile brand_purchase offer.href payloads without yielding an open redirect", () => {
    const hostileHrefs = [
      "//evil.com",
      "https://evil.com",
      "javascript:alert(1)",
      "/shop/../admin",
    ] as const;

    for (const href of hostileHrefs) {
      const catalog = mapQuestTaskCatalog({
        ...catalogPayload,
        tasks: [
          {
            ...catalogPayload.tasks[1],
            offer: {
              id: "offer-safe",
              name: "Safe",
              href,
            },
          },
        ],
      });

      const mappedHref = catalog?.rows[0]?.href;
      expect(mappedHref).toBe("/shop/offer-safe");
      expect(mappedHref).not.toMatch(/evil\.com/i);
      expect(mappedHref).not.toMatch(/^javascript:/i);
      expect(mappedHref).not.toContain("..");
      expect(mappedHref).not.toMatch(/^\/\//);
    }
  });

  it("accepts an explicit no-active-quest response", () => {
    expect(
      mapQuestTaskCatalog({
        contract_version: 1,
        quest_id: null,
        config_revision: null,
        catalog_source: "none",
        tasks: [],
      }),
    ).toEqual({
      catalogSource: "none",
      configRevision: null,
      questId: null,
      rows: [],
    });
  });

  it("accepts an active task-v2 quest with an intentionally empty catalog", () => {
    expect(
      mapQuestTaskCatalog({
        contract_version: 1,
        quest_id: "quest-empty-task-v2",
        config_revision: 3,
        catalog_source: "none",
        tasks: [],
      }),
    ).toEqual({
      catalogSource: "none",
      configRevision: 3,
      questId: "quest-empty-task-v2",
      rows: [],
    });
  });

  it("fails the complete contract instead of silently dropping malformed rows", () => {
    expect(mapQuestTaskCatalog(null)).toBeNull();
    expect(mapQuestTaskCatalog({ data: catalogPayload })).toBeNull();
    expect(
      mapQuestTaskCatalog({
        ...catalogPayload,
        tasks: [{ task_key: "missing-required-fields" }],
      }),
    ).toBeNull();
  });
});

/**
 * The quest catalog's `logo_uri` is produced by the SAME API helper that feeds
 * shop cards (apps/api/src/point/quest-task-catalog.service.ts calls
 * resolvePublicOfferLogo, exactly like the offer catalog does). Shop cards
 * resolve that ref against the API host (see resolveLogo in api/catalogMapper),
 * so a server-relative ref becomes absolute there. The quest mapper passed a
 * hardcoded `undefined` base, so the identical ref stayed host-less and was
 * unfetchable on native. Same input shape must resolve the same way.
 */
describe("mapQuestTaskCatalog > offer logo host resolution", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("given a server-relative logo_uri > then resolves it against the API host", () => {
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");

    const catalog = mapQuestTaskCatalog({
      ...catalogPayload,
      tasks: [
        {
          task_key: "klook",
          task_kind: "brand_purchase",
          points: 50,
          sort_order: 10,
          wording_en: "Shop with Klook",
          wording_th: "ช้อปกับ Klook",
          offer: {
            id: "offer-klook",
            name: "Klook Travel",
            logo_uri: "/media/brands/klook.png",
          },
        },
      ],
    });

    expect(catalog?.rows[0].logoUri).toBe(
      "https://api-staging.gogocash.co/media/brands/klook.png",
    );
  });

  it("given an absolute logo_uri > then leaves the host alone", () => {
    vi.stubEnv("EXPO_PUBLIC_API_URL", "https://api-staging.gogocash.co");

    const catalog = mapQuestTaskCatalog(catalogPayload);
    const brandRow = catalog?.rows.find((row) => row.taskKey === "klook");

    expect(brandRow?.logoUri).toBe("https://cdn.example/klook.png");
  });
});
