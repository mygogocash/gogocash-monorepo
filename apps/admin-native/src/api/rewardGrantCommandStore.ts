/**
 * Durable identity for an unresolved native reward command.
 *
 * A gateway timeout can happen after the API committed a reward. The next
 * attempt must therefore resend the exact Idempotency-Key even after React
 * state, the component, or the whole app has restarted. The record is scoped
 * to both the authenticated admin and the normalized economic intent so a
 * different login or edited form cannot inherit the key accidentally.
 */
import { Platform } from "react-native";

import type { SecureStoreLike } from "@admin/auth/adminSessionStore";

import {
  type RewardGrantReceipt,
  type ValueGrant,
  createRewardGrantIdempotencyKey,
  isValidRewardGrantReceipt,
  isValidRewardGrantIdempotencyKey,
  normalizeRewardGrantIntent,
} from "./valueGrantApi";

export const REWARD_GRANT_COMMAND_STORAGE_KEY =
  "gogocash.admin.pendingRewardGrant.v1";

type RewardGrantCommandIdentity = Readonly<{
  environment: string;
  ownerId: string;
  intent: string;
  key: string;
}>;

export type PendingRewardGrantCommand = RewardGrantCommandIdentity &
  Readonly<{ state: "pending" }>;

export type ConfirmedRewardGrantCommand = RewardGrantCommandIdentity &
  Readonly<{
    state: "confirmed";
    receipt: RewardGrantReceipt;
  }>;

export type DurableRewardGrantCommand =
  PendingRewardGrantCommand | ConfirmedRewardGrantCommand;

export type RewardGrantCommandStore = {
  stage(ownerId: string, grant: ValueGrant): Promise<DurableRewardGrantCommand>;
  load(ownerId: string): Promise<DurableRewardGrantCommand | null>;
  confirmIfMatches(
    command: PendingRewardGrantCommand,
    receipt: RewardGrantReceipt,
  ): Promise<ConfirmedRewardGrantCommand>;
  discardPendingIfMatches(command: PendingRewardGrantCommand): Promise<boolean>;
  acknowledgeConfirmedIfMatches(
    command: ConfirmedRewardGrantCommand,
  ): Promise<boolean>;
};

export function canonicalRewardGrantEnvironment(raw: string): string {
  const configured = raw.trim();
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    throw new RewardGrantCommandStoreUnavailableError(
      "invalid API environment",
    );
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    throw new RewardGrantCommandStoreUnavailableError(
      "invalid API environment",
    );
  }
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/+$/, "");
}

function environmentScope(environment: string): string {
  // The exact origin is also persisted and compared, so a theoretical hash
  // collision fails closed instead of sharing a command. This hash only keeps
  // the SecureStore key within its portable character/length limits.
  let hash = 0x811c9dc5;
  for (const character of environment) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function rewardGrantCommandStorageKey(environmentRaw: string): string {
  const environment = canonicalRewardGrantEnvironment(environmentRaw);
  return `${REWARD_GRANT_COMMAND_STORAGE_KEY}.${environmentScope(environment)}`;
}

export class RewardGrantCommandStoreUnavailableError extends Error {
  constructor(reason: string) {
    super(
      `Secure storage is unavailable (${reason}). No reward request was sent.`,
    );
    this.name = "RewardGrantCommandStoreUnavailableError";
  }
}

export class UnresolvedRewardGrantCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnresolvedRewardGrantCommandError";
  }
}

function unresolved(message: string): UnresolvedRewardGrantCommandError {
  return new UnresolvedRewardGrantCommandError(message);
}

function parseCommand(raw: string | null): DurableRewardGrantCommand | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof value.ownerId !== "string" ||
      !value.ownerId.trim() ||
      value.ownerId !== value.ownerId.trim() ||
      typeof value.environment !== "string" ||
      value.environment !==
        canonicalRewardGrantEnvironment(value.environment) ||
      typeof value.intent !== "string" ||
      !value.intent ||
      typeof value.key !== "string" ||
      !isValidRewardGrantIdempotencyKey(value.key)
    ) {
      throw new Error("invalid record");
    }
    const identity: RewardGrantCommandIdentity = {
      environment: value.environment,
      ownerId: value.ownerId,
      intent: value.intent,
      key: value.key,
    };
    // Records written before the receipt journal shipped had no discriminator.
    // They are unresolved commands and therefore migrate as pending, never as
    // an inferred success.
    if (value.state === undefined || value.state === "pending") {
      return { ...identity, state: "pending" };
    }
    if (
      value.state === "confirmed" &&
      isValidRewardGrantReceipt(value.receipt)
    ) {
      return { ...identity, state: "confirmed", receipt: value.receipt };
    }
    throw new Error("invalid record state");
  } catch {
    // Never delete or replace an unverifiable money command automatically.
    // An operator has to reconcile whether it landed before another grant can
    // safely be staged.
    throw unresolved(
      "The unresolved reward command cannot be verified. Reconcile it before granting another reward.",
    );
  }
}

