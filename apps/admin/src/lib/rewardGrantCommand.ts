import { ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_OFF_CODE } from "@gogocash/contracts";

export const REWARD_KINDS = ["prize", "giveaway", "compensation"] as const;
export type RewardKind = (typeof REWARD_KINDS)[number];

export type RewardGrantPayload = {
  reward_type: string;
  reward_amount: number;
  reward_currency: string;
  user: string;
  /**
   * #3483: the one reward record. The API reads these three only while its
   * Create Reward switch is on; with it off the grant is a conversion and
   * `reward_type` (the reason) is its name.
   */
  reward_kind?: RewardKind;
  reason?: string;
  reference?: string;
  /** #4179: true only on a compensation that is not for an order. */
  not_for_order?: boolean;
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
  /** #3483: set when the API wrote the reward record (switch on). */
  adjustmentId?: string;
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
  const base = {
    reward_type: payload.reward_type.trim(),
    reward_amount: Number(payload.reward_amount),
    reward_currency: payload.reward_currency.trim().toUpperCase(),
    user: normalizedMemberId(payload.user),
  };
  if (!payload.reward_kind) {
    return JSON.stringify({ version: 2, ...base });
  }
  // #3483: type, reason and reference are part of what was reviewed, so a
  // change to any of them is a new command with a new key. #4179: the mark
  // is part of that effect too, and is written only when true so an unmarked
  // intent stays byte-identical.
  return JSON.stringify({
    version: 3,
    ...base,
    reward_kind: payload.reward_kind,
    reason: (payload.reason ?? "").trim(),
    reference: (payload.reference ?? "").trim(),
    ...(payload.not_for_order === true ? { not_for_order: true } : {}),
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
  // #3483: a receipt for the reward record carries only its id.
  if (value.adjustmentId !== undefined) {
    const adjustmentId = boundedReceiptValue(
      value.adjustmentId,
      REWARD_RECEIPT_ID_MAX_LENGTH,
    );
    if (!adjustmentId) throw new Error("incomplete confirmed reward receipt");
    return { confirmedAt: value.confirmedAt, adjustmentId };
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
  /** Present on version 3 intents (#3483). */
  reward_kind?: RewardKind;
  reason?: string;
  reference?: string;
  /** Present only when the reviewed grant was marked not for an order. */
  not_for_order?: true;
};

function isRewardKind(value: unknown): value is RewardKind {
  return (
    typeof value === "string" &&
    (REWARD_KINDS as readonly string[]).includes(value)
  );
}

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
    isRecord(value) &&
    value.version === 3 &&
    (!isRewardKind(value.reward_kind) ||
      typeof value.reason !== "string" ||
      typeof value.reference !== "string" ||
      (value.not_for_order !== undefined &&
        typeof value.not_for_order !== "boolean"))
  ) {
    throw new Error("invalid normalized reward intent");
  }
  if (
    !isRecord(value) ||
    (value.version !== 2 && value.version !== 3) ||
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
    ...(value.version === 3
      ? {
          reward_kind: value.reward_kind as RewardKind,
          reason: value.reason as string,
          reference: value.reference as string,
          ...(value.not_for_order === true
            ? { not_for_order: true as const }
            : {}),
        }
      : {}),
  };
}

/**
 * #3483: with the API's reward-record switch on, the grant answers with the
 * `walletadjustments` record. Every reviewed field must come back unchanged,
 * or the outcome stays unresolved and the key is kept for a retry.
 */
function buildRewardRecordReceipt(
  source: Record<string, unknown>,
  command: PendingRewardGrantCommand,
  expected: NormalizedRewardGrantIntent,
  now: Date,
): RewardGrantServerReceipt {
  const adjustmentId = boundedReceiptValue(
    source._id,
    REWARD_RECEIPT_ID_MAX_LENGTH,
  );
  const reference =
    typeof source.reference === "string" ? source.reference : "";
  if (
    !expected.reward_kind ||
    source.idempotency_key !== command.key ||
    source.admin_id !== command.ownerId ||
    source.type !== "credit" ||
    source.amount !== expected.reward_amount ||
    source.currency !== expected.reward_currency ||
    source.user_id !== expected.user ||
    source.reward_kind !== expected.reward_kind ||
    source.reason !== expected.reason ||
    reference !== (expected.reference ?? "") ||
    (source.not_for_order === true) !== (expected.not_for_order === true) ||
    !adjustmentId
  ) {
    throw new Error(
      "The server response did not prove the staged reward command. Its outcome remains unresolved.",
    );
  }
  return { confirmedAt: now.toISOString(), adjustmentId };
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
  if (source.record === "wallet_adjustment") {
    return buildRewardRecordReceipt(source, command, expected, now);
  }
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

const DEFINITE_PRE_WRITE_CONFLICT_CODES = new Set([
  "ADMIN_ACTOR_PRECONDITION_FAILED",
  "ADMIN_SESSION_IDENTITY_CHANGED",
]);

/**
 * The classic Create Reward rule: a refusal the route gave before it wrote
 * anything, so the pending command may be released. Moved here unchanged
 * from `components/reward/CreateRewardForm.tsx` so the redesigned Rewards
 * page (#4373) builds on it instead of a copy.
 */
export function isDefiniteRewardGrantRefusal(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const failure = error as { status?: unknown; code?: unknown };
  if (
    typeof failure.status === "number" &&
    [400, 401, 403, 404, 422].includes(failure.status)
  ) {
    return true;
  }
  return (
    failure.status === 409 &&
    typeof failure.code === "string" &&
    DEFINITE_PRE_WRITE_CONFLICT_CODES.has(failure.code)
  );
}

/**
 * The only statuses a retry releases its key on: a 400 or a 422 refuses the
 * same body the first send carried, so that send cannot have paid either.
 * Every other refusal keeps the key, new ones included (#5410). 401, a 403
 * without a code, 404 and 409 can answer before the route reads the key, so
 * they say nothing about the send that went first. A coded 403 (a frozen
 * wallet, a closed account) depends on the member's state, which can change
 * while an earlier send of the same key is still running on the server.
 * Keeping never pays twice: a key that held nothing pays once on the next
 * send, and one an earlier send paid replays. A refusal that stays (a closed
 * account) leaves the reward waiting in that browser until a server-side
 * release exists (#5383).
 */
const RETRY_RELEASES: readonly number[] = [400, 422];

/**
 * Whether a refused send releases its key (#4373 fix round, built on the
 * classic Create Reward rule, `isDefiniteRewardGrantRefusal`):
 * - a first send, whose key this press staged, follows the classic rule,
 *   plus 409 MEMBER_ACCOUNT_MERGED: the reward record path refuses a merge
 *   before it reads the key, so a key never sent before cannot have paid;
 * - a retry of a key already sent is released only on a 400 or a 422, which
 *   refuse the same body the first send carried; every other refusal keeps
 *   it (#5410).
 * - 503 COMPENSATION_NOT_FOR_ORDER_OFF is the one exception (#4179). The
 *   route answers it after the replay and spent-key checks, and it writes
 *   nothing, on a first send and on a retry. Releasing the key is safe. Any
 *   other 503, and a timeout, still keeps the key.
 */
export function isCompensationNotForOrderOff(error: unknown): boolean {
  const failure = (error && typeof error === "object" ? error : {}) as {
    status?: unknown;
    code?: unknown;
  };
  return (
    failure.status === 503 &&
    failure.code === ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_OFF_CODE
  );
}

export function rewardKeyReleased(error: unknown, retry: boolean): boolean {
  const failure = (error && typeof error === "object" ? error : {}) as {
    status?: unknown;
    code?: unknown;
  };
  if (isCompensationNotForOrderOff(error)) return true;
  if (!retry) {
    return (
      isDefiniteRewardGrantRefusal(error) ||
      (failure.status === 409 && failure.code === "MEMBER_ACCOUNT_MERGED")
    );
  }
  if (!isDefiniteRewardGrantRefusal(error)) return false;
  return RETRY_RELEASES.includes(Number(failure.status));
}
