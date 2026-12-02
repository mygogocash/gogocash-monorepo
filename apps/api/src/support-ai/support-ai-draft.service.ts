import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import Anthropic from '@anthropic-ai/sdk';
import { Injectable, Logger } from '@nestjs/common';

import {
  isWithinSupportHours,
  readSupportHours,
} from 'src/support-inbox/support-hours';

import {
  draftReply,
  type DraftOutcome,
  type DraftRequest,
} from './support-ai-draft.engine';
import { aiFacts, aiKnownIssues } from './support-ai-facts';
import { SupportAiLookupsService } from './support-ai-lookups.service';
import { costMicros, storeBudget } from './support-ai-budget';
import { supportAiClientConfig } from './support-ai-provider';
import {
  SupportAiStorePort,
  type NewSupportAiDraft,
  type StoredSupportAiDraft,
} from './support-ai-store.port';
import { bindSupportAiTools } from './support-ai-tools';

/** Kill switch: drafts run only when this is exactly "1". Off by default. */
const SUPPORT_AI_DRAFTS_ENV = 'SUPPORT_AI_DRAFTS_ENABLED';
/**
 * Folder holding `system_prompt.md` and `knowledge/*.md` (the support pack).
 * The pack is kept out of the repository: it is drawn from real chats and
 * stays out until its privacy check is done.
 */
const SUPPORT_AI_KNOWLEDGE_DIR_ENV = 'SUPPORT_AI_KNOWLEDGE_DIR';

/** Drafts hold customer text, so they are deleted after this many days. */
const DRAFT_RETENTION_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

export function supportAiDraftsEnabled(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return env[SUPPORT_AI_DRAFTS_ENV] === '1';
}

/** Instructions first, then the knowledge files in name order. */
export async function loadSupportAiSystemTexts(dir: string): Promise<string[]> {
  const prompt = await readFile(join(dir, 'system_prompt.md'), 'utf8');
  const knowledgeDir = join(dir, 'knowledge');
  const names = (await readdir(knowledgeDir))
    .filter((n) => n.endsWith('.md'))
    .sort();
  const files = await Promise.all(
    names.map(async (name) => {
      const body = await readFile(join(knowledgeDir, name), 'utf8');
      return `<knowledge file="${name}">\n${body}\n</knowledge>`;
    }),
  );
  return [prompt, ...files];
}

/**
 * Writes a draft for one inbox thread. The caller passes the member linked
 * to the thread (or null); the model never chooses whose data it reads.
 */
@Injectable()
export class SupportAiDraftService {
  private readonly logger = new Logger(SupportAiDraftService.name);
  private client: Anthropic | null = null;
  private clientProvider: string | null = null;
  private warnedMissing = false;
  private systemTexts: Promise<string[] | null> | null = null;

  constructor(
    private readonly lookups: SupportAiLookupsService,
    private readonly store: SupportAiStorePort,
  ) {}

  /**
   * Drafts are switched on and the AI can start: the switch is "1", the
   * knowledge folder is named, and the chosen provider has its credential.
   * Off, the inbox hides its draft panel and refuses a draft request.
   */
  ready(env: NodeJS.Dict<string> = process.env): boolean {
    return (
      supportAiDraftsEnabled(env) &&
      !!env[SUPPORT_AI_KNOWLEDGE_DIR_ENV]?.trim() &&
      supportAiClientConfig(env).config !== null
    );
  }

  /** The chat's newest stored draft not yet expired, or null. */
  latestDraft(
    threadId: string,
    now: Date = new Date(),
  ): Promise<StoredSupportAiDraft | null> {
    return this.store.latestDraft(threadId, now);
  }

  /**
   * Drafts an answer to one customer message and stores it for staff. A
   * message that already has a draft gets it back, with no model call and
   * no spend (`'duplicate'`); so does the loser of two requests at once.
   */
  async draftForMessage(
    ids: { threadId: string; messageId: string; memberId: string | null },
    request: Omit<DraftRequest, 'linkedMember' | 'supportOpenNow'>,
    now: Date = new Date(),
  ): Promise<{ draft: StoredSupportAiDraft; stored: 'stored' | 'duplicate' }> {
    const existing = await this.store.latestDraft(ids.threadId, now);
    if (existing?.message_id === ids.messageId) {
      return { draft: existing, stored: 'duplicate' };
    }
    const outcome = await this.draft(ids.memberId, request, now);
    const draft = outcome.kind === 'draft' ? outcome.draft : null;
    const handoff = draft?.handoff ?? null;
    const row: NewSupportAiDraft = {
      thread_id: ids.threadId,
      message_id: ids.messageId,
      kind: outcome.kind,
      decision: draft?.decision ?? null,
      bubbles: draft?.bubbles ?? [],
      sticker: draft?.sticker ?? false,
      handoff_reason:
        outcome.kind === 'handoff' ? outcome.reason : (handoff?.reason ?? null),
      handoff_priority: handoff?.priority ?? null,
      summary_for_staff: handoff?.summary_for_staff ?? null,
      recheck: draft?.recheck ?? [],
      confidence: draft?.confidence ?? null,
      lookups_used: outcome.lookupsUsed,
      cost_micros: costMicros(outcome.costUsd),
      created_at: now,
      expire_at: new Date(now.getTime() + DRAFT_RETENTION_DAYS * DAY_MS),
    };
    const stored = await this.store.recordDraft(row);
    if (stored === 'stored') return { draft: row, stored };
    // Another request stored this message's draft first: show that one.
    const first = await this.store.latestDraft(ids.threadId, now);
    return {
      draft: first?.message_id === ids.messageId ? first : row,
      stored,
    };
  }

  private knowledge(): Promise<string[] | null> {
    const dir = process.env[SUPPORT_AI_KNOWLEDGE_DIR_ENV];
    if (!dir) return Promise.resolve(null);
    this.systemTexts ??= loadSupportAiSystemTexts(dir).catch(() => {
      this.logger.warn('Support AI knowledge folder could not be read');
      this.systemTexts = null;
      return null;
    });
    return this.systemTexts;
  }

  async draft(
    memberId: string | null,
    request: Omit<DraftRequest, 'linkedMember' | 'supportOpenNow'>,
    now: Date = new Date(),
  ): Promise<DraftOutcome> {
    const { hours } = readSupportHours();
    const systemTexts = supportAiDraftsEnabled()
      ? await this.knowledge()
      : null;
    // No provider credential, no client, no call.
    const provider = systemTexts ? supportAiClientConfig() : null;
    const config = provider?.config ?? null;
    if (provider && !config && !this.warnedMissing) {
      this.warnedMissing = true;
      // Names only, never a value.
      this.logger.warn(
        `Support AI provider ${provider.provider} is missing ${provider.missing.join(', ')}`,
      );
    }
    const enabled = !!config;
    if (config && this.clientProvider !== config.provider) {
      this.client = new Anthropic(config.options);
      this.clientProvider = config.provider;
    }
    return draftReply(
      {
        ...request,
        linkedMember: !!memberId,
        // Hours unset: the AI is not told support is closed.
        supportOpenNow: hours ? isWithinSupportHours(hours, now) : true,
      },
      {
        enabled,
        client: {
          create: (params) => this.client!.messages.create(params),
        },
        systemTexts: systemTexts ?? [],
        runTool: bindSupportAiTools({
          memberId,
          lookups: this.lookups,
          facts: () => aiFacts(now, hours),
          knownIssues: () => aiKnownIssues(),
        }),
        // Spend counts in the Bangkok month of this draft's clock.
        budget: storeBudget(this.store, () => now),
        model: config?.model,
      },
    );
  }
}
