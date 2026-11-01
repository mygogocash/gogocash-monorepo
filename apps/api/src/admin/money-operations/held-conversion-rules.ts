/**
 * #4955 — admin-visible rules for the two SEC-9 holds that still need a
 * manual partner check before release. Auto-release stays off until the
 * founder writes the rule on #4955 and security review agrees.
 */

export const HELD_CONVERSION_SEC9_REASONS = [
  'predates_mint',
  'unconfirmed_first_approval',
] as const;

export type HeldConversionSec9Reason =
  (typeof HELD_CONVERSION_SEC9_REASONS)[number];

export type HeldConversionReleasePolicy =
  'manual_partner_check' | 'authoritative_pull' | 'auto_rule';

export type HeldConversionRule = {
  flag_reason: HeldConversionSec9Reason;
  title: string;
  release_policy: HeldConversionReleasePolicy;
  summary: string;
  /** Always false until Phase 2b kill switch + founder rule. */
  auto_enabled: boolean;
};

export const HELD_CONVERSION_RULES: readonly HeldConversionRule[] = [
  {
    flag_reason: 'predates_mint',
    title: "Order dated before the member's first link",
    release_policy: 'manual_partner_check',
    summary:
      'No automatic rule decides this hold yet. Check the order with the partner before releasing. Involve authoritative pull may release it when the partner re-confirms.',
    auto_enabled: false,
  },
  {
    flag_reason: 'unconfirmed_first_approval',
    title: 'Approved on first sight, not yet confirmed',
    release_policy: 'manual_partner_check',
    summary:
      'No automatic rule decides this hold yet. Check the order with the partner before releasing. Involve authoritative pull may release it when the partner re-confirms.',
    auto_enabled: false,
  },
] as const;

export function heldConversionRuleFor(
  flagReason: unknown,
): HeldConversionRule | null {
  if (typeof flagReason !== 'string') return null;
  return (
    HELD_CONVERSION_RULES.find((rule) => rule.flag_reason === flagReason) ??
    null
  );
}