function sameCommandIdentity(
  left: RewardGrantCommandIdentity,
  right: RewardGrantCommandIdentity,
): boolean {
  return (
    left.environment === right.environment &&
    left.ownerId === right.ownerId &&
    left.intent === right.intent &&
    left.key === right.key
  );
}

function sameReceipt(
  left: RewardGrantReceipt,
  right: RewardGrantReceipt,
): boolean {
  return (
    left.conversionId === right.conversionId &&
    left.providerConversionId === right.providerConversionId &&
    left.memberId === right.memberId &&
    left.status === right.status &&
    left.amount === right.amount &&
    left.currency === right.currency
  );
}

function createQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

export function createSecureRewardGrantCommandStore(
  secureStore: SecureStoreLike,
  options: {
    environment: string;
    key?: string;
    createKey?: () => string;
  },
): RewardGrantCommandStore {
  const environment = canonicalRewardGrantEnvironment(options.environment);
  const storageKey = options.key ?? rewardGrantCommandStorageKey(environment);
  const createKey = options.createKey ?? createRewardGrantIdempotencyKey;
  const enqueue = createQueue();

  const read = async (): Promise<DurableRewardGrantCommand | null> =>
    parseCommand(await secureStore.getItemAsync(storageKey));

  const createPending = async (
    ownerId: string,
    intent: string,
    previousKey?: string,
  ): Promise<PendingRewardGrantCommand> => {
    const key = createKey();
    if (!isValidRewardGrantIdempotencyKey(key) || key === previousKey) {
      throw new Error("Could not create a valid reward command identity.");
    }
    const command: PendingRewardGrantCommand = {
      environment,
      ownerId,
      intent,
      key,
      state: "pending",
    };
    await secureStore.setItemAsync(storageKey, JSON.stringify(command));
    return command;
  };

  return {
    async stage(ownerIdRaw, grant) {
      return enqueue(async () => {
        const ownerId = ownerIdRaw.trim();
        if (!ownerId) {
          throw unresolved("The signed-in admin identity is missing.");
        }
        const intent = normalizeRewardGrantIntent(grant);
        const existing = await read();
        if (existing) {
          if (existing.environment !== environment) {
            throw unresolved(
              "Another API environment has an unresolved reward command. Reconcile it there first.",
            );
          }
          if (existing.ownerId !== ownerId) {
            throw unresolved(
              "Another admin has a reward command on this device. Reconcile or acknowledge it under that account first.",
            );
          }
          if (existing.state === "confirmed") {
            if (existing.intent === intent) return existing;
            // Approving a specifically described different grant is an
            // explicit new-intent transition. It may replace the old receipt,
            // but it must receive a fresh key.
            return createPending(ownerId, intent, existing.key);
          }
          if (existing.intent !== intent) {
            throw unresolved(
              "An earlier reward has an unresolved outcome. Retry that exact reward before starting a different one.",
            );
          }
          return existing;
        }

        return createPending(ownerId, intent);
      });
    },

    async load(ownerIdRaw) {
      return enqueue(async () => {
        const ownerId = ownerIdRaw.trim();
        if (!ownerId)
          throw unresolved("The signed-in admin identity is missing.");
        const command = await read();
        if (!command) return null;
        if (command.environment !== environment) {
          throw unresolved(
            "Another API environment has a reward command. Reconcile it there first.",
          );
        }
        if (command.ownerId !== ownerId) {
          throw unresolved(
            "Another admin has a reward command on this device. Reconcile or acknowledge it under that account first.",
          );
        }
        return command;
      });
    },

    async confirmIfMatches(command, receipt) {
      return enqueue(async () => {
        if (!isValidRewardGrantReceipt(receipt)) {
          throw unresolved("The reward receipt cannot be verified.");
        }
        const current = await read();
        if (!current || !sameCommandIdentity(current, command)) {
          throw unresolved(
            "The reward journal changed before its receipt could be secured.",
          );
        }
        if (current.state === "confirmed") {
          if (!sameReceipt(current.receipt, receipt)) {
            throw unresolved(
              "The confirmed reward receipt does not match the server response.",
            );
          }
          return current;
        }
        const confirmed: ConfirmedRewardGrantCommand = {
          ...current,
          state: "confirmed",
          receipt,
        };
        await secureStore.setItemAsync(storageKey, JSON.stringify(confirmed));
        return confirmed;
      });
    },

    async discardPendingIfMatches(command) {
      return enqueue(async () => {
        const current = await read();
        if (
          !current ||
          current.state !== "pending" ||
          !sameCommandIdentity(current, command)
        ) {
          return false;
        }
        await secureStore.deleteItemAsync(storageKey);
        return true;
      });
    },

    async acknowledgeConfirmedIfMatches(command) {
      return enqueue(async () => {
        const current = await read();
        if (
          !current ||
          current.state !== "confirmed" ||
          !sameCommandIdentity(current, command) ||
          !sameReceipt(current.receipt, command.receipt)
        ) {
          return false;
        }
        await secureStore.deleteItemAsync(storageKey);
        return true;
      });
    },
  };
}

