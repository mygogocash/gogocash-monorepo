import { describe, expect, it, vi } from "vitest";

import { recordQuestTaskActivity } from "@mobile/api/questTaskAnalytics";

describe("quest task first-party analytics", () => {
  it("posts a batched body to /point/quest-tasks/events", async () => {
    const post = vi.fn().mockResolvedValue({ recorded: 2, skipped: 0 });
    const getClient = vi.fn().mockResolvedValue({ post });

    await expect(
      recordQuestTaskActivity(
        {
          apiUrl: "https://api-staging.gogocash.co",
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
        { getClient },
      ),
    ).resolves.toBe(true);

    expect(post).toHaveBeenCalledWith("/point/quest-tasks/events", {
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
    });
  });

  it("fails quietly when the client rejects", async () => {
    const getClient = vi.fn().mockRejectedValue(new Error("offline"));

    await expect(
      recordQuestTaskActivity(
        {
          apiUrl: "https://api-staging.gogocash.co",
          questId: "507f1f77bcf86cd799439011",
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
          events: [],
        },
        { getClient },
      ),
    ).resolves.toBe(false);
    expect(getClient).not.toHaveBeenCalled();
  });
});
