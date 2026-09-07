import {
  mapMyQuestRank,
  questLiveRankMyRankPayload,
  questRankByQuestPath,
} from "@mobile/quest/questRankMapper";

export { questRankByQuestPath };

/**
 * "You're 4th" on a quest card, and nothing else.
 *
 * Pure on purpose — no react-query here, so the source suite can test it. The
 * hook that uses it lives in `questListResource`, and the path it calls lives
 * with the other quest paths in `questRankMapper`.
 *
 * The server answers `rank: 0` for "not on this board", which `mapMyQuestRank`
 * already reads as unplaced. Nothing is the right output there — a card
 * printing "0th" would invent a placement nobody holds, and the design's action
 * row is built to carry Play on its own.
 */
export function mapQuestCardRankLabel(payload: unknown): string | undefined {
  const mine = mapMyQuestRank(questLiveRankMyRankPayload(payload));
  return mine?.rankValue;
}
