/**
 * LINE access tokens are bound to a channel `client_id`. Mini-app LIFF and
 * native Android LINE Login are different LINE channel types, so production
 * must accept both without replacing the mini-app id.
 *
 * `LINE_CHANNEL_ID` stays the mini-app / LIFF prefix.
 * `LINE_NATIVE_CHANNEL_ID` is the LINE Login channel used by the Play SDK.
 */
export function resolveLineChannelAllowlist(env: {
  LINE_CHANNEL_ID?: string | null;
  LINE_NATIVE_CHANNEL_ID?: string | null;
}): string[] {
  const ids = [env.LINE_CHANNEL_ID, env.LINE_NATIVE_CHANNEL_ID]
    .map((value) => value?.trim() ?? '')
    .filter(Boolean);
  return [...new Set(ids)];
}

export function isAllowedLineChannel(
  clientId: unknown,
  allowed: readonly string[],
): boolean {
  return typeof clientId === 'string' && allowed.includes(clientId);
}
