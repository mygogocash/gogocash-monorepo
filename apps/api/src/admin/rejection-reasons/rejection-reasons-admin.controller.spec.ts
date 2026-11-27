import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';

import { RejectionNoteMapError } from 'src/involve/rejection-reason.service';
import { RejectionReasonsAdminController } from './rejection-reasons-admin.controller';
import { MongoAdminAccountsAdapter } from '../user-admin/admin-accounts.mongo.adapter';

const HQ = { scope: { kind: 'all' }, countrySet: 'all' as const };
const TH = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

function leanExec<T>(value: T) {
  return { lean: () => ({ exec: () => Promise.resolve(value) }) };
}

function makeController(access: unknown = HQ) {
  const rejectionReasons = {
    listOpen: jest.fn().mockResolvedValue([{ note_key: 'n' }]),
    listMapped: jest.fn().mockResolvedValue([
      {
        note_key: 'weird partner wording',
        sample_note: 'Weird partner wording',
        source: 'involve',
        type: 'item_no_earn',
        mapped_by: 'admin-1',
        mapped_at: new Date('2026-10-20T07:00:00.000Z'),
        sightings: 3,
      },
    ]),
    mapNote: jest.fn().mockResolvedValue({
      note_key: 'weird partner wording',
      type: 'item_no_earn',
      previous_type: null,
    }),
  };
  const adminScope = {
    resolveFromRequest: jest.fn().mockResolvedValue(access),
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const userAdminModel = {
    find: jest.fn().mockReturnValue(
      leanExec([
        {
          _id: 'admin-1',
          email: 'admin@gogocash.co',
          username: 'ops',
        },
      ]),
    ),
  };
  return {
    rejectionReasons,
    adminActivity,
    userAdminModel,
    controller: new RejectionReasonsAdminController(
      rejectionReasons as never,
      adminScope as never,
      adminActivity as never,
      new MongoAdminAccountsAdapter(userAdminModel as never),
    ),
  };
}

const request = (
  user: Record<string, unknown> = { sub: 'admin-1', username: 'ops' },
) => ({ user }) as never;

describe('RejectionReasonsAdminController (#3131 / #4201)', () => {
  it('lists open notes for HQ, passing a numeric limit through', async () => {
    const { controller, rejectionReasons } = makeController();

    await expect(controller.listUnmapped(request(), '25')).resolves.toEqual({
      items: [{ note_key: 'n' }],
    });
    expect(rejectionReasons.listOpen).toHaveBeenCalledWith(25);

    await controller.listUnmapped(request(), 'abc');
    expect(rejectionReasons.listOpen).toHaveBeenLastCalledWith(undefined);
  });

  it('lists saved notes with admin labels for HQ (#4201)', async () => {
    const { controller, rejectionReasons, userAdminModel } = makeController();

    await expect(controller.listMapped(request(), '10')).resolves.toEqual({
      items: [
        {
          note_key: 'weird partner wording',
          sample_note: 'Weird partner wording',
          source: 'involve',
          type: 'item_no_earn',
          mapped_by: 'admin-1',
          mapped_by_label: 'admin@gogocash.co',
          mapped_at: '2026-10-20T07:00:00.000Z',
          sightings: 3,
        },
      ],
    });
    expect(rejectionReasons.listMapped).toHaveBeenCalledWith(10);
    expect(userAdminModel.find).toHaveBeenCalled();
  });

  it('refuses a country-scoped admin on every route', async () => {
    const { controller, rejectionReasons, adminActivity } = makeController(TH);

    await expect(controller.listUnmapped(request())).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(controller.listMapped(request())).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      controller.mapNote({ note: 'x', type: 'other' }, request()),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(rejectionReasons.listOpen).not.toHaveBeenCalled();
    expect(rejectionReasons.listMapped).not.toHaveBeenCalled();
    expect(rejectionReasons.mapNote).not.toHaveBeenCalled();
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it('maps a note and writes it to the activity log', async () => {
    const { controller, rejectionReasons, adminActivity } = makeController();

    const result = await controller.mapNote(
      { note: 'Weird partner wording', type: 'item_no_earn' },
      request(),
    );

    expect(result).toEqual({
      note_key: 'weird partner wording',
      type: 'item_no_earn',
      previous_type: null,
    });
    expect(rejectionReasons.mapNote).toHaveBeenCalledWith({
      note: 'Weird partner wording',
      type: 'item_no_earn',
      actorId: 'admin-1',
    });
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_type: 'admin',
        actor_id: 'admin-1',
        actor_label: 'ops',
        action: 'rejection_reason.note_mapped',
        entity_type: 'rejection_reason_note',
        entity_id: 'weird partner wording',
        metadata: { type: 'item_no_earn', previous_type: null },
      }),
    );
  });

  it('answers 400 for an invalid note or type, and logs nothing', async () => {
    const { controller, rejectionReasons, adminActivity } = makeController();
    rejectionReasons.mapNote.mockRejectedValue(
      new RejectionNoteMapError('note_required'),
    );

    await expect(
      controller.mapNote({ note: '  ', type: 'other' }, request()),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it('refuses a session with no admin identity before writing', async () => {
    const { controller, rejectionReasons } = makeController();

    await expect(
      controller.mapNote({ note: 'x', type: 'other' }, request({})),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(rejectionReasons.mapNote).not.toHaveBeenCalled();
  });
});
