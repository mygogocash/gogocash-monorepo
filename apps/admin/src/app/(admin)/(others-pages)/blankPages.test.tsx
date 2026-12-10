// @vitest-environment happy-dom
/**
 * The menu's drawn pages that are not built yet (owner, 25 Oct 2026: "apply
 * them > keep the page blank"). Each opens with its own tab title and nothing
 * on the page; the design is applied once its server is ready.
 */
import { cleanup, render } from "@testing-library/react";
import type { Metadata } from "next";
import type { ComponentType } from "react";
import { afterEach, describe, expect, it } from "vitest";

import CashFlowPage, {
  metadata as cashFlow,
} from "./transactions/cash-flow/page";
import InboxOverviewPage, { metadata as inboxOverview } from "./inbox/page";
import MoneyOverviewPage, { metadata as moneyOverview } from "./money/page";
import QuestHomePage, { metadata as questHome } from "./quest/home/page";
import QuestTasksPage, { metadata as questTasks } from "./quest/tasks/page";
import QuestWinnersPage, {
  metadata as questWinners,
} from "./quest/winners/page";
import RankPrizesPage, {
  metadata as rankPrizes,
} from "./quest/rank-prizes/page";

afterEach(() => cleanup());

const PAGES: [string, ComponentType, Metadata][] = [
  // The section overviews (founder, 10 Dec 2026) while section-overview is off.
  ["Inbox overview", InboxOverviewPage, inboxOverview],
  ["Money overview", MoneyOverviewPage, moneyOverview],
  ["Cash flow", CashFlowPage, cashFlow],
  ["Quest home", QuestHomePage, questHome],
  ["Quest tasks", QuestTasksPage, questTasks],
  ["Winners", QuestWinnersPage, questWinners],
  ["Rank prizes", RankPrizesPage, rankPrizes],
];

describe("blank pages the menu opens before they are built", () => {
  it.each(PAGES)(
    "%s > given the page opens > then the tab is named and the page is blank",
    (name, Page, meta) => {
      const { container } = render(<Page />);

      expect(container.innerHTML).toBe("");
      expect(meta.title).toBe(`${name} | GoGoCash Admin`);
    },
  );
});
