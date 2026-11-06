import {
  ForbiddenException,
  NotFoundException,
  RequestMethod,
  type ExecutionContext,
} from '@nestjs/common';
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  PATH_METADATA,
} from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';

import { isAdminReadAction } from '../admin/activity/admin-activity-read';
import { PERMISSIONS_KEY } from '../admin/permissions.decorator';
import { ROLES_KEY } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import type { AdminRoleService } from '../admin/roles/admin-role.service';
import { HQ_ACCESS, type AdminGeoAccess } from '../admin/scope/admin-geo-scope';

import { AdminSupportInboxNotesController } from './admin-support-inbox-notes.controller';
import { AdminSupportInboxController } from './admin-support-inbox.controller';

/**
 * #4273 slice 2 (BE-08, page 12): notes for admins and saved replies. The
 * routes keep the inbox's rules: reads `viewer` + `inbox:view`, writes
 * `support` + `inbox:manage`; the notes routes run inside the admin's
 * markets; a notes read is a personal-data read; writes keep ids and
 * lengths only, never a note's or a reply's words.
 */

const proto = AdminSupportInboxNotesController.prototype as unknown as Record<
  string,
  (...args: unknown[]) => unknown
>;
const meta = (key: string, method: string) =>
  Reflect.getMetadata(key, proto[method]);

const ROUTES = [
  ['listNotes', 'GET', 'members/:userId/notes', 'viewer', 'inbox:view'],
  ['addNote', 'POST', 'members/:userId/notes', 'support', 'inbox:manage'],
  [
    'deleteNote',
    'DELETE',
    'members/:userId/notes/:noteId',
    'support',
    'inbox:manage',
  ],
  ['listSavedReplies', 'GET', 'saved-replies', 'viewer', 'inbox:view'],
  ['addSavedReply', 'POST', 'saved-replies', 'support', 'inbox:manage'],
  ['updateSavedReply', 'PUT', 'saved-replies/:id', 'support', 'inbox:manage'],
  [
    'deleteSavedReply',
    'DELETE',
    'saved-replies/:id',
    'support',
    'inbox:manage',
  ],
] as const;

const VERBS: Record<string, RequestMethod> = {
  GET: RequestMethod.GET,
  POST: RequestMethod.POST,
  PUT: RequestMethod.PUT,
  DELETE: RequestMethod.DELETE,
};

