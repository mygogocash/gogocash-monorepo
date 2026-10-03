import { webWithdrawMethodPage } from "@mobile/design/webDesignParity";
import {
  formatBilingualAccountName,
  normalizePayoutDigits,
  parseBilingualAccountName,
} from "@gogocash/contracts";
import { randomUUID as createNativeUuid } from "expo-crypto";

import type { WithdrawMethodRecord } from "./api";

export { formatBilingualAccountName, parseBilingualAccountName };

export type PayoutMethod = {
  id: string;
  type: "promptpay" | "bank" | "crypto";
  bankName: string;
  accountNo: string;
  accountName: string;
  isDefault: boolean;
  maskedAccount?: string;
};

export type PayoutMethodDraft = Omit<PayoutMethod, "id">;

export type PayoutAccountValidationReason =
  "digits_only" | "masked_value" | "unsafe_integer";

export class PayoutAccountValidationError extends Error {
  constructor(
    message: string,
    public readonly reason: PayoutAccountValidationReason,
  ) {
    super(message);
    this.name = "PayoutAccountValidationError";
  }
}

const FIXTURE_ACCOUNT_NUMBERS: Record<string, string> = {
  "mock-kbank-default": "1234567890",
  "mock-bangkok-bank": "9876543210",
};

export function maskAccountNumber(accountNo: string): string {
  const digits = accountNo.replace(/\D/g, "");
  if (digits.length <= 4) {
    return accountNo;
  }
  return `****${digits.slice(-4)}`;
}

export function inferPayoutMethodType(bankName: string): PayoutMethod["type"] {
  if (bankName.toLowerCase().includes("promptpay")) {
    return "promptpay";
  }
  if (bankName.toLowerCase().includes("crypto")) {
    return "crypto";
  }
  return "bank";
}

/**
 * The saved methods a member may see. A Solana dApp Store build offers no
 * crypto payout rail (#2998), so a saved crypto wallet is not listed there;
 * everywhere else the list comes back untouched. `dappStore` is required
 * (`isDappStoreBuild()`). Presentation only: the cache keeps every method.
 */
export function withoutCryptoPayoutMethods(
  methods: readonly PayoutMethod[],
  input: { dappStore: boolean },
): readonly PayoutMethod[] {
  return input.dappStore
    ? methods.filter((method) => method.type !== "crypto")
    : methods;
}

export function resolveBankCode(bankName: string): string {
  const normalized = bankName.trim().toLowerCase();
  if (normalized.includes("kasikorn")) {
    return "004";
  }
  if (normalized.includes("bangkok bank")) {
    return "002";
  }
  if (normalized.includes("promptpay")) {
    return "PP";
  }
  return "000";
}

/**
 * Normalize formatting that banks and password managers commonly paste while
 * preserving every other character for explicit validation. Silently deleting
 * letters would turn a typo into a different payout destination.
 *
 * Delegates to `@gogocash/contracts` so the client and the API agree on one
 * definition — the API now enforces the same rules on POST /withdraw,
 * /withdraw/bank-transfer, and POST/PATCH /withdraw/methods.
 */
export function normalizeDigitPayoutAccountInput(value: string): string {
  return normalizePayoutDigits(value);
}

export function isDigitPayoutAccountInput(value: string): boolean {
  return /^[0-9]+$/.test(normalizeDigitPayoutAccountInput(value));
}

export function parseAccountNumberForApi(accountNo: string | number): string {
  if (typeof accountNo === "string") {
    const trimmed = accountNo.trim();
    // Masked display values (****7890) must not be stripped into a wrong suffix.
    if (/[*xX•●]/.test(trimmed)) {
      throw new PayoutAccountValidationError(
        "Enter the full account number (digits only).",
        "masked_value",
      );
    }
    // Allow spaces / hyphens from paste or bank formatting; reject anything else.
    const digits = normalizeDigitPayoutAccountInput(trimmed);
    if (!digits || !/^[0-9]+$/.test(digits)) {
      throw new PayoutAccountValidationError(
        "Account number must contain digits only.",
        "digits_only",
      );
    }
    return digits;
  }

  if (
    !Number.isFinite(accountNo) ||
    !Number.isSafeInteger(accountNo) ||
    accountNo < 0
  ) {
    throw new PayoutAccountValidationError(
      "Account number must be a nonnegative safe integer.",
      "unsafe_integer",
    );
  }
  return String(accountNo);
}

