export type RewardGrantPayload = {
  reward_type: string;
  reward_amount: number;
  reward_currency: string;
  user: string;
};

export type StagedRewardGrantCommand = Readonly<{
  intent: string;
  key: string;
}>;

export type RewardGrantServerReceipt = Readonly<{
  confirmedAt: string;
  conversionId?: string;
  providerConversionId?: string;
  conversionStatus?: string;
}>;

export type PendingRewardGrantCommand = StagedRewardGrantCommand &
  Readonly<{
    ownerId: string;
    status: "pending";
  }>;

export type ConfirmedRewardGrantCommand = StagedRewardGrantCommand &
  Readonly<{
    ownerId: string;
    status: "confirmed";
    receipt: RewardGrantServerReceipt;
  }>;

export type DurableRewardGrantCommand =
  PendingRewardGrantCommand | ConfirmedRewardGrantCommand;

export type RewardCommandStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

export const REWARD_GRANT_COMMAND_STORAGE_KEY =
  "gogocash.admin.pendingRewardGrant.v1";
const REWARD_GRANT_LOCK_NAME = "gogocash.admin.rewardGrant.v1";

const REWARD_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]+$/;
const REWARD_IDEMPOTENCY_KEY_MAX_LENGTH = 128;
const REWARD_MEMBER_ID_PATTERN = /^[a-f0-9]{24}$/i;
const REWARD_RECEIPT_ID_MAX_LENGTH = 160;
const REWARD_RECEIPT_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;
const REWARD_RECEIPT_STATUS_MAX_LENGTH = 40;

export function isValidRewardMemberId(value: string): boolean {
  return REWARD_MEMBER_ID_PATTERN.test(value.trim());
}

function normalizedMemberId(value: string): string {
  const memberId = value.trim().toLowerCase();
  if (!isValidRewardMemberId(memberId)) {
    throw new Error("A valid 24-character member ID is required.");
  }
  return memberId;
}

export function normalizeRewardGrantIntent(
  payload: RewardGrantPayload,
): string {
  return JSON.stringify({
    version: 2,
    reward_type: payload.reward_type.trim(),
    reward_amount: Number(payload.reward_amount),
    reward_currency: payload.reward_currency.trim().toUpperCase(),
    user: normalizedMemberId(payload.user),
  });
}

export function isValidRewardIdempotencyKey(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= REWARD_IDEMPOTENCY_KEY_MAX_LENGTH &&
    REWARD_IDEMPOTENCY_KEY_PATTERN.test(value)
  );
}

export function createRewardIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto;
  let randomPart: string;
  if (typeof cryptoApi?.randomUUID === "function") {
    randomPart = cryptoApi.randomUUID();
  } else if (typeof cryptoApi?.getRandomValues === "function") {
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
    randomPart = Array.from(bytes, (value) =>
      value.toString(16).padStart(2, "0"),
    ).join("");
  } else {
    // A money command must never fall back to timestamp + Math.random: a key
    // collision would make one legitimate grant look like a retry of another.
    // Supported browsers and React Native runtimes provide Web Crypto; an
    // unsupported runtime fails before transport instead of weakening identity.
    throw new Error("Secure randomness is unavailable for this reward grant.");
  }
  return `admin-reward:${randomPart}`;
}

export function stageRewardGrantCommand(
  current: StagedRewardGrantCommand | null,
  payload: RewardGrantPayload,
  createKey: () => string = createRewardIdempotencyKey,
): StagedRewardGrantCommand {
  const intent = normalizeRewardGrantIntent(payload);
  if (current?.intent === intent) return current;

  const key = createKey();
  if (!isValidRewardIdempotencyKey(key)) {
    throw new Error(
      "Could not create a valid Idempotency-Key for this reward.",
    );
  }
  return { intent, key };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedReceiptValue(
  value: unknown,
  maxLength: number,
): string | undefined {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return undefined;
    value = String(value);
  }
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  if (
    !normalized ||
    normalized.length > maxLength ||
    !REWARD_RECEIPT_ID_PATTERN.test(normalized)
  ) {
    return undefined;
  }
  return normalized;
}

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = new Date(value);
  return (
    !Number.isNaN(timestamp.getTime()) && timestamp.toISOString() === value
  );
}

