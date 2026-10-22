import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// CustomerQuestScreen renders inside AccountPageShell, which reaches i18n/LocaleProvider
// (-> CustomerLocaleRegionControl -> expo-localization -> expo-modules-core, which touches
// the native `expo` global that does not exist under happy-dom: "__DEV__ is not defined").
// Device locale is not under test, so mock the module at the seam — the same pattern the
// wallet/auth/profile/discovery render tests use. (No @mobile/observability mock needed:
// this screen does not import Sentry — verified in source.)
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// bus.ts reads expo-constants for super-properties when quest telemetry mounts.
vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      version: "1.0.0",
      ios: { buildNumber: "1" },
      android: { versionCode: 1 },
    },
  },
}));

vi.mock("@mobile/api/questTaskAnalytics", () => ({
  recordQuestTaskActivity: vi.fn().mockResolvedValue(true),
}));

// Quest definitions come from the public catalog; authenticated progress is merged into those
// definitions by quest_id + task_key rather than rendered as a second list.
type QuestRowLike = Record<string, unknown> & { key: string };
type HookResultLike = {
  error: null;
  retry: () => void;
  rows: QuestRowLike[];
  status: "error" | "loading" | "ready";
};

type CatalogHookResultLike = HookResultLike & {
  catalogSource: "canonical";
  configRevision: number;
  questId: string | null;
};

const PERSONAL_ROWS: QuestRowLike[] = [
  {
    current: 1,
    href: "/shop/offer-1",
    icon: "go",
    key: "quest:brand",
    questId: "quest",
    points: "+50 Points",
    progressLabel: "1 / 1 purchase",
    state: "completed",
    stateLabel: "Completed",
    target: 1,
    taskKey: "brand",
    taskType: "brand_purchase",
    title: "Brand purchase task",
    unit: "purchase",
  },
  {
    capLabel: "Reward limit reached",
    capReached: true,
    capReason: "max_referrals_per_user",
    current: 2,
    icon: "glow",
    key: "quest:referral",
    questId: "quest",
    points: "+75 Points",
    progressLabel: "2 / 2 referrals",
    state: "in_progress",
    stateLabel: "In progress",
    target: 2,
    taskKey: "referral",
    taskType: "friend_referral",
    title: "Friend referral task",
    unit: "referral",
  },
  {
    current: 125000,
    icon: "orbit",
    key: "quest:spend",
    questId: "quest",
    points: "+100 Points",
    progressLabel: "THB 1,250 / THB 1,500",
    state: "compensated",
    stateLabel: "Reversed",
    target: 150000,
    taskKey: "spend",
    taskType: "spend_target",
    title: "Spend target task",
    unit: "thb_minor",
  },
  {
    current: 0,
    href: "/shop/offer-2",
    icon: "go",
    key: "quest:not-started",
    questId: "quest",
    points: "+25 Points",
    progressLabel: "0 / 1 purchase",
    state: "not_started",
    stateLabel: "Not started",
    target: 1,
    taskKey: "not-started",
    taskType: "brand_purchase",
    title: "Not started task",
    unit: "purchase",
  },
];

const CATALOG_ROWS: QuestRowLike[] = [
  {
    current: 0,
    href: "/shop/offer-1",
    icon: "go",
    key: "quest:brand",
    points: "+50 Points",
    progressLabel: "",
    questId: "quest",
    state: "not_started",
    stateLabel: "",
    target: 1,
    taskKey: "brand",
    taskType: "brand_purchase",
    title: "Brand purchase task",
    unit: "purchase",
  },
  {
    current: 0,
    icon: "glow",
    key: "quest:referral",
    points: "+75 Points",
    progressLabel: "",
    questId: "quest",
    state: "not_started",
    stateLabel: "",
    target: 3,
    taskKey: "referral",
    taskType: "friend_referral",
    title: "Friend referral task",
    unit: "referral",
  },
  {
    current: 0,
    icon: "orbit",
    key: "quest:spend",
    points: "+100 Points",
    progressLabel: "",
    questId: "quest",
    state: "not_started",
    stateLabel: "",
    target: 150000,
    taskKey: "spend",
    taskType: "spend_target",
    title: "Spend target task",
    unit: "thb_minor",
  },
  {
    current: 0,
    href: "/shop/offer-2",
    icon: "go",
    key: "quest:not-started",
    points: "+25 Points",
    progressLabel: "",
    questId: "quest",
    state: "not_started",
    stateLabel: "",
    target: 1,
    taskKey: "not-started",
    taskType: "brand_purchase",
    title: "Not started task",
    unit: "purchase",
  },
];