/** Bank/PromptPay stay digits-only; crypto stores a full EVM address. */
export function parsePayoutAccountForApi(
  accountNo: string | number,
  type: PayoutMethod["type"],
): string {
  if (type === "crypto") {
    if (typeof accountNo !== "string") {
      throw new Error("Crypto payout requires an EVM address string.");
    }
    const trimmed = accountNo.trim();
    if (!/^0x[a-fA-F0-9]{40}$/.test(trimmed)) {
      throw new Error("Crypto payout requires a valid EVM address.");
    }
    return trimmed;
  }
  return parseAccountNumberForApi(accountNo);
}

/**
 * The declared parameter type is not a runtime guarantee — this is an API seam,
 * and the assertion that create and edit shared one response shape is exactly
 * what let `undefined` reach here and throw `TypeError: ... reading
 * 'account_no'` (#1189, #1192). Name the contract break instead.
 */
export function mapWithdrawMethodRecordToPayoutMethod(
  record: WithdrawMethodRecord,
): PayoutMethod {
  if (!record || typeof record !== "object") {
    throw new Error(
      "The payout method API returned an unexpected record shape.",
    );
  }
  const accountNo = parseAccountNumberForApi(record.account_no);
  return {
    id: record._id,
    type: inferPayoutMethodType(record.bank_name),
    bankName: record.bank_name,
    accountNo,
    accountName: record.account_name,
    isDefault: record.is_default ?? false,
    maskedAccount: maskAccountNumber(accountNo),
  };
}

export function buildFixturePayoutMethods(): PayoutMethod[] {
  return webWithdrawMethodPage.methods.map((method) => {
    const accountNo = FIXTURE_ACCOUNT_NUMBERS[method.id] ?? "0000000000";
    return {
      id: method.id,
      type: "bank" as const,
      bankName: method.bankName,
      accountNo,
      accountName: method.accountName,
      isDefault: method.isDefault,
      maskedAccount: method.maskedAccount,
    };
  });
}

/**
 * Hermes exposes no `crypto` global, so a bare `crypto.randomUUID()` throws
 * "Property 'crypto' doesn't exist" and crashes the payout-method save on
 * native. expo-crypto is the platform-backed source used elsewhere in the app;
 * the web global and a timestamp remain as fallbacks so an id is always minted.
 */
function createPayoutMethodId(): string {
  try {
    return createNativeUuid();
  } catch {
    return (
      globalThis.crypto?.randomUUID?.() ??
      `payout-${Date.now()}-${Math.floor(Math.random() * 1e9)}`
    );
  }
}

/**
 * `draft.id` is present on the backend create path, which maps the API
 * response and merges it back in with no `existingId`. Preferring it over a
 * freshly minted id keeps the cache addressable: a locally minted id is one
 * the API has never seen, so the next edit or delete of that method would
 * target a record that does not exist. Locally-owned methods (fixtures and
 * session-local MiniPay entries) carry no id and still get one minted.
 */
export function mergePayoutMethodSave(
  methods: readonly PayoutMethod[],
  draft: PayoutMethodDraft & { id?: string },
  existingId?: string,
): { methods: PayoutMethod[]; saved: PayoutMethod } {
  const saved: PayoutMethod = {
    ...draft,
    id: existingId ?? draft.id ?? createPayoutMethodId(),
    maskedAccount: draft.maskedAccount ?? maskAccountNumber(draft.accountNo),
  };

  const withoutExisting = existingId
    ? methods.filter((method) => method.id !== existingId)
    : methods;

  const normalized = saved.isDefault
    ? withoutExisting.map((method) => ({ ...method, isDefault: false }))
    : withoutExisting;

  return { methods: [...normalized, saved], saved };
}