function parseRewardGrantReceipt(value: unknown): RewardGrantServerReceipt {
  if (!isRecord(value) || !isIsoTimestamp(value.confirmedAt)) {
    throw new Error("invalid confirmed reward receipt");
  }
  const conversionId = boundedReceiptValue(
    value.conversionId,
    REWARD_RECEIPT_ID_MAX_LENGTH,
  );
  const providerConversionId = boundedReceiptValue(
    value.providerConversionId,
    REWARD_RECEIPT_ID_MAX_LENGTH,
  );
  const conversionStatus = boundedReceiptValue(
    value.conversionStatus,
    REWARD_RECEIPT_STATUS_MAX_LENGTH,
  );
  if (
    !conversionId ||
    !providerConversionId ||
    conversionStatus !== "approved"
  ) {
    throw new Error("incomplete confirmed reward receipt");
  }
  return {
    confirmedAt: value.confirmedAt,
    conversionId,
    providerConversionId,
    conversionStatus,
  };
}

export function readDurableRewardGrantCommand(
  storage: RewardCommandStorage,
): DurableRewardGrantCommand | null {
  try {
    const raw = storage.getItem(REWARD_GRANT_COMMAND_STORAGE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof value.ownerId !== "string" ||
      !value.ownerId.trim() ||
      typeof value.intent !== "string" ||
      !value.intent ||
      typeof value.key !== "string" ||
      !isValidRewardIdempotencyKey(value.key)
    ) {
      throw new Error("invalid pending reward command");
    }
    const base = {
      ownerId: value.ownerId.trim(),
      intent: value.intent,
      key: value.key,
    };
    // Records written before the durable receipt state existed are pending.
    // Treating them as confirmed would risk hiding a command whose response
    // was actually lost.
    if (value.status === undefined || value.status === "pending") {
      return { ...base, status: "pending" };
    }
    if (value.status === "confirmed") {
      parseNormalizedRewardGrantIntent(value.intent);
      return {
        ...base,
        status: "confirmed",
        receipt: parseRewardGrantReceipt(value.receipt),
      };
    }
    throw new Error("invalid reward command status");
  } catch {
    throw new Error(
      "The saved reward command could not be verified. Reconcile it before granting another reward.",
    );
  }
}

export function stageDurableRewardGrantCommand(
  storage: RewardCommandStorage,
  ownerIdRaw: string,
  payload: RewardGrantPayload,
  createKey: () => string = createRewardIdempotencyKey,
): DurableRewardGrantCommand {
  const ownerId = ownerIdRaw.trim();
  if (!ownerId) throw new Error("The signed-in admin identity is missing.");
  const intent = normalizeRewardGrantIntent(payload);
  const pending = readDurableRewardGrantCommand(storage);
  if (pending) {
    if (pending.ownerId !== ownerId) {
      throw new Error(
        "Another admin has a saved reward command in this browser. Reconcile it under that account first.",
      );
    }
    if (pending.intent === intent) return pending;
    if (pending.status === "pending") {
      throw new Error(
        "An earlier reward has an unresolved outcome. Retry that exact reward before starting a different one.",
      );
    }
    // Submitting a reviewed, different normalized intent is the explicit
    // new-intent transition. It replaces the acknowledged-by-action receipt
    // with a fresh pending command, while an identical confirmed intent can
    // never become sendable again by accident.
  }

  const staged = stageRewardGrantCommand(null, payload, createKey);
  const durable: PendingRewardGrantCommand = {
    ...staged,
    ownerId,
    status: "pending",
  };
  storage.setItem(REWARD_GRANT_COMMAND_STORAGE_KEY, JSON.stringify(durable));
  return durable;
}

function sameRewardCommand(
  left: DurableRewardGrantCommand,
  right: DurableRewardGrantCommand,
): boolean {
  return (
    left.ownerId === right.ownerId &&
    left.intent === right.intent &&
    left.key === right.key
  );
}

type NormalizedRewardGrantIntent = {
  reward_type: string;
  reward_amount: number;
  reward_currency: string;
  user: string;
};

function parseNormalizedRewardGrantIntent(
  intent: string,
): NormalizedRewardGrantIntent {
  let value: unknown;
  try {
    value = JSON.parse(intent);
  } catch {
    throw new Error("invalid normalized reward intent");
  }
  if (
    !isRecord(value) ||
    value.version !== 2 ||
    typeof value.reward_type !== "string" ||
    !value.reward_type ||
    typeof value.reward_amount !== "number" ||
    !Number.isFinite(value.reward_amount) ||
    typeof value.reward_currency !== "string" ||
    !value.reward_currency ||
    typeof value.user !== "string" ||
    !isValidRewardMemberId(value.user)
  ) {
    throw new Error("invalid normalized reward intent");
  }
  return {
    reward_type: value.reward_type,
    reward_amount: value.reward_amount,
    reward_currency: value.reward_currency,
    user: value.user,
  };
}

