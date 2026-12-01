import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';

import { MissingOrdersPort } from 'src/admin/missing-orders/missing-orders.port';
import { WithdrawService } from 'src/withdraw/withdraw.service';

import {
  CLOSED_SUPPORT_AI_BUDGET,
  loadSupportAiSystemTexts,
  SUPPORT_AI_BUDGET,
  SupportAiDraftService,
  supportAiDraftsEnabled,
} from './support-ai-draft.service';
import { SupportAiLookupsService } from './support-ai-lookups.service';
import { SupportAiModule } from './support-ai.module';

const ENV_KEYS = [
  'SUPPORT_AI_DRAFTS_ENABLED',
  'SUPPORT_AI_KNOWLEDGE_DIR',
  'ANTHROPIC_API_KEY',
] as const;

describe('SupportAiDraftService', () => {
  const saved: Record<string, string | undefined> = {};
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'support-ai-'));
    mkdirSync(join(dir, 'knowledge'));
    writeFileSync(join(dir, 'system_prompt.md'), 'instructions');
    writeFileSync(join(dir, 'knowledge', '20_b.md'), 'B');
    writeFileSync(join(dir, 'knowledge', '10_a.md'), 'A');
    writeFileSync(join(dir, 'knowledge', 'notes.txt'), 'ignored');
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
  });
  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  async function build() {
    const withdraws = { listCheckWithdrawNew: jest.fn(), findAll: jest.fn() };
    const missingOrders = { listNewestClaims: jest.fn() };
    const ref = await Test.createTestingModule({
      providers: [
        SupportAiLookupsService,
        SupportAiDraftService,
        { provide: WithdrawService, useValue: withdraws },
        { provide: MissingOrdersPort, useValue: missingOrders },
        { provide: SUPPORT_AI_BUDGET, useValue: CLOSED_SUPPORT_AI_BUDGET },
      ],
    }).compile();
    return { service: ref.get(SupportAiDraftService), withdraws };
  }

  const REQUEST = {
    channel: 'line' as const,
    transcript: [{ role: 'customer' as const, text: 'ถอนเงินกี่วันคะ' }],
  };

  it('is off unless the switch is exactly "1"', () => {
    expect(supportAiDraftsEnabled({})).toBe(false);
    expect(supportAiDraftsEnabled({ SUPPORT_AI_DRAFTS_ENABLED: 'true' })).toBe(
      false,
    );
    expect(supportAiDraftsEnabled({ SUPPORT_AI_DRAFTS_ENABLED: '1' })).toBe(
      true,
    );
  });

  it('hands over as disabled while the switch, key or knowledge is missing', async () => {
    const { service } = await build();
    delete process.env.SUPPORT_AI_DRAFTS_ENABLED;
    expect(await service.draft('m1', REQUEST)).toEqual(
      expect.objectContaining({ kind: 'handoff', reason: 'disabled' }),
    );
    process.env.SUPPORT_AI_DRAFTS_ENABLED = '1';
    process.env.SUPPORT_AI_KNOWLEDGE_DIR = dir;
    delete process.env.ANTHROPIC_API_KEY;
    expect(await service.draft('m1', REQUEST)).toEqual(
      expect.objectContaining({ reason: 'disabled' }),
    );
  });

  it('spends nothing on the closed budget even when switched on', async () => {
    const { service, withdraws } = await build();
    process.env.SUPPORT_AI_DRAFTS_ENABLED = '1';
    process.env.SUPPORT_AI_KNOWLEDGE_DIR = dir;
    process.env.ANTHROPIC_API_KEY = 'test-not-a-key';
    expect(await service.draft('m1', REQUEST)).toEqual(
      expect.objectContaining({ kind: 'handoff', reason: 'budget_spent' }),
    );
    expect(withdraws.listCheckWithdrawNew).not.toHaveBeenCalled();
  });

  it('loads the instructions, then the knowledge files in name order', async () => {
    expect(await loadSupportAiSystemTexts(dir)).toEqual([
      'instructions',
      '<knowledge file="10_a.md">\nA\n</knowledge>',
      '<knowledge file="20_b.md">\nB\n</knowledge>',
    ]);
  });

  it('binds the closed budget in the module and adds no route', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      SupportAiModule,
    ) as unknown[];
    expect(providers).toContainEqual({
      provide: SUPPORT_AI_BUDGET,
      useValue: CLOSED_SUPPORT_AI_BUDGET,
    });
    expect(
      Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, SupportAiModule) ?? [],
    ).toEqual([]);
  });
});
