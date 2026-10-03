/**
 * Distribution identity from the native expo-updates channel (#2995).
 *
 * This module has no app imports on purpose. Many test files mock
 * `@mobile/config/env` with a factory that defines only `getMobileEnv`, and
 * Vitest throws when code touches an export such a factory does not define.
 * Feature gates, the OTA hook and Play Integrity therefore import the channel
 * helpers from here; env.ts re-exports them for everything else.
 */

/**
 * Solana dApp Store lanes. Each is the eas.json channel of the same-named
 * build profile. They keep expo-updates enabled so this channel is reported,
 * but no EAS branch is mapped to them and they take no OTA, no Play Integrity
 * token and no GoGoPass (Play Billing).
 */
export const DAPP_STORE_UPDATE_CHANNELS = [
  "production-dappstore",
  "dappstore-devnet",
] as const;

export type DappStoreUpdateChannel =
  (typeof DAPP_STORE_UPDATE_CHANNELS)[number];

/** Exact match only: no trimming, no case folding. */
export function isDappStoreUpdateChannel(channel: string | undefined): boolean {
  return (DAPP_STORE_UPDATE_CHANNELS as readonly string[]).includes(
    channel ?? "",
  );
}

/**
 * The immutable expo-updates channel of this binary. Undefined in Expo Go, on
 * a dev client, on local web, and when expo-updates is disabled.
 */
export function readNativeUpdateChannel(): string | undefined {
  try {
    const updates = require("expo-updates") as {
      channel?: unknown;
      default?: { channel?: unknown };
    };
    const channel = updates.channel ?? updates.default?.channel;
    return typeof channel === "string" && channel.trim()
      ? channel.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Device gate D0 (#2999): one logcat line naming the distribution this binary
 * resolved, so QA can prove which lane an APK belongs to. The channel is a
 * build-profile name from eas.json, not user data.
 */
export function formatDistributionMarker(channel: string | undefined): string {
  const dappStore = isDappStoreUpdateChannel(channel) ? "yes" : "no";
  return `[gogocash] distribution channel=${channel ?? "none"} dappstore=${dappStore}`;
}

export function logDistributionMarker(
  log: (message: string) => void = console.log,
  channel: string | undefined = readNativeUpdateChannel(),
): void {
  log(formatDistributionMarker(channel));
}
