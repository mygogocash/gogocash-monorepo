import 'reflect-metadata';
import {
  ConflictException,
  INestApplication,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE,
  ADMIN_V2_INBOX_NOTE_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLIES_PATH,
  ADMIN_V2_INBOX_SAVED_REPLY_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLY_NOT_FOUND_MESSAGE,
  adminV2InboxMemberNotePath,
  adminV2InboxMemberNotesPath,
  adminV2InboxSavedReplyPath,
} from '@gogocash/contracts';
import request from 'supertest';

import { AdminActivityService } from '../admin/activity/admin-activity.service';
import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { HQ_ACCESS, type AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { AdminScopeService } from '../admin/scope/admin-scope.service';
import { SanitisedExceptionFilter } from '../common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../common/validation-pipe.options';

import { AdminSupportInboxNotesController } from './admin-support-inbox-notes.controller';
import { AdminSupportInboxController } from './admin-support-inbox.controller';
import { SupportInboxModule } from './support-inbox.module';
import { SupportInboxNotesService } from './support-inbox-notes.service';
import { SupportInboxService } from './support-inbox.service';

/*
 * #4273 slice 2 (BE-08, page 12): the HTTP boundary of notes for admins and
 * saved replies. Both inbox controllers sit in the order SupportInboxModule
 * declares them, behind the real global ValidationPipe, the routes' own pipe
 * and the global error filter, so the paths (`saved-replies` and `members`
 * are never taken for a chat id), the 201 and 200 answers, the trimmed
 * limits with their exact words and the 404 and 409 words are proven over
 * HTTP.
 */

const TH_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const SEA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN'],
};
const ACCESS_BY_ADMIN: Record<string, AdminGeoAccess> = {
  hq: HQ_ACCESS,
  sea: SEA_REGION,
  th: TH_ONLY,
};
const AS_HQ = { 'x-test-admin': 'hq' };
const MEMBER_ID = '65f0000000000000000000a1';
const NOTE_ID = '65f0000000000000000000c1';
const REPLY_ID = '65f0000000000000000000d1';
const AT = '2026-11-06T03:00:00.000Z';

/** The two inbox controllers, in the order the module registers them. */
function inboxControllersInModuleOrder(): unknown[] {
  const all =
    (Reflect.getMetadata(
      MODULE_METADATA.CONTROLLERS,
      SupportInboxModule,
    ) as unknown[]) ?? [];
  return all.filter(
    (controller) =>
      controller === AdminSupportInboxController ||
      controller === AdminSupportInboxNotesController,
  );
}

