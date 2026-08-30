export type PushRegistrationOutcome =
  | "registered"
  | "already-granted-registered"
  | "denied"
  | "unsupported"
  | "disabled"
  | "failed";

export type PushOptInStatus =
  "enabled" | "disabled" | "denied" | "unsupported" | "retry";

/**
 * Complete the user opt-in in the only safe order: platform permission, device
 * registration, then the server preference. Every failure stays opted out and
 * becomes UI state rather than an exception.
 */
export async function completePushOptIn(args: {
  register: () => Promise<PushRegistrationOutcome>;
  updatePreference: () => Promise<boolean>;
  readPreference: () => Promise<boolean>;
  unregister: () => Promise<boolean>;
  ensurePreferenceDisabled: () => Promise<boolean>;
}): Promise<PushOptInStatus> {
  try {
    const registration = await args.register();
    if (registration === "denied") return "denied";
    if (registration === "unsupported") return "unsupported";
    if (registration === "disabled") return "disabled";
    if (registration === "failed") return "retry";

    try {
      if (await args.updatePreference()) return "enabled";
    } catch {
      // A committed write can still lose its response. Read back before
      // compensation so the UI does not claim "off" for an enabled row.
    }

    try {
      if (await args.readPreference()) return "enabled";
    } catch {
      // An unreadable state is not proof of commit; compensate fail-closed.
    }

    await args.unregister().catch(() => false);
    await args.ensurePreferenceDisabled().catch(() => false);
    return "retry";
  } catch {
    return "retry";
  }
}

/** Persist the opt-out without letting an API failure throw into the screen. */
export async function disablePushOptIn(
  updatePreference: () => Promise<boolean>,
): Promise<PushOptInStatus> {
  try {
    return (await updatePreference()) ? "enabled" : "disabled";
  } catch {
    return "retry";
  }
}
