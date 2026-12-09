/**
 * Payout destination identifier rules (bank account, PromptPay, bank code).
 *
 * WHY THIS EXISTS: these rules previously lived ONLY in the React Native money
 * screen. The API accepted `account_name` / `bank_name` / `account_number` as
 * bare `@IsOptional() @IsString()`, and `CreateWithdrawMethod` (POST/PATCH
 * /withdraw/methods) applied no length bound at all — so anything posted
 * directly to the API bypassed every rule, and a multi-megabyte `bank_name`
 * was persistable on the record an admin reads when sending real money.
 *
 * Shared here as pure functions so the RN app, the admin, and the Nest API
 * enforce ONE definition — the same shape already used by
 * `mycashback-withdraw-gate.ts` and `market-withdraw.ts`, both of which the
 * API imports at runtime today.
 *
 * DELIBERATELY NOT ENFORCED HERE (each would reject live production traffic):
 * - No bank allowlist. `bank_name` is free text in the client (a TextInput,
 *   not a picker) and `resolveBankCode` returns "000" for every bank except
 *   Kasikorn and Bangkok Bank, so an @IsIn would 400 every SCB/KTB payout.
 * - No citizen-ID mod-11 checksum. 13-digit PromptPay ids also cover tax and
 *   corporate registrations; a checksum turns a shape check into a correctness
 *   check with a real false-reject tail on a money path.
 * - No 15-digit e-wallet issuer-prefix check. That table is not in this repo
 *   and guessing it rejects real wallets.
 */

/** Longest value the withdraw service already tolerates (requireTrimmedString). */
export const PAYOUT_TEXT_MAX_LENGTH = 160;
export const PAYOUT_ACCOUNT_NUMBER_MIN_DIGITS = 4;
export const PAYOUT_ACCOUNT_NUMBER_MAX_DIGITS = 20;
export const PAYOUT_BANK_CODE_MAX_LENGTH = 8;
const PAYOUT_BANK_CODE_PATTERN = new RegExp(
  `^[A-Za-z0-9]{1,${PAYOUT_BANK_CODE_MAX_LENGTH}}$`,
);

export type PayoutIdentifierField =
  "account_name" | "bank_name" | "account_number" | "bank_code";

export type PayoutIdentifierReason =
  | "empty"
  | "too_long"
  | "control_char"
  | "not_digits"
  | "account_number_length"
  | "promptpay_length"
  | "bank_code_shape";

export type PayoutIdentifierResult =
  | { ok: true }
  | {
      ok: false;
      field: PayoutIdentifierField;
      reason: PayoutIdentifierReason;
      message: string;
    };

/** C0/C1 control characters, including newline and tab. */
// eslint-disable-next-line no-control-regex -- matching control characters is this pattern's job
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/;

/**
 * The ONLY live PromptPay discriminator on the wire.
 *
 * `submitBankTransfer` never sends a `method` field and the service hardcodes
 * `method: 'bank_transfer'`, so conditioning on `method` would validate
 * nothing for the entire installed base. The client mints the literal
 * "PromptPay (Phone)" / "PromptPay (Citizen ID)" into `bank_name`, and
 * `inferPayoutMethodType` reads it back the same way.
 */
export function isPromptPayBankName(bankName: string | undefined): boolean {
  return (bankName ?? "").toLowerCase().includes("promptpay");
}

/** Strip the separators a human types; keep everything else so it can fail. */
export function normalizePayoutDigits(raw: string): string {
  return raw.replace(/[\s-]/g, "");
}

function digitsOnly(raw: string): string {
  return raw.replace(/\D/g, "");
}

/**
 * A Thai mobile in canonical 10-digit form.
 *
 * The account-setup flow already emits the 9-digit no-leading-zero shape, so
 * this normalizes rather than rejects it — otherwise the two client flows
 * would disagree about the same phone number.
 */
export function canonicalThaiMobile(raw: string): string {
  const digits = digitsOnly(raw);
  if (digits.length === 9 && !digits.startsWith("0")) return `0${digits}`;
  return digits;
}

function isThaiMobile(digits: string): boolean {
  if (digits.length === 10 && digits.startsWith("0")) return true;
  return digits.length === 9 && !digits.startsWith("0");
}

/** 10-digit mobile, 13-digit citizen/tax id, or 15-digit e-wallet id. */
export function isPromptPayIdentifier(raw: string): boolean {
  const digits = normalizePayoutDigits(raw);
  if (!/^\d+$/.test(digits)) return false;
  return isThaiMobile(digits) || digits.length === 13 || digits.length === 15;
}

function checkText(
  value: string,
  field: PayoutIdentifierField,
  label: string,
): PayoutIdentifierResult {
  const trimmed = value.trim();
  if (!trimmed) {
    return {
      ok: false,
      field,
      reason: "empty",
      message: `${label} is required.`,
    };
  }
  if (CONTROL_CHARS.test(trimmed)) {
    return {
      ok: false,
      field,
      reason: "control_char",
      message: `${label} contains characters that are not allowed.`,
    };
  }
  if (trimmed.length > PAYOUT_TEXT_MAX_LENGTH) {
    return {
      ok: false,
      field,
      reason: "too_long",
      message: `${label} must be ${PAYOUT_TEXT_MAX_LENGTH} characters or fewer.`,
    };
  }
  return { ok: true };
}