const ready = (rows: QuestRowLike[]): HookResultLike => ({
  error: null,
  retry: vi.fn(),
  rows,
  status: "ready",
});

const readyCatalog = (rows: QuestRowLike[]): CatalogHookResultLike => ({
  ...ready(rows),
  catalogSource: "canonical",
  configRevision: 0,
  questId:
    typeof rows[0]?.questId === "string" ? String(rows[0].questId) : "quest",
});

let progressState: HookResultLike;
let catalogState: CatalogHookResultLike;

vi.mock("@mobile/quest/questTaskResource", () => ({
  mergeQuestTaskCatalogProgress: (
    catalogRows: QuestRowLike[],
    progressRows: QuestRowLike[],
  ) =>
    catalogRows.map((definition) => {
      const progress = progressRows.find(
        (row) =>
          row.questId === definition.questId &&
          row.taskKey === definition.taskKey,
      );
      return progress
        ? {
            ...definition,
            ...(progress.capLabel ? { capLabel: progress.capLabel } : {}),
            ...(progress.capReached ? { capReached: progress.capReached } : {}),
            ...(progress.capReason ? { capReason: progress.capReason } : {}),
            current: progress.current,
            progressLabel: progress.progressLabel,
            state: progress.state,
            stateLabel: progress.stateLabel,
          }
        : definition;
    }),
  useQuestTaskCatalog: () => catalogState,
  useQuestTaskRows: () => progressState,
}));

import { CustomerQuestScreen } from "@mobile/screens/CustomerQuestScreen";

// Wave B (B5) per-screen UX adoption for the GoGoQuest screen (quest banner, How-to-win /
// Tasks / Leaderboard tabs, my-rank card, leaderboard rows, and the Quest History view).
// RENDER suite: it MOUNTS the hub (default + history) to prove the screen still renders after
// the additive changes, AND reads the screen source to assert a behavior/source signal for
// each applied Wave A foundation.
//
// useCopy is stubbed to a passthrough in the render harness (vitest.render.config.ts), so
// tc("...") returns the English literal verbatim — getByText asserts against English copy.
const questSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerQuestScreen.tsx",
  ),
  "utf8",
);
const sectionTabsSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../components/CustomerSectionTabs.tsx",
  ),
  "utf8",
);

function renderQuest(props?: { history?: boolean }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CustomerQuestScreen, props),
    ),
  );
}

beforeEach(() => {
  catalogState = readyCatalog(CATALOG_ROWS);
  progressState = ready(PERSONAL_ROWS);
});

