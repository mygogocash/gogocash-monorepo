import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { GUARDS_METADATA, HTTP_CODE_METADATA } from '@nestjs/common/constants';

import { PERMISSIONS_KEY } from 'src/admin/permissions.decorator';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import type { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import type { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { RATE_LIMIT_KEY, RateLimitGuard } from 'src/auth/rate-limit.guard';
import type { SupportInboxService } from 'src/support-inbox/support-inbox.service';

import { AdminSupportAiController } from './admin-support-ai.controller';
import type { SupportAiDraftService } from './support-ai-draft.service';
import type { StoredSupportAiDraft } from './support-ai-store.port';

const proto = AdminSupportAiController.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;

const STORED: StoredSupportAiDraft = {
  thread_id: 't1',
  message_id: 'm2',
  kind: 'draft',
  decision: 'reply',
  bubbles: ['ถอนภายใน 3–5 วันทำการค่ะ'],
  sticker: false,
  handoff_reason: null,
  handoff_priority: null,
  summary_for_staff: null,
  recheck: ['withdraw-time'],
  confidence: 'high',
  lookups_used: ['list_member_withdrawals'],
  cost_micros: 7000,
  created_at: new Date('2026-12-02T03:00:00Z'),
  expire_at: new Date('2027-03-02T03:00:00Z'),
};

const MEMBER = '64b7f0c2a1b2c3d4e5f60718';
const REQ = { user: { sub: 'admin-1', username: 'Ploy', role: 'support' } };

function build(opts: { ready?: boolean; messages?: unknown[] } = {}) {
  const drafts = {
    ready: jest.fn().mockReturnValue(opts.ready ?? true),
    latestDraft: jest.fn().mockResolvedValue(null),
    draftForMessage: jest
      .fn()
      .mockResolvedValue({ draft: STORED, stored: 'stored' }),
  };
  const inbox = {
    threadIdentity: jest.fn().mockResolvedValue({
      id: 't1',
      channel: 'line_oa',
      gogocashUserId: MEMBER,
    }),
    getThreadPaged: jest.fn().mockResolvedValue({
      thread: { id: 't1', channel: 'line_oa', gogocashUserId: MEMBER },
      messages: opts.messages ?? [
        {
          id: 'm1',
          direction: 'outbound',
          body: 'สวัสดีค่ะ',
          kind: 'text',
          deliveryState: 'sent',
        },
        {
          id: 'm2',
          direction: 'inbound',
          body: 'ถอนเงินกี่วันคะ',
          kind: 'text',
          deliveryState: 'sent',
        },
      ],
    }),
  };
  const activity = {
    append: jest.fn().mockResolvedValue(undefined),
    appendRead: jest.fn().mockResolvedValue(undefined),
  };
  const scope = { resolveFromRequest: jest.fn().mockResolvedValue(HQ_ACCESS) };
  const controller = new AdminSupportAiController(
    drafts as unknown as SupportAiDraftService,
    inbox as unknown as SupportInboxService,
    activity as unknown as AdminActivityService,
    scope as unknown as AdminScopeService,
  );
  return { controller, drafts, inbox, activity };
}

describe('AdminSupportAiController', () => {
  describe('route metadata', () => {
    it('keeps admin auth and the roles guard on the class', () => {
      expect(
        Reflect.getMetadata(GUARDS_METADATA, AdminSupportAiController),
      ).toEqual([AuthAdminGuard, RolesGuard]);
    });

    it('reads at viewer or inbox:view, with no rate limit', () => {
      expect(Reflect.getMetadata(ROLES_KEY, proto.latest)).toEqual(['viewer']);
      expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.latest)).toEqual([
        'inbox:view',
      ]);
      expect(
        Reflect.getMetadata(GUARDS_METADATA, proto.latest),
      ).toBeUndefined();
    });

    it('drafts at support or inbox:manage, 10 a minute per admin', () => {
      expect(Reflect.getMetadata(ROLES_KEY, proto.request)).toEqual([
        'support',
      ]);
      expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.request)).toEqual([
        'inbox:manage',
      ]);
      expect(Reflect.getMetadata(GUARDS_METADATA, proto.request)).toEqual([
        RateLimitGuard,
      ]);
      expect(Reflect.getMetadata(RATE_LIMIT_KEY, proto.request)).toEqual({
        windowMs: 60_000,
        max: 10,
        authenticatedPrincipal: { maxPerClient: 40 },
      });
      expect(Reflect.getMetadata(HTTP_CODE_METADATA, proto.request)).toBe(200);
    });
  });

  describe('GET :threadId/ai-draft', () => {
    it('answers off and no draft, and logs no read when there is none', async () => {
      const { controller, activity } = build({ ready: false });
      await expect(controller.latest('t1', REQ as never)).resolves.toEqual({
        enabled: false,
        draft: null,
      });
      expect(activity.appendRead).not.toHaveBeenCalled();
    });

    it("returns the stored draft and logs the chat's member, not the words", async () => {
      const { controller, drafts, activity } = build();
      drafts.latestDraft.mockResolvedValue(STORED);
      const view = await controller.latest('t1', REQ as never);
      expect(view.enabled).toBe(true);
      expect(view.draft?.bubbles).toEqual(STORED.bubbles);
      expect(activity.appendRead).toHaveBeenCalledTimes(1);
      const row = activity.appendRead.mock.calls[0][0];
      expect(row).toMatchObject({
        action: 'support_inbox.ai_draft_viewed',
        entity_type: 'support_thread',
        entity_id: 't1',
      });
      expect(row.metadata.subject_ids).toEqual([MEMBER]);
      expect(JSON.stringify(row)).not.toContain('ถอน');
    });

    it('is 404 for a chat outside the admin markets, before any draft read', async () => {
      const { controller, inbox, drafts } = build();
      inbox.threadIdentity.mockRejectedValue(new NotFoundException());
      await expect(controller.latest('t9', REQ as never)).rejects.toThrow(
        NotFoundException,
      );
      expect(drafts.latestDraft).not.toHaveBeenCalled();
    });
  });

  describe('POST :threadId/ai-draft', () => {
    it('drafts for the newest customer message and logs ids and cost only', async () => {
      const { controller, drafts, activity } = build();
      const result = await controller.request('t1', REQ as never);
      expect(drafts.draftForMessage).toHaveBeenCalledWith(
        { threadId: 't1', messageId: 'm2', memberId: MEMBER },
        {
          channel: 'line',
          transcript: [
            { role: 'admin', text: 'สวัสดีค่ะ' },
            { role: 'customer', text: 'ถอนเงินกี่วันคะ' },
          ],
        },
      );
      expect(result).toEqual(
        expect.objectContaining({ enabled: true, duplicate: false }),
      );
      expect(result.draft.messageId).toBe('m2');
      const row = activity.append.mock.calls[0][0];
      expect(row).toMatchObject({
        action: 'support_inbox.ai_draft_requested',
        entity_id: 't1',
        actor_id: 'admin-1',
        metadata: {
          message_id: 'm2',
          kind: 'draft',
          handoff_reason: null,
          duplicate: false,
          cost_micros: 7000,
          subject_ids: [MEMBER],
        },
      });
      expect(JSON.stringify(row)).not.toContain('ถอน');
    });

    it('counts no cost on a message already drafted', async () => {
      const { controller, drafts, activity } = build();
      drafts.draftForMessage.mockResolvedValue({
        draft: STORED,
        stored: 'duplicate',
      });
      const result = await controller.request('t1', REQ as never);
      expect(result.duplicate).toBe(true);
      expect(activity.append.mock.calls[0][0].metadata).toMatchObject({
        duplicate: true,
        cost_micros: 0,
      });
    });

    it('refuses with 503 while drafts are off, drafting and logging nothing', async () => {
      const { controller, drafts, activity } = build({ ready: false });
      const error = await controller
        .request('t1', REQ as never)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect((error as ServiceUnavailableException).getResponse()).toEqual(
        expect.objectContaining({ code: 'SUPPORT_AI_DRAFTS_DISABLED' }),
      );
      expect(drafts.draftForMessage).not.toHaveBeenCalled();
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('refuses with 409 when the chat has no customer text', async () => {
      const { controller, drafts } = build({
        messages: [
          {
            id: 'm1',
            direction: 'outbound',
            body: 'hello',
            kind: 'text',
            deliveryState: 'sent',
          },
        ],
      });
      const error = await controller
        .request('t1', REQ as never)
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toEqual(
        expect.objectContaining({ code: 'SUPPORT_AI_NO_CUSTOMER_MESSAGE' }),
      );
      expect(drafts.draftForMessage).not.toHaveBeenCalled();
    });

    it('is 404 outside the admin markets, even while drafts are off', async () => {
      const { controller, inbox, drafts } = build({ ready: false });
      inbox.getThreadPaged.mockRejectedValue(new NotFoundException());
      await expect(controller.request('t9', REQ as never)).rejects.toThrow(
        NotFoundException,
      );
      expect(drafts.ready).not.toHaveBeenCalled();
    });

    it('passes the admin markets to the chat read', async () => {
      const { controller, inbox } = build();
      await controller.request('t1', REQ as never);
      expect(inbox.getThreadPaged).toHaveBeenCalledWith(
        't1',
        { limit: 40 },
        HQ_ACCESS,
      );
    });
  });
});