export function evaluatePayoutAccountName(
  value: string,
): PayoutIdentifierResult {
  return checkText(value, "account_name", "Account name");
}

/**
 * Bank and PromptPay store owner names as `Thai | English` in the single
 * `account_name` column. Admin copy must split that string — a joined value
 * cannot be pasted into a mobile-banking beneficiary field.
 */
export const BILINGUAL_ACCOUNT_NAME_SEPARATOR = " | ";

export function formatBilingualAccountName(
  thaiName: string,
  englishName: string,
): string {
  const thai = thaiName.trim();
  const english = englishName.trim();
  if (!english) {
    return thai;
  }
  if (!thai) {
    return english;
  }
  return `${thai}${BILINGUAL_ACCOUNT_NAME_SEPARATOR}${english}`;
}

export function parseBilingualAccountName(accountName: string): {
  englishName: string;
  thaiName: string;
} {
  const index = accountName.indexOf(BILINGUAL_ACCOUNT_NAME_SEPARATOR);
  if (index === -1) {
    return { englishName: "", thaiName: accountName };
  }
  return {
    englishName: accountName.slice(
      index + BILINGUAL_ACCOUNT_NAME_SEPARATOR.length,
    ),
    thaiName: accountName.slice(0, index),
  };
}

export function evaluatePayoutBankName(value: string): PayoutIdentifierResult {
  return checkText(value, "bank_name", "Bank name");
}

/**
 * Shape only — never an allowlist. Accepts the real values in production
 * ("000" for most banks, "004", "002", "PP").
 */
export function evaluatePayoutBankCode(value: string): PayoutIdentifierResult {
  const trimmed = value.trim();
  if (!trimmed) {
    return {
      ok: false,
      field: "bank_code",
      reason: "empty",
      message: "Bank code is required.",
    };
  }
  if (!PAYOUT_BANK_CODE_PATTERN.test(trimmed)) {
    return {
      ok: false,
      field: "bank_code",
      reason: "bank_code_shape",
      message: "Bank code must be 1-8 letters or digits.",
    };
  }
  return { ok: true };
}

/**
 * The account number, branching on whether the destination is PromptPay —
 * which is decided by `bank_name`, the only discriminator that exists on the
 * wire today.
 */
export function evaluatePayoutAccountNumber(
  value: string,
  bankName: string | undefined,
): PayoutIdentifierResult {
  const raw = value.trim();
  if (!raw) {
    return {
      ok: false,
      field: "account_number",
      reason: "empty",
      message: "Account number is required.",
    };
  }

  const digits = normalizePayoutDigits(raw);
  if (!/^\d+$/.test(digits)) {
    return {
      ok: false,
      field: "account_number",
      reason: "not_digits",
      message: "Account number must contain digits only.",
    };
  }

  if (isPromptPayBankName(bankName)) {
    if (!isPromptPayIdentifier(digits)) {
      return {
        ok: false,
        field: "account_number",
        reason: "promptpay_length",
        message:
          "PromptPay ID must be a 10-digit mobile number, a 13-digit ID, or a 15-digit e-wallet ID.",
      };
    }
    return { ok: true };
  }

  if (
    digits.length < PAYOUT_ACCOUNT_NUMBER_MIN_DIGITS ||
    digits.length > PAYOUT_ACCOUNT_NUMBER_MAX_DIGITS
  ) {
    return {
      ok: false,
      field: "account_number",
      reason: "account_number_length",
      message: `Account number must be ${PAYOUT_ACCOUNT_NUMBER_MIN_DIGITS}-${PAYOUT_ACCOUNT_NUMBER_MAX_DIGITS} digits.`,
    };
  }

  return { ok: true };
}

export type PayoutIdentifierInput = {
  accountName?: string;
  bankName?: string;
  accountNumber?: string;
  bankCode?: string;
};

/**
 * Evaluate every SUPPLIED field. Absent fields are skipped, because both
 * payout DTOs are deliberately partial: `CreateWithdrawDto` is shared by rails
 * that populate different subsets, and `PATCH /withdraw/methods/:id` sends
 * only what changed. Requiredness stays where it already lives.
 */
export function evaluatePayoutIdentifier(
  input: PayoutIdentifierInput,
): PayoutIdentifierResult {
  if (input.accountName !== undefined) {
    const result = evaluatePayoutAccountName(input.accountName);
    if (!result.ok) return result;
  }
  if (input.bankName !== undefined) {
    const result = evaluatePayoutBankName(input.bankName);
    if (!result.ok) return result;
  }
  if (input.bankCode !== undefined) {
    const result = evaluatePayoutBankCode(input.bankCode);
    if (!result.ok) return result;
  }
  if (input.accountNumber !== undefined) {
    const result = evaluatePayoutAccountNumber(
      input.accountNumber,
      input.bankName,
    );
    if (!result.ok) return result;
  }
  return { ok: true };
}
