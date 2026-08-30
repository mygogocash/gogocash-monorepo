export const PUSH_SUBSCRIPTION_CHANGE_MESSAGE =
  "gogocash:push-subscription-change";

/**
 * Validate the service-worker message and refresh only while a member session
 * is active. The payload is untrusted browser data; no other message shape can
 * trigger a registration write.
 */
export async function handlePushSubscriptionChangeMessage(
  event: { data?: unknown },
  args: { authenticated: boolean; refresh: () => Promise<unknown> },
): Promise<boolean> {
  if (!args.authenticated) return false;
  const data = event.data as { type?: unknown } | null;
  if (
    !data ||
    typeof data !== "object" ||
    data.type !== PUSH_SUBSCRIPTION_CHANGE_MESSAGE
  ) {
    return false;
  }
  await args.refresh();
  return true;
}
