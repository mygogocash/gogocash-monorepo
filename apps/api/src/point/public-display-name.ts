import { createHash } from 'node:crypto';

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

/**
 * The leaderboard name for one member: their masked username, or, when they
 * never set one, a masked `GoGo-xxxx` handle so the row does not render as a
 * blank name with a "?" avatar. The handle hashes the member id, so it is
 * stable across polls and reveals nothing of the id; only the masked form
 * leaves the server.
 */
export function publicLeaderboardName(
  username: unknown,
  memberId: unknown,
): string {
  const masked = maskPublicDisplayName(username);
  if (masked) return masked;
  const id = memberId == null ? '' : String(memberId).trim();
  if (!id) return '';
  const tag = createHash('sha256')
    .update(`quest-leaderboard-name:${id}`)
    .digest('hex')
    .slice(0, 4);
  return maskPublicDisplayName(`GoGo-${tag}`);
}
