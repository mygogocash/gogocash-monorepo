import type Anthropic from '@anthropic-ai/sdk';

import { SUPPORT_AI_DEFAULT_MODEL } from './support-ai-provider';
import { SUPPORT_AI_TOOLS, type ToolRunner } from './support-ai-tools';

/**
 * Writes ONE draft reply for an inbox thread (stage 3, drafts first). Staff
 * see the draft and decide; nothing here sends a message.
 *
 * Every failure becomes a handoff with its reason, never a guessed reply:
 * the switch off, the monthly budget spent, a forced-handoff signal in the
 * customer's words, a lookup error, a refusal, too many tool rounds, an
 * answer that is not the agreed JSON, or an API error.
 *
 * Pure orchestration: the caller passes the Claude client (or a fake in
 * tests), the system blocks (instructions + knowledge, cached), the tool
 * runner already bound to the thread's member, and the budget.
 */

const MAX_TOOL_ROUNDS = 6;
const MAX_OUTPUT_TOKENS = 4000;
const MAX_BUBBLES = 5;

/** USD per million tokens for the draft model (cache write = 5-minute TTL). */
const PRICE_PER_MTOK = {
  input: 2,
  output: 10,
  cacheWrite: 2.5,
  cacheRead: 0.1,
} as const;

export const RECHECK_ITEMS = [
  'withdraw-min',
  'withdraw-fee',
  'withdraw-time',
  'missing-order-form',
  'quest-prize',
  'store-rates',
  'approval-time',
  'claim-window',
  'referral-bonus',
] as const;

export type SupportAiDraft = {
  decision: 'reply' | 'clarify' | 'handoff' | 'no_reply';
  bubbles: string[];
  sticker: boolean;
  handoff: {
    reason: string;
    priority: 'normal' | 'high';
    summary_for_staff: string;
  } | null;
  recheck: Array<(typeof RECHECK_ITEMS)[number]>;
  confidence: 'high' | 'medium' | 'low';
};

const DRAFT_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    decision: {
      type: 'string',
      enum: ['reply', 'clarify', 'handoff', 'no_reply'],
    },
    bubbles: { type: 'array', items: { type: 'string' } },
    sticker: { type: 'boolean' },
    handoff: {
      type: ['object', 'null'],
      properties: {
        reason: { type: 'string' },
        priority: { type: 'string', enum: ['normal', 'high'] },
        summary_for_staff: { type: 'string' },
      },
      required: ['reason', 'priority', 'summary_for_staff'],
      additionalProperties: false,
    },
    recheck: {
      type: 'array',
      items: { type: 'string', enum: [...RECHECK_ITEMS] },
    },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
  },
  required: [
    'decision',
    'bubbles',
    'sticker',
    'handoff',
    'recheck',
    'confidence',
  ],
  additionalProperties: false,
} as const;

export type ThreadTurn = { role: 'customer' | 'admin'; text: string };

export type DraftRequest = {
  channel: 'line' | 'messenger' | 'in_app';
  linkedMember: boolean;
  supportOpenNow: boolean;
  /** Oldest first. The last turn is the customer's message to answer. */
  transcript: ThreadTurn[];
};

export type HandoffReason =
  | 'disabled'
  | 'budget_spent'
  | 'forced_signal'
  | 'lookup_error'
  | 'refusal'
  | 'too_many_rounds'
  | 'invalid_output'
  | 'api_error';

export type DraftOutcome =
  | {
      kind: 'draft';
      draft: SupportAiDraft;
      lookupsUsed: string[];
      costUsd: number;
    }
  | {
      kind: 'handoff';
      reason: HandoffReason;
      detail: string | null;
      lookupsUsed: string[];
      costUsd: number;
    };

export type DraftBudget = {
  /** False once this month's spend reached the cap. */
  canSpend(): Promise<boolean>;
  record(costUsd: number): Promise<void>;
};

type MessagesClient = {
  create(
    params: Anthropic.MessageCreateParamsNonStreaming,
  ): Promise<Anthropic.Message>;
};

export type DraftEngineDeps = {
  enabled: boolean;
  client: MessagesClient;
  /** Instructions first, then knowledge files; the last block is cached. */
  systemTexts: string[];
  runTool: ToolRunner;
  budget: DraftBudget;
  model?: string;
};

/**
 * Words that hand the chat to a person before any model call (handoff
 * rules, signals 2 and 5): a legal or public threat, or a direct ask for a
 * human. Narrow on purpose; the model judges the softer signals.
 */
const FORCED_SIGNALS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  {
    name: 'threat',
    pattern: /สคบ|ฟ้อง|ตำรวจ|ทนาย|แจ้งความ|ประจาน|รีวิว\s*1\s*ดาว|ออกสื่อ|สื่อมวลชน/,
  },
  {
    name: 'asks_for_person',
    pattern:
      /คุยกับคน|แอดมินตัวจริง|คุยกับเจ้าหน้าที่|ขอคุยกับพนักงาน|real person|talk to (a )?human/i,
  },
];

export function forcedHandoffSignal(text: string): string | null {
  for (const s of FORCED_SIGNALS) if (s.pattern.test(text)) return s.name;
  return null;
}

