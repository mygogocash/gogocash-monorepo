import { describe, expect, it, vi } from "vitest";

import { createMobileApiClient } from "@mobile/api/client";
import { recordQuestTaskActivity } from "@mobile/api/questTaskAnalytics";

const requestIdentity = { accessToken: "token-a", accountId: "user-a" };

describe("quest task first-party analytics", () => {
  it("posts a batched body to /point/quest-tasks/events", async () => {
    const post = vi.fn().mockResolvedValue({ recorded: 2, skipped: 0 });
    const getClient = vi.fn().mockResolvedValue({ post });

    await expect(
      recordQuestTaskActivity(
        {
          apiUrl: "https://api-staging.gogocash.co",
          questId: "507f1f77bcf86cd799439011",
          requestIdentity,
          events: [
            {
              eventType: "view",
              taskKey: "brand",
              taskType: "brand_purchase",
              taskIndex: 0,
            },
            { eventType: "click", taskKey: "brand", taskIndex: 0 },
          ],
        },
        { getClient },
      ),
    ).resolves.toBe(true);

    expect(post).toHaveBeenCalledWith(
      "/point/quest-tasks/events",
      {
        questId: "507f1f77bcf86cd799439011",
        events: [
          {
            eventType: "view",
            taskKey: "brand",
            taskType: "brand_purchase",
            taskIndex: 0,
          },
          { eventType: "click", taskKey: "brand", taskIndex: 0 },
        ],
      },
      undefined,
      { expectedSessionIdentity: requestIdentity },
    );
  });

  it("fails quietly when the client rejects", async () => {
    const getClient = vi.fn().mockRejectedValue(new Error("offline"));

    await expect(
      recordQuestTaskActivity(
        {
          apiUrl: "https://api-staging.gogocash.co",
          questId: "507f1f77bcf86cd799439011",
          requestIdentity,
          events: [{ eventType: "view", taskKey: "brand" }],
        },
        { getClient },
      ),
    ).resolves.toBe(false);
  });

  it("returns false for empty events or missing ids without calling the client", async () => {
    const getClient = vi.fn();
    await expect(
      recordQuestTaskActivity(
        {
          apiUrl: "https://api-staging.gogocash.co",
          questId: "507f1f77bcf86cd799439011",
          requestIdentity,
          events: [],
        },
        { getClient },
      ),
    ).resolves.toBe(false);
    expect(getClient).not.toHaveBeenCalled();
  });

  it("fails quietly for a malformed runtime identity", async () => {
    const getClient = vi.fn();

    await expect(
      recordQuestTaskActivity(
        {
          apiUrl: "https://api.test",
          questId: "507f1f77bcf86cd799439011",
          requestIdentity: undefined as never,
          events: [{ eventType: "view", taskKey: "brand" }],
        },
        { getClient },
      ),
    ).resolves.toBe(false);
    expect(getClient).not.toHaveBeenCalled();
  });

  it("fails closed before transport when account B replaces the initiating account A", async () => {
    const fetchImpl = vi.fn();
    const client = createMobileApiClient({
      baseUrl: "https://api.test",
      fetchImpl,
      sessionStore: {
        clearSession: vi.fn(),
        getSession: vi.fn().mockResolvedValue({
          _id: "user-b",
          access_token: "token-b",
        }),
        setSession: vi.fn(),
      },
    });

    await expect(
      recordQuestTaskActivity(
        {
          apiUrl: "https://api.test",
          questId: "507f1f77bcf86cd799439011",
          requestIdentity,
          events: [{ eventType: "click", taskKey: "brand" }],
        },
        { getClient: vi.fn().mockResolvedValue(client) },
      ),
    ).resolves.toBe(false);

    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