describe('Customer inbox notes and saved replies over HTTP (#4273 slice 2)', () => {
  let app: INestApplication;
  const note = {
    id: NOTE_ID,
    userId: MEMBER_ID,
    text: 'Called back',
    createdAt: AT,
    authorId: 'admin-1',
    authorLabel: 'agent',
  };
  const reply = {
    id: REPLY_ID,
    title: 'Hi',
    body: 'Hello',
    updatedAt: AT,
    updatedByLabel: 'agent',
  };
  const notes = {
    listMemberNotes: jest.fn(async () => ({ items: [note] })),
    addMemberNote: jest.fn(
      async (_userId: string, text: string, _actor: unknown, _a: unknown) => ({
        ...note,
        text,
      }),
    ),
    deleteMemberNote: jest.fn(async () => undefined),
    listSavedReplies: jest.fn(async () => ({ items: [reply] })),
    addSavedReply: jest.fn(
      async (input: { title: string; body: string }, _actor: unknown) => ({
        ...reply,
        ...input,
      }),
    ),
    updateSavedReply: jest.fn(
      async (_id: string, input: { title: string; body: string }) => ({
        ...reply,
        ...input,
      }),
    ),
    deleteSavedReply: jest.fn(async () => undefined),
  };
  const inbox = {
    getThread: jest.fn(async () => {
      throw new NotFoundException('Support thread not found.');
    }),
    unblockThread: jest.fn(async () => ({ changed: false })),
    assertThreadInScope: jest.fn(async () => undefined),
  };
  const activity = {
    append: jest.fn(async (_input: unknown) => undefined),
    appendRead: jest.fn(async (_input: unknown) => undefined),
  };
  // A Thai country admin unless the request says otherwise (`x-test-admin`).
  const scope = {
    resolveFromRequest: jest.fn(
      async (req: { headers: Record<string, string | undefined> }) =>
        ACCESS_BY_ADMIN[req.headers['x-test-admin'] ?? ''] ?? TH_ONLY,
    ),
  };

  beforeAll(async () => {
    const allow = {
      canActivate: (context: {
        switchToHttp(): { getRequest(): Record<string, unknown> };
      }) => {
        context.switchToHttp().getRequest().user = {
          sub: 'admin-1',
          username: 'agent',
        };
        return true;
      },
    };
    const controllers = inboxControllersInModuleOrder();
    expect(controllers).toHaveLength(2);
    const moduleRef = await Test.createTestingModule({
      controllers: controllers as never[],
      providers: [
        Reflector,
        { provide: SupportInboxNotesService, useValue: notes },
        { provide: SupportInboxService, useValue: inbox },
        { provide: AdminActivityService, useValue: activity },
        { provide: AdminScopeService, useValue: scope },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(allow)
      .overrideGuard(RolesGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => jest.clearAllMocks());

  const server = () => app.getHttpServer();

  describe('paths: a static segment is never a chat id', () => {
    it('GET saved-replies reaches the saved replies, not the chat view', async () => {
      await request(server())
        .get(ADMIN_V2_INBOX_SAVED_REPLIES_PATH)
        .expect(200, { items: [reply] });
      expect(inbox.getThread).not.toHaveBeenCalled();
    });

    it('DELETE saved-replies/block deletes a saved reply, never unblocks a chat', async () => {
      await request(server())
        .delete(adminV2InboxSavedReplyPath('block'))
        .set(AS_HQ)
        .expect(200, { ok: true });
      expect(notes.deleteSavedReply).toHaveBeenCalledWith('block');
      expect(inbox.unblockThread).not.toHaveBeenCalled();
    });
  });

  describe('notes', () => {
    it('GET answers 200 with the notes', async () => {
      await request(server())
        .get(adminV2InboxMemberNotesPath(MEMBER_ID))
        .expect(200, { items: [note] });
      expect(notes.listMemberNotes).toHaveBeenCalledWith(MEMBER_ID, TH_ONLY);
    });

    it('POST trims the words and answers 201 with the note', async () => {
      const res = await request(server())
        .post(adminV2InboxMemberNotesPath(MEMBER_ID))
        .send({ text: '  Called back  ' })
        .expect(201);
      expect(res.body).toEqual({ ...note, text: 'Called back' });
      expect(notes.addMemberNote).toHaveBeenCalledWith(
        MEMBER_ID,
        'Called back',
        { id: 'admin-1', label: 'agent' },
        TH_ONLY,
      );
    });

    it('POST takes exactly 1000 characters after trimming', async () => {
      await request(server())
        .post(adminV2InboxMemberNotesPath(MEMBER_ID))
        .send({ text: ` ${'x'.repeat(1000)} ` })
        .expect(201);
      expect(notes.addMemberNote.mock.calls[0]?.[1]).toHaveLength(1000);
    });

    it.each([
      ['no text', {}],
      ['empty text', { text: '' }],
      ['spaces only', { text: '    ' }],
      ['1001 characters', { text: 'x'.repeat(1001) }],
      ['a list', { text: ['a', 'b'] }],
      ['a number', { text: 42 }],
    ])(
      'POST refuses %s with 400 and the contract words, once, storing nothing',
      async (_label, body) => {
        const res = await request(server())
          .post(adminV2InboxMemberNotesPath(MEMBER_ID))
          .send(body)
          .expect(400);
        expect(res.body.message).toBe(ADMIN_V2_INBOX_NOTE_MESSAGE);
        expect(notes.addMemberNote).not.toHaveBeenCalled();
        expect(activity.append).not.toHaveBeenCalled();
      },
    );

    it('POST refuses another key with 400', async () => {
      const res = await request(server())
        .post(adminV2InboxMemberNotesPath(MEMBER_ID))
        .send({ text: 'Hi', authorId: 'someone-else' })
        .expect(400);
      expect(res.body.message).toBe('property authorId should not exist');
      expect(notes.addMemberNote).not.toHaveBeenCalled();
    });

    it('a 400 never echoes the note', async () => {
      const res = await request(server())
        .post(adminV2InboxMemberNotesPath(MEMBER_ID))
        .send({ text: `secret-${'x'.repeat(1000)}` })
        .expect(400);
      expect(JSON.stringify(res.body)).not.toContain('secret-');
    });

    it('DELETE answers 200 { ok: true }', async () => {
      await request(server())
        .delete(adminV2InboxMemberNotePath(MEMBER_ID, NOTE_ID))
        .expect(200, { ok: true });
      expect(notes.deleteMemberNote).toHaveBeenCalledWith(
        MEMBER_ID,
        NOTE_ID,
        TH_ONLY,
      );
    });

    it('a member outside the markets answers 404 with the contract words', async () => {
      notes.listMemberNotes.mockRejectedValueOnce(
        new NotFoundException(ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE),
      );
      const res = await request(server())
        .get(adminV2InboxMemberNotesPath(MEMBER_ID))
        .expect(404);
      expect(res.body).toMatchObject({
        statusCode: 404,
        message: ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE,
      });
      expect(activity.appendRead).not.toHaveBeenCalled();
    });
  });

  describe('saved replies', () => {
    it('POST trims both and answers 201 with the reply', async () => {
      const res = await request(server())
        .post(ADMIN_V2_INBOX_SAVED_REPLIES_PATH)
        .set(AS_HQ)
        .send({ title: '  Hi  ', body: '  Hello  ' })
        .expect(201);
      expect(res.body).toEqual({ ...reply, title: 'Hi', body: 'Hello' });
      expect(notes.addSavedReply).toHaveBeenCalledWith(
        { title: 'Hi', body: 'Hello' },
        { id: 'admin-1', label: 'agent' },
      );
    });

    it('POST takes a 60-character title and 5000-character words after trimming', async () => {
      await request(server())
        .post(ADMIN_V2_INBOX_SAVED_REPLIES_PATH)
        .set(AS_HQ)
        .send({ title: ` ${'t'.repeat(60)} `, body: ` ${'b'.repeat(5000)} ` })
        .expect(201);
    });

    it('PUT answers 200 with the changed reply', async () => {
      const res = await request(server())
        .put(adminV2InboxSavedReplyPath(REPLY_ID))
        .set(AS_HQ)
        .send({ title: 'New', body: ' Words ' })
        .expect(200);
      expect(res.body).toEqual({ ...reply, title: 'New', body: 'Words' });
      expect(notes.updateSavedReply).toHaveBeenCalledWith(
        REPLY_ID,
        { title: 'New', body: 'Words' },
        { id: 'admin-1', label: 'agent' },
      );
    });

    it.each([
      ['nothing', {}],
      ['no words', { title: 'Hi' }],
      ['no title', { body: 'Hello' }],
      ['a blank title', { title: '   ', body: 'Hello' }],
      ['blank words', { title: 'Hi', body: '   ' }],
      ['both empty', { title: '', body: '' }],
      ['a 61-character title', { title: 't'.repeat(61), body: 'Hello' }],
      ['5001-character words', { title: 'Hi', body: 'b'.repeat(5001) }],
      ['both too long', { title: 't'.repeat(61), body: 'b'.repeat(5001) }],
      ['a title list', { title: ['Hi'], body: 'Hello' }],
      ['numeric words', { title: 'Hi', body: 7 }],
    ])(
      'POST and PUT refuse %s with 400 and the contract words, once',
      async (_label, body) => {
        for (const send of [
          () =>
            request(server())
              .post(ADMIN_V2_INBOX_SAVED_REPLIES_PATH)
              .set(AS_HQ),
          () =>
            request(server())
              .put(adminV2InboxSavedReplyPath(REPLY_ID))
              .set(AS_HQ),
        ]) {
          const res = await send().send(body).expect(400);
          expect(res.body.message).toBe(ADMIN_V2_INBOX_SAVED_REPLY_MESSAGE);
        }
        expect(notes.addSavedReply).not.toHaveBeenCalled();
        expect(notes.updateSavedReply).not.toHaveBeenCalled();
      },
    );

    it('the 101st answers 409 with the contract words', async () => {
      notes.addSavedReply.mockRejectedValueOnce(
        new ConflictException(ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE),
      );
      const res = await request(server())
        .post(ADMIN_V2_INBOX_SAVED_REPLIES_PATH)
        .set(AS_HQ)
        .send({ title: 'Hi', body: 'Hello' })
        .expect(409);
      expect(res.body).toMatchObject({
        statusCode: 409,
        message: ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE,
      });
      expect(activity.append).not.toHaveBeenCalled();
    });

    it('an unknown reply answers 404 with the contract words', async () => {
      notes.updateSavedReply.mockRejectedValueOnce(
        new NotFoundException(ADMIN_V2_INBOX_SAVED_REPLY_NOT_FOUND_MESSAGE),
      );
      const res = await request(server())
        .put(adminV2InboxSavedReplyPath(REPLY_ID))
        .set(AS_HQ)
        .send({ title: 'Hi', body: 'Hello' })
        .expect(404);
      expect(res.body.message).toBe(
        ADMIN_V2_INBOX_SAVED_REPLY_NOT_FOUND_MESSAGE,
      );
    });

    // Founder decision 3B (6 Nov 2026): head office alone changes them.
    it.each([['th'], ['sea']])(
      'a %s admin reads the replies but every change answers 403 GLOBAL_SETTING_COUNTRY_SCOPED in the envelope, saving nothing',
      async (admin) => {
        await request(server())
          .get(ADMIN_V2_INBOX_SAVED_REPLIES_PATH)
          .set({ 'x-test-admin': admin })
          .expect(200, { items: [reply] });
        for (const send of [
          () => request(server()).post(ADMIN_V2_INBOX_SAVED_REPLIES_PATH),
          () => request(server()).put(adminV2InboxSavedReplyPath(REPLY_ID)),
          () => request(server()).delete(adminV2InboxSavedReplyPath(REPLY_ID)),
        ]) {
          const res = await send()
            .set({ 'x-test-admin': admin })
            .send({ title: 'Hi', body: 'Hello' })
            .expect(403);
          expect(res.body).toMatchObject({
            statusCode: 403,
            code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
            message:
              'This setting applies to every country, so only head office can change it. Nothing was saved.',
          });
        }
        expect(notes.addSavedReply).not.toHaveBeenCalled();
        expect(notes.updateSavedReply).not.toHaveBeenCalled();
        expect(notes.deleteSavedReply).not.toHaveBeenCalled();
        expect(activity.append).not.toHaveBeenCalled();
      },
    );

    it('DELETE answers 200 { ok: true }', async () => {
      await request(server())
        .delete(adminV2InboxSavedReplyPath(REPLY_ID))
        .set(AS_HQ)
        .expect(200, { ok: true });
      expect(notes.deleteSavedReply).toHaveBeenCalledWith(REPLY_ID);
    });
  });
});
