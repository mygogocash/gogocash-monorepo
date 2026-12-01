import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import Anthropic from '@anthropic-ai/sdk';
import { Inject, Injectable, Logger } from '@nestjs/common';

import {
  isWithinSupportHours,
  readSupportHours,
} from 'src/support-inbox/support-hours';

import {
  draftReply,
  type DraftBudget,
  type DraftOutcome,
  type DraftRequest,
} from './support-ai-draft.engine';
import { aiFacts, aiKnownIssues } from './support-ai-facts';
import { SupportAiLookupsService } from './support-ai-lookups.service';
import { bindSupportAiTools } from './support-ai-tools';

/** Kill switch: drafts run only when this is exactly "1". Off by default. */
const SUPPORT_AI_DRAFTS_ENV = 'SUPPORT_AI_DRAFTS_ENABLED';
/**
 * Folder holding `system_prompt.md` and `knowledge/*.md` (the support pack).
 * The pack is kept out of the repository: it is drawn from real chats and
 * stays out until its privacy check is done.
 */
const SUPPORT_AI_KNOWLEDGE_DIR_ENV = 'SUPPORT_AI_KNOWLEDGE_DIR';

export const SUPPORT_AI_BUDGET = Symbol('SUPPORT_AI_BUDGET');

/**
 * Spends nothing. Bound until the monthly spend store lands, so turning the
 * switch on early cannot run up a bill.
 */
export const CLOSED_SUPPORT_AI_BUDGET: DraftBudget = {
  canSpend: async () => false,
  record: async () => {},
};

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
  private systemTexts: Promise<string[] | null> | null = null;

  constructor(
    private readonly lookups: SupportAiLookupsService,
    @Inject(SUPPORT_AI_BUDGET) private readonly budget: DraftBudget,
  ) {}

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
    // The SDK reads ANTHROPIC_API_KEY itself; no key, no client, no call.
    const enabled = !!systemTexts && !!process.env.ANTHROPIC_API_KEY;
    if (enabled) {
      this.client ??= new Anthropic({ timeout: 60_000, maxRetries: 2 });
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
        budget: this.budget,
      },
    );
  }
}
