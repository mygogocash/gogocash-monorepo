/**
 * Presentation shapes for the executive dashboard's shared chart components.
 *
 * Deliberately small. Everything the page shows is derived at render time from
 * `DashboardInsightsResponse` (`@/types/api`), so there is no parallel executive
 * domain model to keep in sync — only the two view shapes the generic chart and
 * leaderboard components accept.
 */

export type TrendPoint = { label: string; value: number; value2?: number };

export type LeaderboardRow = {
  rank: number;
  name: string;
  primary: string;
  secondary?: string;
};