describe('AdminSupportInboxNotesController (#4273 slice 2)', () => {
  describe('route metadata', () => {
    it('carries the inbox class guards, under the inbox path', () => {
      expect(
        Reflect.getMetadata(GUARDS_METADATA, AdminSupportInboxNotesController),
      ).toEqual(
        Reflect.getMetadata(GUARDS_METADATA, AdminSupportInboxController),
      );
      expect(
        Reflect.getMetadata(PATH_METADATA, AdminSupportInboxNotesController),
      ).toBe(Reflect.getMetadata(PATH_METADATA, AdminSupportInboxController));
    });

    it.each(ROUTES)(
      '%s is %s %s, %s + %s, with the default status',
      (method, verb, path, role, permission) => {
        expect(meta(PATH_METADATA, method)).toBe(path);
        expect(meta(METHOD_METADATA, method)).toBe(VERBS[verb]);
        expect(meta(ROLES_KEY, method)).toEqual([role]);
        expect(meta(PERMISSIONS_KEY, method)).toEqual([permission]);
        // POST answers 201, PUT and DELETE 200: Nest's defaults, as the
        // contract says.
        expect(meta(HTTP_CODE_METADATA, method)).toBeUndefined();
      },
    );

    it('a custom role with inbox:view reads notes and replies; only inbox:manage writes them', async () => {
      const catalog: Record<string, string[]> = {
        inbox_agent: ['inbox:view', 'inbox:manage'],
        inbox_reader: ['inbox:view'],
      };
      const guard = new RolesGuard(new Reflector(), {
        permissionsForRole: async (role: string | null | undefined) =>
          catalog[String(role)] ?? [],
      } as unknown as AdminRoleService);
      const run = async (method: string, role: string) => {
        const context = {
          getHandler: () => proto[method],
          getClass: () => AdminSupportInboxNotesController,
          switchToHttp: () => ({ getRequest: () => ({ user: { role } }) }),
        } as unknown as ExecutionContext;
        try {
          return await guard.canActivate(context);
        } catch (error) {
          if (error instanceof ForbiddenException) return 'refused';
          throw error;
        }
      };
      for (const [method, , , , permission] of ROUTES) {
        expect([method, await run(method, 'inbox_agent')]).toEqual([
          method,
          true,
        ]);
        expect([method, await run(method, 'inbox_reader')]).toEqual([
          method,
          permission === 'inbox:view' ? true : 'refused',
        ]);
      }
    });

    it('registers the notes read as a personal-data read event', () => {
      expect(isAdminReadAction('support_inbox.member_notes_viewed')).toBe(true);
    });
  });

  describe('handlers', () => {
    const member = '65f0000000000000000000a1';
    const noteId = '65f0000000000000000000c1';
    const replyId = '65f0000000000000000000d1';
    const req = { user: { sub: 'admin-1', username: 'agent' } };
    // The same admin identity under other market scopes (see `scope` below).
    const hqReq = { user: { sub: 'admin-1', username: 'agent' } };
    const regionReq = { user: { sub: 'admin-1', username: 'agent' } };
    const SEA_REGION: AdminGeoAccess = {
      scope: { kind: 'region', regionIds: ['sea'] },
      countrySet: ['TH', 'VN'],
    };
    const TH_ONLY: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const SECRET_NOTE = 'Member said their PIN is 4321';

    function makeController() {
      const note = {
        id: noteId,
        userId: member,
        text: SECRET_NOTE,
        createdAt: '2026-11-06T03:00:00.000Z',
        authorId: 'admin-1',
        authorLabel: 'agent',
      };
      const reply = {
        id: replyId,
        title: 'Secret title',
        body: 'Secret reply words',
        updatedAt: '2026-11-06T03:00:00.000Z',
        updatedByLabel: 'agent',
      };
      const notes = {
        listMemberNotes: jest.fn(async (_userId: string, _access: unknown) => ({
          items: [note, { ...note, id: '65f0000000000000000000c2' }],
        })),
        addMemberNote: jest.fn(
          async (
            _userId: string,
            _text: string,
            _actor: unknown,
            _access: unknown,
          ) => note,
        ),
        deleteMemberNote: jest.fn(
          async (_userId: string, _noteId: string, _access: unknown) =>
            undefined,
        ),
        listSavedReplies: jest.fn(async () => ({ items: [reply] })),
        addSavedReply: jest.fn(
          async (_input: unknown, _actor: unknown) => reply,
        ),
        updateSavedReply: jest.fn(
          async (_id: string, _input: unknown, _actor: unknown) => reply,
        ),
        deleteSavedReply: jest.fn(async (_id: string) => undefined),
      };
      const activity = {
        append: jest.fn(async (_input: unknown) => undefined),
        appendRead: jest.fn(async (_input: unknown) => undefined),
      };
      // The scope THIS request resolves to; any other argument would answer
      // head office, so a handler that drops the request is caught.
      const scope = {
        resolveFromRequest: jest.fn(async (asked: unknown) =>
          asked === req
            ? TH_ONLY
            : asked === regionReq
              ? SEA_REGION
              : HQ_ACCESS,
        ),
      };
      const controller = new AdminSupportInboxNotesController(
        notes as never,
        activity as never,
        scope as never,
      );
      return { controller, notes, activity, scope, note, reply };
    }

    const leaks = (calls: unknown) => JSON.stringify(calls);

    describe('notes: market scope from this request', () => {
      it('listNotes reads inside the scope this request resolves to', async () => {
        const { controller, notes, scope } = makeController();
        await controller.listNotes(member, req as never);
        expect(scope.resolveFromRequest).toHaveBeenCalledWith(req);
        expect(notes.listMemberNotes).toHaveBeenCalledWith(member, TH_ONLY);
      });

      it('addNote writes inside the scope this request resolves to', async () => {
        const { controller, notes, scope } = makeController();
        await controller.addNote(member, { text: 'Hi' }, req as never);
        expect(scope.resolveFromRequest).toHaveBeenCalledWith(req);
        expect(notes.addMemberNote).toHaveBeenCalledWith(
          member,
          'Hi',
          { id: 'admin-1', label: 'agent' },
          TH_ONLY,
        );
      });

      it('deleteNote deletes inside the scope this request resolves to', async () => {
        const { controller, notes, scope } = makeController();
        await controller.deleteNote(member, noteId, req as never);
        expect(scope.resolveFromRequest).toHaveBeenCalledWith(req);
        expect(notes.deleteMemberNote).toHaveBeenCalledWith(
          member,
          noteId,
          TH_ONLY,
        );
      });

      it('refuses without an admin identity before resolving a scope or reading', async () => {
        const { controller, notes, scope } = makeController();
        await expect(
          controller.listNotes(member, {} as never),
        ).rejects.toMatchObject({ status: 401 });
        await expect(
          controller.addNote(member, { text: 'Hi' }, {} as never),
        ).rejects.toMatchObject({ status: 401 });
        expect(scope.resolveFromRequest).not.toHaveBeenCalled();
        expect(notes.listMemberNotes).not.toHaveBeenCalled();
        expect(notes.addMemberNote).not.toHaveBeenCalled();
      });
    });

    describe('notes: the access log and Platform activity', () => {
      it('a notes read answers the notes and logs one personal-data read naming the member, never the words', async () => {
        const { controller, activity } = makeController();
        const answer = await controller.listNotes(member, req as never);
        expect(answer.items).toHaveLength(2);
        expect(activity.appendRead).toHaveBeenCalledTimes(1);
        expect(activity.appendRead.mock.calls[0]?.[0]).toEqual({
          actor_id: 'admin-1',
          actor_label: 'agent',
          action: 'support_inbox.member_notes_viewed',
          entity_type: 'user',
          entity_id: member,
          summary: expect.any(String),
          metadata: { result_count: 2, subject_ids: [member] },
        });
        expect(leaks(activity.appendRead.mock.calls)).not.toContain('PIN');
        expect(activity.append).not.toHaveBeenCalled();
      });

      it('logs every notes read, the same member twice included', async () => {
        const { controller, activity } = makeController();
        await controller.listNotes(member, req as never);
        await controller.listNotes(member, req as never);
        expect(activity.appendRead).toHaveBeenCalledTimes(2);
      });

      it('names the member in its stored form, and even when they have no notes', async () => {
        const { controller, notes, activity } = makeController();
        notes.listMemberNotes.mockResolvedValueOnce({ items: [] });
        await controller.listNotes(member.toUpperCase(), req as never);
        expect(activity.appendRead.mock.calls[0]?.[0]).toMatchObject({
          entity_id: member,
          metadata: { result_count: 0, subject_ids: [member] },
        });
      });

      // Founder decision 4A: through a closed (merged) account the notes
      // shown are the kept account's (and the closed one's older ones); the
      // entry names every account whose notes were shown.
      it('names the account asked for and every account whose notes were shown', async () => {
        const { controller, notes, activity, note } = makeController();
        const kept = '65f0000000000000000000a9';
        notes.listMemberNotes.mockResolvedValueOnce({
          items: [
            { ...note, userId: kept },
            { ...note, id: '65f0000000000000000000c2' },
          ],
        });
        await controller.listNotes(member, req as never);
        expect(activity.appendRead.mock.calls[0]?.[0]).toMatchObject({
          entity_id: member,
          metadata: { result_count: 2, subject_ids: [member, kept] },
        });
      });

      it('a refused read (outside the markets, or unknown) logs nothing', async () => {
        const { controller, notes, activity } = makeController();
        notes.listMemberNotes.mockRejectedValueOnce(
          new NotFoundException('User not found.'),
        );
        await expect(
          controller.listNotes(member, req as never),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(activity.appendRead).not.toHaveBeenCalled();
      });

      it('a read whose access-log row cannot be written fails, returning nothing', async () => {
        const { controller, activity } = makeController();
        activity.appendRead.mockRejectedValueOnce(new Error('audit down'));
        await expect(
          controller.listNotes(member, req as never),
        ).rejects.toThrow('audit down');
      });

      it('adding a note answers it and records one event with its length, never its words', async () => {
        const { controller, activity, note } = makeController();
        await expect(
          controller.addNote(member, { text: SECRET_NOTE }, req as never),
        ).resolves.toEqual(note);
        expect(activity.append).toHaveBeenCalledTimes(1);
        expect(activity.append.mock.calls[0]?.[0]).toEqual({
          actor_type: 'admin',
          actor_id: 'admin-1',
          actor_label: 'agent',
          action: 'support_inbox.member_note_added',
          entity_type: 'support_member_note',
          entity_id: noteId,
          summary: expect.any(String),
          metadata: { note_length: SECRET_NOTE.length, subject_ids: [member] },
        });
        expect(leaks(activity.append.mock.calls)).not.toContain('PIN');
        expect(activity.appendRead).not.toHaveBeenCalled();
      });

      it('deleting a note answers ok and records one event with ids only', async () => {
        const { controller, activity } = makeController();
        await expect(
          controller.deleteNote(
            member.toUpperCase(),
            noteId.toUpperCase(),
            req as never,
          ),
        ).resolves.toEqual({ ok: true });
        expect(activity.append).toHaveBeenCalledTimes(1);
        expect(activity.append.mock.calls[0]?.[0]).toEqual({
          actor_type: 'admin',
          actor_id: 'admin-1',
          actor_label: 'agent',
          action: 'support_inbox.member_note_deleted',
          entity_type: 'support_member_note',
          entity_id: noteId,
          summary: expect.any(String),
          metadata: { subject_ids: [member] },
        });
      });

      it('a refused note write records nothing', async () => {
        const { controller, notes, activity } = makeController();
        notes.addMemberNote.mockRejectedValueOnce(
          new NotFoundException('User not found.'),
        );
        notes.deleteMemberNote.mockRejectedValueOnce(
          new NotFoundException('Note not found.'),
        );
        await expect(
          controller.addNote(member, { text: 'Hi' }, req as never),
        ).rejects.toBeInstanceOf(NotFoundException);
        await expect(
          controller.deleteNote(member, noteId, req as never),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(activity.append).not.toHaveBeenCalled();
      });
    });

    describe('saved replies', () => {
      it('the list answers the replies with no access-log row: no member data', async () => {
        const { controller, activity, reply } = makeController();
        await expect(
          controller.listSavedReplies(req as never),
        ).resolves.toEqual({ items: [reply] });
        expect(activity.appendRead).not.toHaveBeenCalled();
        expect(activity.append).not.toHaveBeenCalled();
      });

      it('a country or region admin reads and uses the replies', async () => {
        const { controller, reply } = makeController();
        for (const asked of [req, regionReq]) {
          await expect(
            controller.listSavedReplies(asked as never),
          ).resolves.toEqual({ items: [reply] });
        }
      });

      // Founder decision 3B (6 Nov 2026): saved replies are shared by every
      // country, so head office alone adds, changes and deletes them, with
      // the global settings' refusal (#5321, #5326).
      it.each([
        ['a country admin', 'country'],
        ['a region lead', 'region'],
      ])(
        '%s gets 403 GLOBAL_SETTING_COUNTRY_SCOPED on add, change and delete, and nothing is saved or recorded',
        async (_who, kind) => {
          const { controller, notes, activity, scope } = makeController();
          const asked = kind === 'country' ? req : regionReq;
          const input = { title: 'T', body: 'B' };
          for (const run of [
            () => controller.addSavedReply(input, asked as never),
            () => controller.updateSavedReply(replyId, input, asked as never),
            () => controller.deleteSavedReply(replyId, asked as never),
          ]) {
            const refused = await run().catch((error: unknown) => error);
            expect(refused).toBeInstanceOf(ForbiddenException);
            expect((refused as ForbiddenException).getResponse()).toEqual({
              code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
              message:
                'This setting applies to every country, so only head office can change it. Nothing was saved.',
            });
          }
          expect(scope.resolveFromRequest).toHaveBeenCalledWith(asked);
          expect(notes.addSavedReply).not.toHaveBeenCalled();
          expect(notes.updateSavedReply).not.toHaveBeenCalled();
          expect(notes.deleteSavedReply).not.toHaveBeenCalled();
          expect(activity.append).not.toHaveBeenCalled();
        },
      );

      it('the list refuses without an admin identity', async () => {
        const { controller, notes } = makeController();
        await expect(
          controller.listSavedReplies({} as never),
        ).rejects.toMatchObject({ status: 401 });
        expect(notes.listSavedReplies).not.toHaveBeenCalled();
      });

      it('add, change and delete each record one event with lengths and ids only', async () => {
        const { controller, notes, activity, reply } = makeController();
        const input = { title: 'Secret title', body: 'Secret reply words' };
        await expect(
          controller.addSavedReply(input, hqReq as never),
        ).resolves.toEqual(reply);
        await expect(
          controller.updateSavedReply(replyId, input, hqReq as never),
        ).resolves.toEqual(reply);
        await expect(
          controller.deleteSavedReply(replyId.toUpperCase(), hqReq as never),
        ).resolves.toEqual({ ok: true });

        const actor = { id: 'admin-1', label: 'agent' };
        expect(notes.addSavedReply).toHaveBeenCalledWith(input, actor);
        expect(notes.updateSavedReply).toHaveBeenCalledWith(
          replyId,
          input,
          actor,
        );
        expect(notes.deleteSavedReply).toHaveBeenCalledWith(
          replyId.toUpperCase(),
        );
        const lengths = {
          title_length: input.title.length,
          body_length: input.body.length,
        };
        expect(activity.append.mock.calls.map(([row]) => row)).toEqual([
          {
            actor_type: 'admin',
            actor_id: 'admin-1',
            actor_label: 'agent',
            action: 'support_inbox.saved_reply_added',
            entity_type: 'support_saved_reply',
            entity_id: replyId,
            summary: expect.any(String),
            metadata: lengths,
          },
          {
            actor_type: 'admin',
            actor_id: 'admin-1',
            actor_label: 'agent',
            action: 'support_inbox.saved_reply_updated',
            entity_type: 'support_saved_reply',
            entity_id: replyId,
            summary: expect.any(String),
            metadata: lengths,
          },
          {
            actor_type: 'admin',
            actor_id: 'admin-1',
            actor_label: 'agent',
            action: 'support_inbox.saved_reply_deleted',
            entity_type: 'support_saved_reply',
            entity_id: replyId,
            summary: expect.any(String),
            metadata: {},
          },
        ]);
        expect(leaks(activity.append.mock.calls)).not.toMatch(/Secret/);
      });

      it('only the service’s own input reaches it: the request body is passed as title and words', async () => {
        const { controller, notes } = makeController();
        const body = Object.assign(
          { title: 'T', body: 'B' },
          { extra: 'never' },
        );
        await controller.addSavedReply(body, hqReq as never);
        await controller.updateSavedReply(replyId, body, hqReq as never);
        expect(notes.addSavedReply.mock.calls[0]?.[0]).toEqual({
          title: 'T',
          body: 'B',
        });
        expect(notes.updateSavedReply.mock.calls[0]?.[1]).toEqual({
          title: 'T',
          body: 'B',
        });
      });

      it('a refused reply write records nothing', async () => {
        const { controller, notes, activity } = makeController();
        notes.addSavedReply.mockRejectedValueOnce(new Error('409'));
        notes.updateSavedReply.mockRejectedValueOnce(new Error('404'));
        notes.deleteSavedReply.mockRejectedValueOnce(new Error('404'));
        const input = { title: 'T', body: 'B' };
        await expect(
          controller.addSavedReply(input, hqReq as never),
        ).rejects.toThrow('409');
        await expect(
          controller.updateSavedReply(replyId, input, hqReq as never),
        ).rejects.toThrow('404');
        await expect(
          controller.deleteSavedReply(replyId, hqReq as never),
        ).rejects.toThrow('404');
        expect(activity.append).not.toHaveBeenCalled();
      });
    });
  });
});
