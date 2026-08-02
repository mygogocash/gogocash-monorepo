import {
  QuestScoreRankedEvidenceRow,
  QuestScoreTieCohortEvidence,
  questScoreChecksum,
} from 'src/tasks/quest-conversion-score-operator';

export type QuestScoreProjectionEvidenceRow = {
  user_id: unknown;
  conversion_points: number;
  merchant_bonus_points: number;
  threshold_bonus_points: number;
  referral_points: number;
  social_points: number;
  score: number;
  source_high_water: string;
};

export type QuestScoreProjectionEvidence = {
  projectionHash: string;
  rankedLeaderboardHash: string;
  rankedRows: QuestScoreRankedEvidenceRow[];
  rankedRowsHash: string;
  tieCohorts: QuestScoreTieCohortEvidence[];
  tieCohortsHash: string;
};

export function canonicalQuestScoreProjectionEvidence(
  rows: QuestScoreProjectionEvidenceRow[],
): QuestScoreProjectionEvidence {
  const positiveRows = [...rows]
    .filter((row) => Number(row.score) > 0)
    .sort(
      (left, right) =>
        Number(right.score) - Number(left.score) ||
        String(left.user_id).localeCompare(String(right.user_id)),
    );

  const rankedRows = positiveRows.map((row, index) => {
    const rowPreimage = {
      rank: index + 1,
      user_key: hashIdentity(row.user_id),
      conversion_points: row.conversion_points,
      merchant_bonus_points: row.merchant_bonus_points,
      threshold_bonus_points: row.threshold_bonus_points,
      referral_points: row.referral_points,
      social_points: row.social_points,
      score: row.score,
      source_high_water_hash: questScoreChecksum({
        source_high_water: row.source_high_water,
      }),
    };
    return {
      ...rowPreimage,
      row_hash: questScoreChecksum(rowPreimage),
    };
  });

  const tieCohorts: QuestScoreTieCohortEvidence[] = [];
  for (let start = 0; start < rankedRows.length;) {
    let end = start + 1;
    while (
      end < rankedRows.length &&
      rankedRows[end].score === rankedRows[start].score
    ) {
      end += 1;
    }
    if (end - start > 1) {
      const cohortPreimage = {
        score: rankedRows[start].score,
        start_rank: start + 1,
        end_rank: end,
        user_keys: rankedRows.slice(start, end).map((row) => row.user_key),
        row_hashes: rankedRows.slice(start, end).map((row) => row.row_hash),
      };
      tieCohorts.push({
        ...cohortPreimage,
        cohort_hash: questScoreChecksum(cohortPreimage),
      });
    }
    start = end;
  }

  const rankedRowsHash = questScoreChecksum(rankedRows);
  return {
    projectionHash: questScoreChecksum(
      [...rankedRows]
        .sort((left, right) => left.user_key.localeCompare(right.user_key))
        .map(({ rank: _rank, row_hash: _rowHash, ...row }) => row),
    ),
    rankedLeaderboardHash: rankedRowsHash,
    rankedRows,
    rankedRowsHash,
    tieCohorts,
    tieCohortsHash: questScoreChecksum(tieCohorts),
  };
}

function hashIdentity(value: unknown): string {
  return questScoreChecksum({ id: String(value ?? '') });
}
