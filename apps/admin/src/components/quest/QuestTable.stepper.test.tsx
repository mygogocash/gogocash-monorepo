// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import QuestTable from "./QuestTable";

/**
 * The three-step quest editor, tested against the flag ON.
 *
 * The save chain itself — campaign, tasks, rewards, revision fences,
 * partial-save retries — is covered by QuestTable.tabs.test.tsx against the
 * single-page layout, because that chain lives in the parent component's state
 * and does not depend on which pane is showing.
 *
 * What is new here, and therefore what this file covers, is reachability: the
 * rail, which pane renders, and that an operator can still get to every control
 * the save chain reads. GGQ August shipped with an empty prize table that
 * nobody could see from the page, so "can you see and reach it" is the thing
 * worth pinning.
 */
const authMock = vi.hoisted(() => ({
  useSession: vi.fn(() => ({ data: { user: {} }, status: "authenticated" })),
}));
vi.mock("next-auth/react", () => authMock);

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/quest",
}));

const renderQuestTable = (view: "create" | "list" = "list") =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <QuestTable view={view} />
    </QueryClientProvider>,
  );

describe("QuestTable three-step editor", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_QUEST_STEPPER_ENABLED", "true");
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  /**
   * The API refuses a banner that is the wrong shape, smaller than its slot's
   * target, or over 8 MB. An operator who only learns that from a rejection
   * has already exported the file, so the rule is stated beside the boxes.
   *
   * The byte figure is read from the shared contract rather than typed here,
   * so the number the operator is shown cannot drift from the one enforced.
   */
  it("states the banner upload rule before a file is chosen", async () => {
    renderQuestTable("create");

    // The copy is broken across elements by the interpolated size, so the
    // match is on the rendered text of the paragraph, not on one text node.
    // Shape is NOT claimed here any more: it differs per group, and each group
    // heading states its own rule.
    const rule = await screen.findByText((_text, element) => {
      const content = element?.textContent ?? "";
      return (
        element?.tagName === "P" &&
        /Bigger is fine/i.test(content) &&
        /8 MB/.test(content)
      );
    });

    expect(rule).toBeTruthy();
  });

  /**
   * The hero is a fixed 16:9 frame; the sub banners are cards that size to
   * their own artwork. Printing "1216×930" beside a card reads as a demand
   * and would stop someone shipping a taller explainer graphic the API
   * accepts perfectly well.
   */
  it("states each banner group's real rule, not one rule for all three", async () => {
    renderQuestTable("create");

    // The hero keeps its exact size; the per-slot labels repeat it, so this
    // asserts the GROUP heading rather than a unique match.
    expect(await screen.findByText(/1920×1080 · required/)).toBeTruthy();
    expect(screen.getByText(/1216 wide · any height/i)).toBeTruthy();
    expect(screen.getByText(/484 wide · any height/i)).toBeTruthy();
    // The old fixed-size wording must be gone from the flexible groups.
    expect(screen.queryByText(/1216×930 · required/)).toBeNull();
  });

  it("given the flag is off > then the rail is not rendered", () => {
    vi.stubEnv("NEXT_PUBLIC_QUEST_STEPPER_ENABLED", "false");
    renderQuestTable("create");

    expect(
      screen.queryByRole("button", { name: /Step 1, General/i }),
    ).toBeNull();
  });

  it("given the flag is on > then all three steps are offered", async () => {
    renderQuestTable("create");

    expect(
      await screen.findByRole("button", { name: /Step 1, General/i }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Step 2, Rewards/i }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /Step 3, Tasks/i })).toBeTruthy();
  });

  it("given a new quest > then it opens on General, not mid-flow", async () => {
    renderQuestTable("create");

    const general = await screen.findByRole("button", {
      name: /Step 1, General/i,
    });
    expect(general.getAttribute("aria-current")).toBe("step");
  });

  /**
   * The operator asked to be guided, not blocked. No step may ever be
   * unreachable, however incomplete the quest — a disabled button here would
   * silently turn the flow into a wizard nobody agreed to.
   */
  it("given a wholly empty new quest > then every step is still reachable", async () => {
    const user = userEvent.setup();
    renderQuestTable("create");

    const tasks = await screen.findByRole("button", {
      name: /Step 3, Tasks/i,
    });
    expect(tasks.hasAttribute("disabled")).toBe(false);

    await user.click(tasks);
    expect(tasks.getAttribute("aria-current")).toBe("step");
  });

  /**
   * An empty prize table is exactly what GGQ August shipped with. The rail has
   * to say so before launch rather than leaving it to be discovered at payout.
   */
  it("given no prize tiers > then Rewards reads as needing attention", async () => {
    renderQuestTable("create");

    expect(
      await screen.findByRole("button", {
        name: /Step 2, Rewards, needs attention/i,
      }),
    ).toBeTruthy();
  });

  it("given fewer than five tasks > then Tasks reads as needing attention", async () => {
    renderQuestTable("create");

    expect(
      await screen.findByRole("button", {
        name: /Step 3, Tasks, needs attention/i,
      }),
    ).toBeTruthy();
  });

  /**
   * The campaign block used to render permanently above the tabs. It is step 1
   * now, so its controls must appear there and nowhere else — if the schedule
   * were unreachable, a quest could not be created at all.
   */
  it("given step 1 > then the campaign schedule is reachable", async () => {
    renderQuestTable("create");

    expect(
      await screen.findByLabelText("Quest start date and time"),
    ).toBeTruthy();
    expect(screen.getByLabelText("Quest end date and time")).toBeTruthy();
  });

  it("given step 3 > then the campaign schedule is no longer on screen", async () => {
    const user = userEvent.setup();
    renderQuestTable("create");

    await user.click(
      await screen.findByRole("button", { name: /Step 3, Tasks/i }),
    );

    expect(screen.queryByLabelText("Quest start date and time")).toBeNull();
  });

  /**
   * NOT COVERED HERE: that a value typed on one step survives a detour to
   * another.
   *
   * The property holds by construction — every draft lives in this component's
   * own state (campaignDraft, taskDrafts, rewardDrafts), so unmounting a pane
   * cannot discard it. Asserting it needs the editor's controls to be enabled,
   * which needs the capability and offer query mocks that
   * QuestTable.tabs.test.tsx sets up; without them the fields render disabled
   * and typing goes nowhere.
   *
   * Left untested rather than faked: an assertion that passes because nothing
   * was typed would be worse than the gap. Extracting that harness so both
   * files can share it is the follow-up.
   */
});
