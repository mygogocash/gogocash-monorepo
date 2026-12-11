import { useState } from "react";

/** My Rating Score's tabs, look B. */
type ScoreGuideTab = "levels" | "earn" | "perks";

/**
 * The guide's tab. CustomerCreditScoreScreen holds it above the desktop line (1024),
 * where the screen swaps the drawn guide for today's page and unmounts the one it
 * leaves, so a fold, an unfold or a rotation keeps it.
 */
export type ScoreGuideTabState = {
  readonly tab: ScoreGuideTab;
  readonly setTab: (tab: ScoreGuideTab) => void;
};

/** Opens on Earn more points, the tab the owner reviewed first. */
export function useScoreGuideTab(): ScoreGuideTabState {
  const [tab, setTab] = useState<ScoreGuideTab>("earn");
  return { tab, setTab };
}
