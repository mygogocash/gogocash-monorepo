import type Anthropic from '@anthropic-ai/sdk';

import type { AiFacts } from './support-ai-facts';
import type { SupportAiLookupsService } from './support-ai-lookups.service';
import type {
  AiClaimStatus,
  AiOrderFilter,
  AiOrderStatus,
} from './support-ai-member-view';

/**
 * The tools the inbox AI may call while it writes a draft. All read-only.
 * None takes a member id: the runner below is bound to the member linked to
 * the thread before the model sees anything, so a message cannot point a
 * lookup at another account.
 */

const nullableString = (description: string) => ({
  type: ['string', 'null'],
  description,
});

const NO_INPUT = {
  type: 'object' as const,
  properties: {},
  required: [],
  additionalProperties: false,
};

export const SUPPORT_AI_TOOLS: Anthropic.Tool[] = [
  {
    name: 'list_member_orders',
    description:
      "List tracked purchases of the member linked to this chat, newest purchase first, at most 20. Each row: shop, purchase day (Bangkok), currency, order value and member cashback (cut to 2 decimals), status (pending, approved, rejected), the rejection reason type when rejected, and the order id as its last 4 characters. Use it for 'my order isn't showing', 'still pending', 'why rejected'. An order missing here may not have reached GoGoCash yet: shops report orders some days after payment.",
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        shop: nullableString(
          'Shop name as the customer wrote it, e.g. Shopee, Lazada, TikTok Shop. null for all shops.',
        ),
        status: {
          type: ['string', 'null'],
          enum: ['pending', 'approved', 'rejected', null],
        },
        purchased_from: nullableString(
          'YYYY-MM-DD, Bangkok day. null for no lower bound.',
        ),
        purchased_to: nullableString(
          'YYYY-MM-DD, Bangkok day. null for no upper bound.',
        ),
      },
      required: ['shop', 'status', 'purchased_from', 'purchased_to'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_member_claims',
    description:
      'List missing-order claims the linked member filed, newest first, at most 20. Each row: shop, purchase day, submitted day, currency, order value, status (submitted, in_review, confirmed, rejected), resolved day, and the order id as its last 4 characters. Use it when the customer asks about a claim or form they already sent.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        status: {
          type: ['string', 'null'],
          enum: ['submitted', 'in_review', 'confirmed', 'rejected', null],
        },
      },
      required: ['status'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_member_withdrawals',
    description:
      "List the linked member's withdrawal requests, newest first, at most 10. Each row: request day (Bangkok), currency, amount asked, amount after fee, method, bank, the account as its last 4 digits, and status. Use it for 'where is my money', 'withdrawal not received'. If a row is paid but the customer says the money never arrived, hand the chat to a person.",
    strict: true,
    input_schema: NO_INPUT,
  },
  {
    name: 'get_current_facts',
    description:
      "Today's values for the numbers that change (withdraw-min, withdraw-fee, withdraw-time, missing-order-form, claim-window, referral-bonus, approval-time, and quest-prize only when confirmed for this month), each with the day it was confirmed and whether it is stale, plus the support hours and whether support is open now. Call it before quoting any of these numbers. A stale value goes in `recheck`.",
    strict: true,
    input_schema: NO_INPUT,
  },
  {
    name: 'list_known_issues',
    description:
      'App problems the team already knows about, each with the workaround to give the customer. Call it when a customer reports that something in the app does not work, before asking for screenshots.',
    strict: true,
    input_schema: NO_INPUT,
  },
];

export type ToolRunner = (name: string, input: unknown) => Promise<unknown>;

export class UnknownToolError extends Error {
  constructor(name: string) {
    super(`Unknown support AI tool: ${name}`);
  }
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
): T | null {
  return typeof value === 'string' &&
    (allowed as readonly string[]).includes(value)
    ? (value as T)
    : null;
}

/** Only a real YYYY-MM-DD passes; anything else is no bound. */
function day(value: unknown): string | null {
  const s = str(value);
  return s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

/**
 * Binds the tools to one member. `memberId` is null when the thread has no
 * linked member: member lookups then answer `{ linked: false }` and never
 * reach a service.
 */
export function bindSupportAiTools(deps: {
  memberId: string | null;
  lookups: Pick<SupportAiLookupsService, 'orders' | 'claims' | 'withdrawals'>;
  facts: () => AiFacts;
  knownIssues: () => unknown;
}): ToolRunner {
  const { memberId, lookups } = deps;
  return async (name, rawInput) => {
    const input = (
      rawInput && typeof rawInput === 'object' ? rawInput : {}
    ) as Record<string, unknown>;
    switch (name) {
      case 'get_current_facts':
        return deps.facts();
      case 'list_known_issues':
        return deps.knownIssues();
      case 'list_member_orders': {
        if (!memberId) return { linked: false };
        const filter: AiOrderFilter = {
          shop: str(input.shop),
          status: oneOf<AiOrderStatus>(input.status, [
            'pending',
            'approved',
            'rejected',
          ]),
          purchasedFrom: day(input.purchased_from),
          purchasedTo: day(input.purchased_to),
        };
        return { linked: true, rows: await lookups.orders(memberId, filter) };
      }
      case 'list_member_claims': {
        if (!memberId) return { linked: false };
        const status = oneOf<AiClaimStatus>(input.status, [
          'submitted',
          'in_review',
          'confirmed',
          'rejected',
        ]);
        return { linked: true, rows: await lookups.claims(memberId, status) };
      }
      case 'list_member_withdrawals':
        if (!memberId) return { linked: false };
        return { linked: true, rows: await lookups.withdrawals(memberId) };
      default:
        throw new UnknownToolError(name);
    }
  };
}