type ResolveRewardGrantCommandStoreDeps = {
  environment: string;
  platformOS: string;
  loadSecureStore: () => Promise<
    SecureStoreLike & { isAvailableAsync?: () => Promise<boolean> }
  >;
};

export async function resolveRewardGrantCommandStore(
  deps: ResolveRewardGrantCommandStoreDeps,
): Promise<RewardGrantCommandStore> {
  if (deps.platformOS === "web") {
    throw new RewardGrantCommandStoreUnavailableError("running on web");
  }

  let secureStore: Awaited<ReturnType<typeof deps.loadSecureStore>>;
  try {
    secureStore = await deps.loadSecureStore();
    if (
      typeof secureStore.isAvailableAsync !== "function" ||
      !(await secureStore.isAvailableAsync())
    ) {
      throw new Error("device reports unavailable");
    }
  } catch {
    throw new RewardGrantCommandStoreUnavailableError(
      "device reports unavailable",
    );
  }
  return createSecureRewardGrantCommandStore(secureStore, {
    environment: deps.environment,
  });
}

const sharedStores = new Map<string, Promise<RewardGrantCommandStore>>();

function getSharedRewardGrantCommandStore(
  environmentRaw: string,
): Promise<RewardGrantCommandStore> {
  const environment = canonicalRewardGrantEnvironment(environmentRaw);
  const existing = sharedStores.get(environment);
  if (existing) return existing;
  const pending = resolveRewardGrantCommandStore({
    environment,
    platformOS: Platform.OS,
    loadSecureStore: () => import("expo-secure-store"),
  });
  sharedStores.set(environment, pending);
  void pending.catch(() => {
    // Availability can recover after an unlock or transient native-module
    // failure. Permit a later explicit retry, but never downgrade storage.
    if (sharedStores.get(environment) === pending) {
      sharedStores.delete(environment);
    }
  });
  return pending;
}

export async function stageNativeRewardGrantCommand(
  environment: string,
  ownerId: string,
  grant: ValueGrant,
): Promise<DurableRewardGrantCommand> {
  return (await getSharedRewardGrantCommandStore(environment)).stage(
    ownerId,
    grant,
  );
}

export async function loadNativeRewardGrantCommand(
  environment: string,
  ownerId: string,
): Promise<DurableRewardGrantCommand | null> {
  return (await getSharedRewardGrantCommandStore(environment)).load(ownerId);
}

export async function confirmNativeRewardGrantCommand(
  command: PendingRewardGrantCommand,
  receipt: RewardGrantReceipt,
): Promise<ConfirmedRewardGrantCommand> {
  return (
    await getSharedRewardGrantCommandStore(command.environment)
  ).confirmIfMatches(command, receipt);
}

export async function discardNativeRewardGrantCommand(
  command: PendingRewardGrantCommand,
): Promise<boolean> {
  return (
    await getSharedRewardGrantCommandStore(command.environment)
  ).discardPendingIfMatches(command);
}

export async function acknowledgeNativeRewardGrantCommand(
  command: ConfirmedRewardGrantCommand,
): Promise<boolean> {
  return (
    await getSharedRewardGrantCommandStore(command.environment)
  ).acknowledgeConfirmedIfMatches(command);
}
