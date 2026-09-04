import { CustomerQuestScreen } from "@mobile/screens/CustomerQuestScreen";

/**
 * Guest and signed-in `/quest/leaderboard`.
 *
 * This path used to fall through `app/quest/[questId]` with questId set to the
 * word "leaderboard", which then called GET /point/quest-leaderboard/leaderboard
 * and 400'd. Same pattern as `/quest/history`: a static file owns the URL so
 * the segment is never a quest id. The screen then resolves the live quest and
 * addresses the board by that id.
 */
export default function QuestLeaderboardRoute() {
  return <CustomerQuestScreen />;
}
