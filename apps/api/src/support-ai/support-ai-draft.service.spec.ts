import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';

import { MissingOrdersPort } from 'src/admin/missing-orders/missing-orders.port';
import { WithdrawService } from 'src/withdraw/withdraw.service';

import { AdminSupportAiController } from './admin-support-ai.controller';
import {
  loadSupportAiSystemTexts,
  SupportAiDraftService,
  supportAiDraftsEnabled,
} from './support-ai-draft.service';
import { SUPPORT_AI_STORE_PORT_PROVIDER } from './support-ai-store.mongo.adapter';
import { SupportAiStorePort } from './support-ai-store.port';
import { SupportAiLookupsService } from './support-ai-lookups.service';
import { SupportAiModule } from './support-ai.module';

const ENV_KEYS = [
  'SUPPORT_AI_DRAFTS_ENABLED',
  'SUPPORT_AI_KNOWLEDGE_DIR',
  'SUPPORT_AI_PROVIDER',
  'SUPPORT_AI_MONTHLY_CAP_USD',
  'ANTHROPIC_API_KEY',
  'OPENCODE_API_KEY',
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

  async function build(spentMicros = 0) {
    const withdraws = { listCheckWithdrawNew: jest.fn(), findAll: jest.fn() };
    const missingOrders = { listNewestClaims: jest.fn() };
    const store = {
      recordDraft: jest.fn().mockResolvedValue('stored'),
      latestDraft: jest.fn(),
      deleteExpiredDrafts: jest.fn(),
      monthSpendMicros: jest.fn().mockResolvedValue(spentMicros),
      addSpendMicros: jest.fn(),
    };
    const ref = await Test.createTestingModule({
      providers: [
        SupportAiLookupsService,
        SupportAiDraftService,
        { provide: WithdrawService, useValue: withdraws },
        { provide: MissingOrdersPort, useValue: missingOrders },
        { provide: SupportAiStorePort, useValue: store },
      ],
    }).compile();
    return { service: ref.get(SupportAiDraftService), withdraws, store };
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

  it('spends nothing once the month reached the $50 cap', async () => {
    const { service, withdraws, store } = await build(50_000_000);
    process.env.SUPPORT_AI_DRAFTS_ENABLED = '1';
    process.env.SUPPORT_AI_KNOWLEDGE_DIR = dir;
    process.env.ANTHROPIC_API_KEY = 'test-not-a-key';
    expect(
      await service.draft('m1', REQUEST, new Date('2026-12-31T17:30:00Z')),
    ).toEqual(
      expect.objectContaining({ kind: 'handoff', reason: 'budget_spent' }),
    );
    // 31 Dec 17:30 UTC is already January in Bangkok.
    expect(store.monthSpendMicros).toHaveBeenCalledWith('2027-01');
    expect(withdraws.listCheckWithdrawNew).not.toHaveBeenCalled();
  });

  it('hands over as disabled when the chosen provider has no credential', async () => {
    const { service } = await build();
    process.env.SUPPORT_AI_DRAFTS_ENABLED = '1';
    process.env.SUPPORT_AI_KNOWLEDGE_DIR = dir;
    process.env.SUPPORT_AI_PROVIDER = 'cloudflare';
    process.env.ANTHROPIC_API_KEY = 'test-not-a-key';
    expect(await service.draft('m1', REQUEST)).toEqual(
      expect.objectContaining({ reason: 'disabled' }),
    );
  });

  it('stores what it wrote for the message, a handoff included', async () => {
    const { service, store } = await build();
    delete process.env.SUPPORT_AI_DRAFTS_ENABLED;
    const now = new Date('2026-12-02T03:00:00Z');
    const result = await service.draftForMessage(
      { threadId: 't1', messageId: 'm9', memberId: null },
      REQUEST,
      now,
    );
    expect(result.stored).toBe('stored');
    expect(result.draft.handoff_reason).toBe('disabled');
    expect(store.recordDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        thread_id: 't1',
        message_id: 'm9',
        kind: 'handoff',
        handoff_reason: 'disabled',
        bubbles: [],
        cost_micros: 0,
        created_at: now,
        expire_at: new Date('2027-03-02T03:00:00Z'),
      }),
    );
  });

  it('loads the instructions, then the knowledge files in name order', async () => {
    expect(await loadSupportAiSystemTexts(dir)).toEqual([
      'instructions',
      '<knowledge file="10_a.md">\nA\n</knowledge>',
      '<knowledge file="20_b.md">\nB\n</knowledge>',
    ]);
  });

  it("returns a message's stored draft with no model call and no spend", async () => {
    const { service, store } = await build();
    const existing = { message_id: 'm9', thread_id: 't1', kind: 'draft' };
    store.latestDraft.mockResolvedValue(existing);
    const result = await service.draftForMessage(
      { threadId: 't1', messageId: 'm9', memberId: null },
      REQUEST,
    );
    expect(result).toEqual({ draft: existing, stored: 'duplicate' });
    expect(store.recordDraft).not.toHaveBeenCalled();
    expect(store.monthSpendMicros).not.toHaveBeenCalled();
  });

  it('shows the first draft when another request stored it meanwhile', async () => {
    const { service, store } = await build();
    const first = { message_id: 'm9', thread_id: 't1', kind: 'draft' };
    store.latestDraft
      .mockResolvedValueOnce({ message_id: 'm8' })
      .mockResolvedValueOnce(first);
    store.recordDraft.mockResolvedValue('duplicate');
    delete process.env.SUPPORT_AI_DRAFTS_ENABLED;
    const result = await service.draftForMessage(
      { threadId: 't1', messageId: 'm9', memberId: null },
      REQUEST,
    );
    expect(result).toEqual({ draft: first, stored: 'duplicate' });
  });

  it('is ready only with the switch, the knowledge folder and a credential', async () => {
    const { service } = await build();
    const on = {
      SUPPORT_AI_DRAFTS_ENABLED: '1',
      SUPPORT_AI_KNOWLEDGE_DIR: dir,
      ANTHROPIC_API_KEY: 'test-not-a-key',
    };
    expect(service.ready(on)).toBe(true);
    expect(service.ready({ ...on, SUPPORT_AI_DRAFTS_ENABLED: '0' })).toBe(
      false,
    );
    expect(service.ready({ ...on, SUPPORT_AI_KNOWLEDGE_DIR: ' ' })).toBe(false);
    expect(service.ready({ ...on, ANTHROPIC_API_KEY: '' })).toBe(false);
    expect(
      service.ready({
        ...on,
        SUPPORT_AI_PROVIDER: 'opencode',
        OPENCODE_API_KEY: 'test-not-a-key',
      }),
    ).toBe(true);
  });

  it('binds the store on MongoDB and serves the inbox draft routes', () => {
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      SupportAiModule,
    ) as unknown[];
    expect(providers).toContain(SUPPORT_AI_STORE_PORT_PROVIDER);
    expect(
      Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, SupportAiModule),
    ).toEqual([AdminSupportAiController]);
  });
});
