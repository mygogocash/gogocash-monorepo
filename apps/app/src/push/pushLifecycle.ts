function isSuccessfulPushRefresh(outcome: unknown): boolean {
  return outcome === "registered" || outcome === "already-granted-registered";
}

export async function reconcileAuthenticatedPushRegistration(args: {
  authenticated: boolean;
  clientEnabled: boolean;
  readPreference: () => Promise<boolean>;
  refresh: () => Promise<unknown>;
}): Promise<boolean> {
  if (!args.authenticated || !args.clientEnabled) return false;
  try {
    if (!(await args.readPreference())) return false;
    return isSuccessfulPushRefresh(await args.refresh());
  } catch (error) {
    console.warn(
      "[push] reconcile failed:",
      error instanceof Error ? error.message : error,
    );
    return false;
  }
}

export function safeNotificationPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const path = value.trim();
  if (!/^\/(?!\/)/.test(path) || path.includes("\\")) return null;
  return path;
}

export function notificationResponsePath(response: unknown): string | null {
  const value = response as {
    notification?: {
      request?: { content?: { data?: { path?: unknown } } };
    };
  } | null;
  return safeNotificationPath(
    value?.notification?.request?.content?.data?.path,
  );
}
