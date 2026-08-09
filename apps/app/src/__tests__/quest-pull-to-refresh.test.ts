import { describe, expect, it } from "vitest";

import { isQuestRefreshQueryKey } from "@mobile/quest/useQuestPullToRefresh";

describe("Quest pull-to-refresh query scope", () => {
  it("includes every Quest-owned query family", () => {
    expect(isQuestRefreshQueryKey(["quest-window", "api"])).toBe(true);
    expect(isQuestRefreshQueryKey(["quest-live-rank", "round"])).toBe(true);
    expect(isQuestRefreshQueryKey(["quest-task-progress", "member"])).toBe(
      true,
    );
    expect(isQuestRefreshQueryKey(["quest-task-catalog", "en"])).toBe(true);
  });

  it("does not refresh unrelated account or catalog queries through the Quest predicate", () => {
    expect(
      isQuestRefreshQueryKey(["customer-account-resource", "wallet"]),
    ).toBe(false);
    expect(isQuestRefreshQueryKey(["offer-search"])).toBe(false);
    expect(isQuestRefreshQueryKey([])).toBe(false);
  });
});
