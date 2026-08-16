import { Logger } from '@nestjs/common';
import {
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';

// Package specifier, NOT a relative path: a deep relative import compiles into
// dist/ as a path that does not exist in the runtime image, and this module is
// on the app.module -> withdraw.module import chain, so it crashes the process
// at boot. Matches resolve-withdraw-fee.ts and withdraw-gate.ts.
import {
  evaluatePayoutAccountName,
  evaluatePayoutAccountNumber,
  evaluatePayoutBankCode,
  evaluatePayoutBankName,
  type PayoutIdentifierResult,
} from '@gogocash/contracts';

const payoutValidationLogger = new Logger('WithdrawPayoutValidation');

/**
 * Rollout gate for payout identifier validation.
 *
 * OPT-IN, deliberately inverted from the kill-switch idiom elsewhere in this
 * repo. `CRON_ENABLED` and friends default ENABLED because the worse failure
 * is silently pausing work. Here the worse failure is silently REJECTING a
 * legitimate withdrawal — a support ticket and a trust event on a money path —
 * so this defaults to shadow and only the literal string 'enforce' rejects.
 *
 * Shadow mode evaluates every rule and logs what it WOULD have rejected, so
 * the real false-reject rate is measurable before anyone is blocked.
 */
export function isPayoutValidationEnforced(
  raw: string | undefined = process.env.WITHDRAW_PAYOUT_VALIDATION,
): boolean {
  return raw?.trim().toLowerCase() === 'enforce';
}

/** Modes this gate recognizes; anything else falls back to shadow. */
const KNOWN_PAYOUT_VALIDATION_MODES = ['enforce', 'shadow'];

/**
 * Boot-time audit line for the payout validation gate.
 *
 * WHY: every other boot-time ownership decision announces itself
 * (`describeSchedulerOwnership`), but this one did not — so the only way to
 * learn whether a money-path gate was armed was to read the Railway variable,
 * and a rollback left no trace in the logs at all.
 *
 * `config` classifies the raw value rather than echoing it, because an
 * unrecognized setting is the failure worth seeing: `enfroce` silently
 * evaluates to shadow, so an operator who believes they enforced has no signal
 * that they did not. `unset` and `empty` are kept distinct — a Railway
 * reference variable that fails to resolve yields an empty string, not an
 * absent key, which is a different mistake with the same symptom.
 */
export function describePayoutValidationMode(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const raw = env.WITHDRAW_PAYOUT_VALIDATION;
  // `raw ?? ''`, never bare `raw`: passing undefined would trigger the default
  // parameter and read ambient process.env, so an injected env would stop being
  // authoritative and this line could report a mode the caller never set.
  const mode = isPayoutValidationEnforced(raw ?? '') ? 'enforce' : 'shadow';
  const normalized = raw?.trim().toLowerCase();
  const config =
    normalized === undefined
      ? 'unset'
      : normalized === ''
        ? 'empty'
        : KNOWN_PAYOUT_VALIDATION_MODES.includes(normalized)
          ? 'known'
          : 'unrecognized';
  return `payout-validation mode=${mode} config=${config}`;
}

/**
 * Record a would-be rejection.
 *
 * NEVER logs the offending value. Bank account numbers and citizen IDs are
 * exactly the member data PDPA covers, and the ops-alert catalog already
 * forbids member PII in operational payloads — the same discipline applies to
 * a validation log that will run on every withdrawal.
 */
function reportShadowRejection(
  result: PayoutIdentifierResult,
  dtoName: string,
): void {
  if (result.ok === true) return;
  payoutValidationLogger.log({
    count: 1,
    dto: dtoName,
    event: 'withdraw_payout_identifier_rejected',
    field: result.field,
    reason: result.reason,
  });
}

/** Failure message, or `undefined` when the value passed. */
function failureMessage(result: PayoutIdentifierResult): string | undefined {
  return result.ok === true ? undefined : result.message;
}

type Evaluator = (
  value: string,
  args: ValidationArguments,
) => PayoutIdentifierResult;

/**
 * Build a class-validator decorator from a shared pure rule.
 *
 * Absent/undefined values pass: both payout DTOs are deliberately partial
 * (different rails populate different subsets; PATCH sends only what changed),
 * so requiredness stays with the existing `@IsString()` / `@IsOptional()`
 * decorators rather than being duplicated here.
 */
function buildPayoutValidator(
  name: string,
  evaluate: Evaluator,
  options?: ValidationOptions,
) {
  return function (target: object, propertyName: string): void {
    registerDecorator({
      name,
      target: target.constructor,
      propertyName,
      options,
      validator: {
        validate(value: unknown, args: ValidationArguments): boolean {
          if (value === undefined || value === null) return true;
          if (typeof value !== 'string') return true; // @IsString owns that
          const result = evaluate(value, args);
          if (result.ok === true) return true;
          if (!isPayoutValidationEnforced()) {
            reportShadowRejection(result, args.targetName);
            return true;
          }
          return false;
        },
        defaultMessage(args: ValidationArguments): string {
          const fallback = `${args.property} is invalid.`;
          const value = args.value;
          if (typeof value !== 'string') return fallback;
          return failureMessage(evaluate(value, args)) ?? fallback;
        },
      },
    });
  };
}

export function IsPayoutAccountName(options?: ValidationOptions) {
  return buildPayoutValidator(
    'isPayoutAccountName',
    (value) => evaluatePayoutAccountName(value),
    options,
  );
}

export function IsPayoutBankName(options?: ValidationOptions) {
  return buildPayoutValidator(
    'isPayoutBankName',
    (value) => evaluatePayoutBankName(value),
    options,
  );
}

export function IsPayoutBankCode(options?: ValidationOptions) {
  return buildPayoutValidator(
    'isPayoutBankCode',
    (value) => evaluatePayoutBankCode(value),
    options,
  );
}

/**
 * Cross-field: the account-number rule branches on `bank_name`, which is the
 * ONLY PromptPay discriminator that exists on the wire. `bankNameProperty`
 * differs per DTO, so it is passed in rather than assumed.
 */
export function IsPayoutAccountNumber(
  bankNameProperty: string,
  options?: ValidationOptions,
) {
  return buildPayoutValidator(
    'isPayoutAccountNumber',
    (value, args) => {
      const bankName = (args.object as Record<string, unknown>)[
        bankNameProperty
      ];
      return evaluatePayoutAccountNumber(
        value,
        typeof bankName === 'string' ? bankName : undefined,
      );
    },
    options,
  );
}
