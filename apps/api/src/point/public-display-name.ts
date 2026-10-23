/**
 * A member's display name as the public quest leaderboard may show it: the
 * first and last few characters around "...". The leaderboard routes are
 * unauthenticated, so they never send more of a name than the app displays.
 * That is the app's own rule, so short names stay weakly masked (a name of six
 * characters or fewer shows in full, as it always has on screen); hiding more
 * is a display change for the app, not this function.
 *
 * Mirrors the customer app's `truncateName` in
 * `apps/app/src/quest/questRankMapper.ts` character for character, so the app
 * re-applying its rule to what it receives gets the same string back and app
 * builds already in members' hands show exactly what they showed before. The
 * one exception keeps that true: a name under three characters is sent as is,
 * because the app turns "ab" into "ab...ab" but would turn "ab...ab" into
 * "ab.....ab".
 */
export function maskPublicDisplayName(name: unknown): string {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (trimmed.length < 3) return trimmed;
  if (trimmed.length <= 11) {
    return `${trimmed.slice(0, 3)}...${trimmed.slice(-3)}`;
  }
  return `${trimmed.slice(0, 6)}...${trimmed.slice(-6)}`;
}