function buildRewardGrantReceipt(
  serverResponse: unknown,
  command: PendingRewardGrantCommand,
  now: Date,
): RewardGrantServerReceipt {
  if (!isRecord(serverResponse)) {
    throw new Error("invalid reward confirmation response");
  }
  const source = serverResponse;
  const expected = parseNormalizedRewardGrantIntent(command.intent);
  const conversionId = boundedReceiptValue(
    source._id,
    REWARD_RECEIPT_ID_MAX_LENGTH,
  );
  const providerConversionId = boundedReceiptValue(
    source.provider_conversion_id,
    REWARD_RECEIPT_ID_MAX_LENGTH,
  );
  const conversionStatus = boundedReceiptValue(
    source.conversion_status,
    REWARD_RECEIPT_STATUS_MAX_LENGTH,
  );
  if (
    source.reward_idempotency_key !== command.key ||
    source.reward_idempotency_actor_id !== command.ownerId ||
    conversionStatus !== "approved" ||
    source.quest_synthetic_reward !== true ||
    source.payout !== expected.reward_amount ||
    source.currency !== expected.reward_currency ||
    source.adv_sub1 !== expected.reward_type ||
    source.adv_sub2 !== expected.reward_type ||
    source.user_id !== expected.user ||
    !conversionId ||
    !providerConversionId
  ) {
    throw new Error(
      "The server response did not prove the staged reward command. Its outcome remains unresolved.",
    );
  }
  return {
    confirmedAt: now.toISOString(),
    ...(conversionId ? { conversionId } : {}),
    ...(providerConversionId ? { providerConversionId } : {}),
    ...(conversionStatus ? { conversionStatus } : {}),
  };
}

export function confirmDurableRewardGrantCommand(
  storage: RewardCommandStorage,
  command: PendingRewardGrantCommand,
  serverResponse: unknown,
  now: Date = new Date(),
): ConfirmedRewardGrantCommand {
  const saved = readDurableRewardGrantCommand(storage);
  if (!saved || !sameRewardCommand(saved, command)) {
    throw new Error(
      "The reward was confirmed by the server, but its local command no longer matches. Reconcile before continuing.",
    );
  }
  if (saved.status === "confirmed") return saved;

  const confirmed: ConfirmedRewardGrantCommand = {
    ...command,
    status: "confirmed",
    receipt: buildRewardGrantReceipt(serverResponse, command, now),
  };
  storage.setItem(REWARD_GRANT_COMMAND_STORAGE_KEY, JSON.stringify(confirmed));
  return confirmed;
}

export function acknowledgeDurableRewardGrantCommand(
  storage: RewardCommandStorage,
  command: ConfirmedRewardGrantCommand,
): void {
  const saved = readDurableRewardGrantCommand(storage);
  if (saved?.status === "confirmed" && sameRewardCommand(saved, command)) {
    storage.removeItem(REWARD_GRANT_COMMAND_STORAGE_KEY);
  }
}

export function discardPendingDurableRewardGrantCommand(
  storage: RewardCommandStorage,
  command: PendingRewardGrantCommand,
): boolean {
  const saved = readDurableRewardGrantCommand(storage);
  if (saved?.status !== "pending" || !sameRewardCommand(saved, command)) {
    return false;
  }
  storage.removeItem(REWARD_GRANT_COMMAND_STORAGE_KEY);
  return true;
}

/** @deprecated Use acknowledgeDurableRewardGrantCommand for explicit UI intent. */
export const clearDurableRewardGrantCommand =
  acknowledgeDurableRewardGrantCommand;

/** Serialize staging + send across browser tabs that share the refresh cookie. */
export async function withRewardGrantCommandLock<T>(
  task: () => Promise<T>,
): Promise<T> {
  const locks = globalThis.navigator?.locks;
  if (!locks?.request) {
    throw new Error(
      "This browser cannot safely serialize reward grants across tabs. Use a supported browser before retrying.",
    );
  }
  return locks.request(REWARD_GRANT_LOCK_NAME, { mode: "exclusive" }, task);
}