describe("CustomerQuestScreen (render)", () => {
  it("wires Quest and catalog refresh into the outer account scroller", () => {
    expect(questSource).toContain("useQuestPullToRefresh()");
    expect(questSource).toContain("onRefresh={refreshQuest}");
  });

  it("mounts the quest hub without throwing", () => {
    expect(() => renderQuest()).not.toThrow();
  });

  it("renders the default How-to-score hub with its three tabs", () => {
    renderQuest();
    // Tab labels come straight from webQuestTabs (mobile mock: How to score! | Task | Leaderboard).
    expect(screen.getByText("How to score!")).toBeTruthy();
    expect(screen.getByText("Task")).toBeTruthy();
    expect(screen.getByText(/Leaderboard/)).toBeTruthy();
    // "Explore other Shops" footer section renders below the grid.
    expect(screen.getByText("Explore other Shops")).toBeTruthy();
  });

  it("keeps the How-to-score tab to the sub banner only (tasks live on the Task tab)", () => {
    renderQuest();
    expect(screen.queryByText("Brand purchase task")).toBeNull();
    expect(screen.queryByText("Let’s Get the Tasks Done!")).toBeNull();
  });

  it("renders every canonical personal task type with progress, points, and completion state", () => {
    renderQuest();
    fireEvent.click(screen.getByText("Task"));

    expect(screen.getByText("Brand purchase task")).toBeTruthy();
    expect(screen.getByText("Friend referral task")).toBeTruthy();
    expect(screen.getByText("Spend target task")).toBeTruthy();
    expect(screen.getByText("1 / 1 purchase")).toBeTruthy();
    expect(screen.getByText("2 / 2 referrals")).toBeTruthy();
    expect(screen.getByText("THB 1,250 / THB 1,500")).toBeTruthy();
    expect(screen.getByText("Completed")).toBeTruthy();
    expect(screen.getByText("In progress")).toBeTruthy();
    expect(screen.getByText("Reward limit reached")).toBeTruthy();
    expect(screen.getByText("Reversed")).toBeTruthy();
    expect(screen.getByText("Not started")).toBeTruthy();
  });

  it("signed-in: merges progress into catalog definitions without duplicate rows", () => {
    renderQuest();
    fireEvent.click(screen.getByText("Task"));

    expect(screen.getAllByText("Brand purchase task")).toHaveLength(1);
    expect(screen.getByText("1 / 1 purchase")).toBeTruthy();
    expect(screen.queryByText("Quest progress")).toBeNull();
  });

  it("signed-out: shows catalog definitions without requiring progress", () => {
    progressState = ready([]);
    renderQuest();
    fireEvent.click(screen.getByText("Task"));

    expect(screen.getByText("Brand purchase task")).toBeTruthy();
    expect(screen.getByText("Spend target task")).toBeTruthy();
    expect(screen.queryByText("Quest progress")).toBeNull();
    expect(screen.queryByText("No active quest tasks right now.")).toBeNull();
  });

  it("shows an explicit empty state when the catalog has no active tasks", () => {
    catalogState = readyCatalog([]);
    catalogState.questId = null;
    progressState = ready([]);
    renderQuest();
    fireEvent.click(screen.getByText("Task"));

    expect(screen.getByText("No active quest tasks right now.")).toBeTruthy();
  });

  // #1898 (PH launch): quest days are enum-locked to Asia/Bangkok, so the rollover
  // is 17:00 UTC — local midnight only on UTC+7. PH is UTC+8 and resets at 01:00.
  // The copy must state the device's real local time, never a hardcoded midnight.
  it("states the real local reset time on a PH device (UTC+8)", () => {
    const offset = vi
      .spyOn(Date.prototype, "getTimezoneOffset")
      .mockReturnValue(-480);
    try {
      renderQuest();
      fireEvent.click(screen.getByText("Task"));

      expect(screen.getByText("Tasks reset daily at 1:00 AM")).toBeTruthy();
    } finally {
      offset.mockRestore();
    }
  });

  it("states midnight on a TH device (UTC+7), where the enum lines up", () => {
    const offset = vi
      .spyOn(Date.prototype, "getTimezoneOffset")
      .mockReturnValue(-420);
    try {
      renderQuest();
      fireEvent.click(screen.getByText("Task"));

      expect(screen.getByText("Tasks reset daily at 12:00 AM")).toBeTruthy();
    } finally {
      offset.mockRestore();
    }
  });

  it("mounts the quest history view without throwing", () => {
    expect(() => renderQuest({ history: true })).not.toThrow();
  });

  it("renders the quest history leaderboard + honest empty rewards (no fabricated insight)", () => {
    renderQuest({ history: true });
    expect(screen.getByText("How shoppers rank")).toBeTruthy();
    expect(screen.queryByText("A quick read on your months")).toBeNull();
    expect(screen.getByText("Which period do you want to see?")).toBeTruthy();
    // Closed-quest rewards API is not wired — show the real empty-rewards copy.
    expect(
      screen.getByText(
        "No bonuses yet—complete quest tasks during a round to unlock extra points and perks.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("March top-10 bonus")).toBeNull();
  });
});

describe("CustomerQuestScreen — Wave B (B5) foundations adopted (source signals)", () => {
  it("tab labels read normal weight — the active underline carries the emphasis", () => {
    // Design feedback 2026-07-10: วิธีชนะ!/ภารกิจ/ตารางอันดับ carried a 600
    // weight on every tab; the mint underline + color already mark the active
    // one.
    expect(sectionTabsSource).toMatch(/tabText:[\s\S]*?fontWeight: "400"/);
  });

  // #1227 — the task pill trailed a dollar-circle icon (imported under the alias
  // `CoinIcon`, which is how a `$` mark survived review on a THB product) while
  // the leaderboard beside it used the ฿ QuestCoinIcon. One unit, two currencies.
  it("given the task points pill > then it renders no dollar glyph", () => {
    // Assert against code with comments stripped: a bare grep would also match
    // the note explaining the removal, which is prose, not a receipt.
    const code = questSource
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(code).not.toMatch(/CircleDollarSign/);
    expect(code).not.toMatch(/<CoinIcon/);
  });

  it("given the leaderboard > then the ฿ QuestCoinIcon still renders", () => {
    // The fix removes the wrong mark, not the right one.
    //
    // 18 -> 14 on 2026-08-14 with the row resize (72pt -> 52/64pt): the glyph scaled with
    // everything else around it. The guarantee is that the ฿ mark is still THERE — pinning
    // the old size would fail the row for shrinking, which is what was asked for.
    expect(questSource).toContain("QuestCoinIcon");
    expect(questSource).toMatch(/<QuestCoinIcon size=\{\d+\} \/>/);
    // Both variants draw it: the compact GoGoQuest row and the stacked history row.
    // Three now: both leaderboard variants plus the My Rank card's points figure.
    expect(questSource.match(/<QuestCoinIcon /g)).toHaveLength(3);
  });

  it("names its haptic moments through the policy, not the verbs", () => {
    expect(questSource).toContain('from "@mobile/lib/hapticMoment"');
    expect(questSource).not.toContain("haptics.impact(");
  });

  it("fires the valueChanged tick from the tab-strip selection handler, only for a new tab", () => {
    // The tab MotionPressable onPress must both switch the tab and fire the haptic.
    // (2026-08-12: the restored inline segmented strip presses with tab.id.)
    // Haptic language (2026-10-22): a tab is a value changed, so reselecting is silent.
    expect(questSource).toMatch(/setActiveTab\(tab\.id\)/);
    expect(questSource).toMatch(
      /onPress=\{\(\) => \{\s*if \(tab\.id !== activeTab\) playHaptic\("segmentChange"\);\s*setActiveTab\(tab\.id\);\s*\}\}/,
    );
  });

  it("caps the task titles with numberOfLines so they don't overflow in Thai", () => {
    // task titles (e.g. "Grocery Galaxy") grow in Thai; cap the <Text style={styles.taskName}>.
    // Format-agnostic (\s+) so a Prettier one-line/multi-line reflow doesn't break the assertion.
    expect(questSource).toMatch(
      /numberOfLines=\{2\}\s+style=\{styles\.taskName\}/,
    );
  });

  it("caps the my-rank labels and legend with numberOfLines", () => {
    // "My Total Points" / "Your Special Tasks" grow in Thai inside fixed-size rank chrome.
    // Format-agnostic: assert numberOfLines={1} co-occurs with each style on the same <Text>
    // (Prettier may keep both props on one line or wrap them).
    //
    // The "View Points" label went with the expander on 2026-08-14 — the breakdown is a
    // legend on the card now, and it inherits the same cap.
    expect(questSource).toMatch(
      /numberOfLines=\{1\}\s+style=\{styles\.myRankLabel\}/,
    );
    expect(questSource).toMatch(
      /numberOfLines=\{1\}\s+style=\{styles\.myRankLegendText\}/,
    );
  });

  it("gives the icon-led History button a hitSlop to reach a 44px tap target", () => {
    // It declares no minHeight, so hitSlop on the MotionPressable is what reaches 44.
    //
    // "View Points" used to be asserted here too. It is gone: the founder replaced the
    // expander with an always-visible legend on 2026-08-14, so there is no longer a
    // control to size — which is a stronger answer than a bigger tap target.
    expect(questSource).toContain("hitSlop=");
    expect(questSource).not.toContain("viewPointsButton");
    expect(questSource).toMatch(
      /hitSlop=[\s\S]*?style=\{styles\.historyButton\}/,
    );
  });

  it("wires the leaderboard + my-rank + window to the real /point API, not the static fixture", () => {
    // Regression guard: the Quest leaderboard panel must consume the real resource hooks
    // (which fall back to the designed fixtures only in non-backend/design builds), NOT map
    // the static webQuestLeaderboardRows directly. On beta (accountDataSource==="backend")
    // this is what surfaces the real GoGoQuest ranking.
    expect(questSource).toContain('from "@mobile/quest/questRankResource"');
    // Named, not bare: the page reads the quest it was opened with. A bare
    // `useQuestWindow()` asks for "the quest that is open", which the server
    // pins to GoGoQuest, so a sponsor quest would render the monthly
    // campaign's window under its own banner.
    expect(questSource).toContain("useQuestWindow({ questId })");
    expect(questSource).toContain("useQuestLeaderboard(questWindow,");
    expect(questSource).toContain("useMyQuestRank(questWindow,");
    expect(questSource).toContain("leaderboard.rows");
    expect(questSource).not.toContain("webQuestLeaderboardRows.map(");
  });

  it("wires the server-owned catalog and merges authenticated progress by identity", () => {
    expect(questSource).toContain("useQuestTaskCatalog(questId)");
    expect(questSource).toContain("mergeQuestTaskCatalogProgress(");
    expect(questSource).not.toContain("useQuestBrandTasks");
    expect(questSource).not.toContain("/offer/extra-point");
  });
});