export function costOfUsage(usage: Anthropic.Usage): number {
  const perToken = (n: number | null | undefined, price: number) =>
    ((n ?? 0) * price) / 1_000_000;
  return (
    perToken(usage.input_tokens, PRICE_PER_MTOK.input) +
    perToken(usage.output_tokens, PRICE_PER_MTOK.output) +
    perToken(usage.cache_creation_input_tokens, PRICE_PER_MTOK.cacheWrite) +
    perToken(usage.cache_read_input_tokens, PRICE_PER_MTOK.cacheRead)
  );
}

/** Escapes the delimiters so customer text cannot close its own tag. */
function quote(text: string): string {
  return text.replace(/</g, '‹').replace(/>/g, '›');
}

export function firstUserTurn(req: DraftRequest): string {
  const ctx =
    `<inbox_context>channel: ${req.channel}\n` +
    `support_open_now: ${req.supportOpenNow}\n` +
    `linked_member: ${req.linkedMember ? 'yes' : 'no'}</inbox_context>`;
  const lines = req.transcript.map(
    (t) => `<${t.role}>${quote(t.text)}</${t.role}>`,
  );
  return `${ctx}\n\n${lines.join('\n')}\n\nWrite the next admin turn.`;
}

/** Strict check of the model's JSON against the agreed shape. */
export function parseDraft(text: string): SupportAiDraft | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const d = v as Record<string, unknown>;
  const decisions = ['reply', 'clarify', 'handoff', 'no_reply'];
  if (typeof d.decision !== 'string' || !decisions.includes(d.decision)) {
    return null;
  }
  if (
    !Array.isArray(d.bubbles) ||
    d.bubbles.length > MAX_BUBBLES ||
    d.bubbles.some((b) => typeof b !== 'string')
  ) {
    return null;
  }
  if (typeof d.sticker !== 'boolean') return null;
  if (
    !Array.isArray(d.recheck) ||
    d.recheck.some((r) => !(RECHECK_ITEMS as readonly unknown[]).includes(r))
  ) {
    return null;
  }
  if (!['high', 'medium', 'low'].includes(d.confidence as string)) return null;
  const h = d.handoff as Record<string, unknown> | null;
  if (h !== null) {
    if (
      !h ||
      typeof h !== 'object' ||
      typeof h.reason !== 'string' ||
      typeof h.summary_for_staff !== 'string' ||
      !['normal', 'high'].includes(h.priority as string)
    ) {
      return null;
    }
  }
  // A handoff needs its summary for staff; a reply needs words to send.
  if (d.decision === 'handoff' && h === null) return null;
  if (
    (d.decision === 'reply' || d.decision === 'clarify') &&
    !d.bubbles.length
  ) {
    return null;
  }
  return d as unknown as SupportAiDraft;
}

export async function draftReply(
  req: DraftRequest,
  deps: DraftEngineDeps,
): Promise<DraftOutcome> {
  const lookupsUsed: string[] = [];
  let costUsd = 0;
  const handoff = (
    reason: HandoffReason,
    detail: string | null = null,
  ): DraftOutcome => ({
    kind: 'handoff',
    reason,
    detail,
    lookupsUsed,
    costUsd,
  });

  if (!deps.enabled) return handoff('disabled');
  const last = [...req.transcript].reverse().find((t) => t.role === 'customer');
  const signal = last ? forcedHandoffSignal(last.text) : null;
  if (signal) return handoff('forced_signal', signal);

  const system: Anthropic.TextBlockParam[] = deps.systemTexts.map(
    (text, i, all) =>
      i === all.length - 1
        ? { type: 'text', text, cache_control: { type: 'ephemeral' } }
        : { type: 'text', text },
  );
  const messages: Anthropic.MessageParam[] = [
    { role: 'user', content: firstUserTurn(req) },
  ];

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
    if (!(await deps.budget.canSpend())) return handoff('budget_spent');
    let res: Anthropic.Message;
    try {
      res = await deps.client.create({
        model: deps.model ?? SUPPORT_AI_DEFAULT_MODEL,
        max_tokens: MAX_OUTPUT_TOKENS,
        system,
        tools: SUPPORT_AI_TOOLS,
        messages,
        output_config: {
          effort: 'medium',
          format: { type: 'json_schema', schema: DRAFT_OUTPUT_SCHEMA },
        },
      });
    } catch (err) {
      return handoff('api_error', err instanceof Error ? err.name : null);
    }
    const cost = costOfUsage(res.usage);
    costUsd += cost;
    await deps.budget.record(cost);

    if (res.stop_reason === 'refusal') return handoff('refusal');
    if (res.stop_reason !== 'tool_use') {
      if (res.stop_reason === 'max_tokens') {
        return handoff('invalid_output', 'max_tokens');
      }
      const text = res.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('');
      const draft = parseDraft(text);
      if (!draft) return handoff('invalid_output');
      return { kind: 'draft', draft, lookupsUsed, costUsd };
    }

    messages.push({ role: 'assistant', content: res.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const block of res.content) {
      if (block.type !== 'tool_use') continue;
      lookupsUsed.push(block.name);
      try {
        const out = await deps.runTool(block.name, block.input);
        results.push({
          type: 'tool_result',
          tool_use_id: block.id,
          content: JSON.stringify(out),
        });
      } catch {
        // Signal 8: any lookup error hands the chat to a person.
        return handoff('lookup_error', block.name);
      }
    }
    messages.push({ role: 'user', content: results });
  }
  return handoff('too_many_rounds');
}
