/**
 * How a sentence names a member (D3, #3667): the username, else the user ID,
 * else "the member" for a row whose account is gone. Never the email. A cell
 * that shows a member uses `MemberCell` instead, which shows the user ID alone
 * when there is no username.
 */
export function memberWords(
  username: string | null | undefined,
  userId: string | null | undefined,
): string {
  return username?.trim() || userId?.trim() || "the member";
}
