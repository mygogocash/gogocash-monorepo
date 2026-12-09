import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { REJECTION_REASON_PORT_PROVIDER } from 'src/involve/rejection-reason.mongo.adapter';
import { RejectionReasonService } from 'src/involve/rejection-reason.service';
import {
  RejectionReasonNoteMap,
  RejectionReasonNoteMapSchema,
} from 'src/involve/schemas/rejection-reason-note-map.schema';
import {
  UnmappedRejectionNote,
  UnmappedRejectionNoteSchema,
} from 'src/involve/schemas/unmapped-rejection-note.schema';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import type { Row } from '../brand-grouping/testing/recorded-effects';
import { rejectCalls } from '../brand-grouping/testing/recording-kit';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminRoleRecord } from '../roles/admin-role.schema';
import { AdminRoleModule } from '../roles/admin-role.module';
import { BUILT_IN_ADMIN_ROLES } from '../roles/built-in-admin-roles';
import { AdminRegion } from '../scope/admin-region.schema';
import { SEA_ADMIN_REGION } from '../scope/admin-geo-scope';
import { AdminScopeModule } from '../scope/admin-scope.module';
import {
  SEEDED_AT,
  fixedId,
  lowId,
  useIdentityApp,
  withInstalled,
  type Install,
} from '../testing/admin-identity-recording';
import { ADMIN_ACCOUNTS_PORT_PROVIDER } from '../user-admin/admin-accounts.mongo.adapter';
import {
  UserAdmin,
  UserAdminSchema,
} from '../user-admin/schemas/user-admin.schema';
import { RejectionReasonsAdminController } from './rejection-reasons-admin.controller';

/**
 * #6402 Part 13a: the three rejection-reason routes, recorded on today's
 * code before Part 14 moves the controller's admin-label read (`useradmins`,
 * by id, email or username) behind the admin accounts port:
 * - `GET /admin/rejection-reasons/unmapped`: head office only (the scope
 *   from the claims, or from the stored admin when the claims carry none),
 *   the limit bounds, the open-note list;
 * - `GET /admin/rejection-reasons/mapped`: the saved note types, the list
 *   rows they came from and each saver's label;
 * - `POST /admin/rejection-reasons/map`: approver plus `conversion:manage`
 *   (rank, the claims' permissions or the custom-role catalog), the save,
 *   the closing of the list rows and the audit row.
 *
 * THE APP. The real controller, `RejectionReasonService` (the note
 * collections belong to Involve and are recorded because the routes read
 * and write them), the scope and role modules and the audit service, on the
 * real models. The auth guard is replaced, so a step's claims are its
 * `caller`; the real `RolesGuard` runs (its catalog read is recorded).
 *
 * THE DECOYS.
 * - Scope: a twin of admin 2 with a country scope is stored first, so a
 *   stored-admin read that lost its `_id` clause refuses head office.
 * - Labels, one `$or` branch each: admin 10 is named by its id only, admin 11
 *   by its email only, admin 12 by its username only (each lacks the other
 *   two values), and admin 15 matches no saver. Admin 13 has no email (the
 *   username labels it), admin 14 has blank texts (no label).
 * - Roles: the catalog holds a custom role with the permission (stored
 *   first), one without it, and a system row with a custom id that holds
 *   it, so a catalog read that lost `system: false` or `roleId` grants.
 * - Lists: a closed note seen last is never listed; the open notes and the
 *   saves are stored out of time order, so a dropped sort shows.
 * - The save: list rows of another note stay open.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const adminId = (n: number) => fixedId(1, n);
const hex = (n: number) => adminId(n).toHexString();
const hoursBefore = (hours: number) =>
  new Date(SEEDED_AT.getTime() + (240 - hours) * 3_600_000);

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: UserAdmin.name, schema: UserAdminSchema },
      { name: UnmappedRejectionNote.name, schema: UnmappedRejectionNoteSchema },
      {
        name: RejectionReasonNoteMap.name,
        schema: RejectionReasonNoteMapSchema,
      },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
    AdminScopeModule,
    AdminRoleModule,
  ],
  controllers: [RejectionReasonsAdminController],
  providers: [
    RejectionReasonService,
    REJECTION_REASON_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    // #6402 Part 14: the controller's admin accounts port (saver labels).
    ADMIN_ACCOUNTS_PORT_PROVIDER,
  ],
})
class RejectionReasonsRecordedModule {}

function adminRow(n: number, row: Row = {}): Row {
  return {
    _id: adminId(n),
    username: `Synthetic Admin ${n}`,
    email: `admin-${n}@example.invalid`,
    password: 'not-a-password-hash',
    role: 'viewer',
    session_version: 0,
    scope: { kind: 'hq' },
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/** A stored row with `keys` left out (not `undefined`: the driver stores null). */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

const ADMINS: Row[] = [
  // The twin of admin 2, stored first, with a country scope.
  adminRow(1, {
    username: 'Synthetic Admin 2',
    email: 'admin-2-twin@example.invalid',
    scope: { kind: 'country', countryCodes: ['TH'] },
  }),
  adminRow(2),
  adminRow(3, { scope: { kind: 'country', countryCodes: ['TH'] } }),
  adminRow(10, {
    email: 'label-by-id@example.invalid',
    username: 'Label By Id',
  }),
  adminRow(11, {
    email: 'label-by-email@example.invalid',
    username: 'Label By Email',
  }),
  adminRow(12, {
    email: 'label-by-username@example.invalid',
    username: 'label_by_username',
  }),
  without(adminRow(13, { username: 'no_email_saver' }), 'email'),
  adminRow(14, { email: '   ', username: '  ' }),
  adminRow(15, {
    email: 'unrelated@example.invalid',
    username: 'unrelated_admin',
  }),
];

function regionRow(n: number, row: Row): Row {
  return {
    _id: fixedId(4, n),
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const REGIONS: Row[] = [
  regionRow(1, {
    slug: SEA_ADMIN_REGION.slug,
    label: SEA_ADMIN_REGION.label,
    countryCodes: [...SEA_ADMIN_REGION.countryCodes],
  }),
  regionRow(2, {
    slug: 'north',
    label: 'Synthetic North',
    countryCodes: ['TH'],
  }),
];

function roleRow(n: number, row: Row): Row {
  return {
    _id: fixedId(5, n),
    description: '',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const ROLES: Row[] = [
  ...BUILT_IN_ADMIN_ROLES.map((role, index) =>
    roleRow(index + 1, {
      roleId: role.id,
      label: role.label,
      description: role.description,
      system: true,
      permissions: [...role.permissions],
    }),
  ),
  roleRow(20, {
    roleId: 'ops_lead',
    label: 'Synthetic Ops Lead',
    system: false,
    permissions: ['conversion:manage'],
  }),
  roleRow(21, {
    roleId: 'ops_viewer',
    label: 'Synthetic Ops Viewer',
    system: false,
    permissions: ['brands:manage'],
  }),
  roleRow(22, {
    roleId: 'ops_shadow',
    label: 'Synthetic System Shadow',
    system: true,
    permissions: ['conversion:manage'],
  }),
];

function noteRow(n: number, row: Row): Row {
  return {
    _id: fixedId(6, n),
    sample_note: `Synthetic note ${n}`,
    source: 'involve',
    sightings: 1,
    first_seen_at: hoursBefore(48),
    last_seen_at: hoursBefore(12),
    open: true,
    example_conversion_ids: [],
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const NOTES: Row[] = [
  noteRow(1, {
    note_key: 'partner says fraud',
    sample_note: 'Partner says fraud.',
    last_seen_at: hoursBefore(2),
    sightings: 3,
    example_conversion_ids: [1001, 'not a number', 1002],
  }),
  noteRow(2, {
    note_key: 'shop could not find order',
    sample_note: 'Shop could not find order',
    last_seen_at: hoursBefore(1),
    sightings: 'n/a',
  }),
  without(
    noteRow(3, {
      note_key: 'old note',
      sample_note: 'Old note',
      last_seen_at: hoursBefore(30),
    }),
    'source',
    'example_conversion_ids',
  ),
  // Closed and seen last: never on the open list.
  noteRow(4, {
    note_key: 'closed recently',
    open: false,
    last_seen_at: hoursBefore(0),
  }),
  // The list rows the saved types came from.
  noteRow(5, {
    note_key: 'item not eligible',
    sample_note: 'Item not eligible.',
    open: false,
    sightings: 4,
    last_seen_at: hoursBefore(10),
  }),
  without(
    noteRow(6, {
      note_key: 'customer cancelled',
      sample_note: '   ',
      open: false,
      sightings: '7',
      last_seen_at: hoursBefore(11),
    }),
    'source',
  ),
  noteRow(7, {
    note_key: 'duplicate order',
    sample_note: 'Duplicate order',
    source: 'optimise',
    sightings: 2,
    last_seen_at: hoursBefore(20),
  }),
  noteRow(8, {
    note_key: 'order was returned',
    sample_note: 'Order was returned.',
    last_seen_at: hoursBefore(25),
  }),
];

function savedRow(n: number, row: Row): Row {
  return {
    _id: fixedId(7, n),
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const SAVED: Row[] = [
  savedRow(1, {
    note_key: 'item not eligible',
    type: 'item_no_earn',
    mapped_by: hex(10),
    mapped_at: hoursBefore(1),
  }),
  savedRow(2, {
    note_key: 'customer cancelled',
    type: 'cancelled_or_returned',
    mapped_by: 'label-by-email@example.invalid',
    mapped_at: hoursBefore(3),
  }),
  savedRow(3, {
    note_key: 'duplicate order',
    type: 'repeat',
    mapped_by: 'label_by_username',
    mapped_at: hoursBefore(2),
  }),
  savedRow(4, {
    note_key: 'legacy type',
    type: 'not_a_type_any_more',
    mapped_by: hex(10),
    mapped_at: hoursBefore(0.5),
  }),
  savedRow(5, {
    note_key: 'spaced saver',
    type: 'shop_decided',
    mapped_by: ' label-by-email@example.invalid ',
    mapped_at: hoursBefore(4),
  }),
  savedRow(6, {
    note_key: 'saver with no email',
    type: 'another_link',
    mapped_by: 'no_email_saver',
    mapped_at: hoursBefore(5),
  }),
  savedRow(7, {
    note_key: 'saver with blank texts',
    type: 'shop_cant_find',
    mapped_by: hex(14),
    mapped_at: hoursBefore(6),
  }),
  savedRow(8, {
    note_key: 'saved at as text',
    type: 'repeat',
    mapped_by: 'unknown_saver',
    mapped_at: '2099-10-01T00:00:00.000Z',
  }),
  savedRow(9, {
    note_key: 'saver left blank',
    type: 'repeat',
    mapped_by: '',
    mapped_at: hoursBefore(7),
  }),
  without(
    savedRow(10, {
      note_key: 'saver never stored',
      type: 'repeat',
      mapped_at: hoursBefore(8),
    }),
    'mapped_by',
  ),
];

/** Admin 2, an approver at head office, unless a step says otherwise. */
const caller: Row = {
  sub: hex(2),
  typ: 'admin_access',
  session_channel: 'web',
  email: 'admin-2@example.invalid',
  username: 'Synthetic Admin 2',
  role: 'approver',
  session_version: 0,
  scope: { kind: 'hq' },
};

const COUNTRY_SCOPE = { kind: 'country', countryCodes: ['TH'] };

const list = (route: 'unmapped' | 'mapped', query = ''): RecordedRequest => ({
  method: 'GET',
  path: `/admin/rejection-reasons/${route}${query}`,
});

const map = (body: Row): RecordedRequest => ({
  method: 'POST',
  path: '/admin/rejection-reasons/map',
  body,
});

describeLocalMongo(
  'the rejection-reason routes, recorded on real MongoDB',
  () => {
    const app = useIdentityApp('admin-rejection-reasons', baseMongoUri!, {
      module: RejectionReasonsRecordedModule,
      guards: [AuthAdminGuard],
      caller,
      recorded: (collectionOf) => [
        collectionOf(UserAdmin.name),
        collectionOf(UnmappedRejectionNote.name),
        collectionOf(RejectionReasonNoteMap.name),
        collectionOf(AdminRegion.name),
        collectionOf(AdminRoleRecord.name),
        collectionOf(AdminActivityEvent.name),
      ],
      upserted: (collectionOf) => [collectionOf(RejectionReasonNoteMap.name)],
      seeds: (collectionOf) => ({
        [collectionOf(UserAdmin.name)]: ADMINS,
        [collectionOf(UnmappedRejectionNote.name)]: NOTES,
        [collectionOf(RejectionReasonNoteMap.name)]: SAVED,
        [collectionOf(AdminRegion.name)]: REGIONS,
        [collectionOf(AdminRoleRecord.name)]: ROLES,
      }),
    });

    /** The nth audit append rejects, as a store that is down does. */
    const auditWriteFails: Install = () => {
      const spy = rejectCalls(
        app.connection().model(AdminActivityEvent.name),
        'create',
        [1],
      );
      return () => spy.mockRestore();
    };

    describe('GET unmapped: the limit and the open notes', () => {
      app.step(
        '100-head-office-lists-the-open-notes-newest-first',
        list('unmapped'),
      );
      app.step(
        '101-a-limit-of-two-keeps-the-two-newest',
        list('unmapped', '?limit=2'),
      );
      app.step(
        '102-a-limit-of-zero-is-raised-to-one',
        list('unmapped', '?limit=0'),
      );
      app.step(
        '103-a-negative-limit-is-raised-to-one',
        list('unmapped', '?limit=-5'),
      );
      app.step(
        '104-a-limit-over-five-hundred-is-capped',
        list('unmapped', '?limit=501'),
      );
      app.step(
        '105-a-limit-that-is-not-a-number-falls-back-to-a-hundred',
        list('unmapped', '?limit=many'),
      );
      app.step(
        '106-a-fractional-limit-keeps-its-whole-part',
        list('unmapped', '?limit=2.9'),
      );
      app.step('107-no-open-notes-is-an-empty-list', list('unmapped'), {
        world: (collectionOf) => ({
          [collectionOf(UnmappedRejectionNote.name)]: NOTES.filter(
            (row) => row.open === false,
          ),
        }),
      });
      app.step('108-the-open-note-read-fails', list('unmapped'), {
        around: withInstalled(app.failOn(UnmappedRejectionNote, 'find')),
      });
    });

    describe('GET unmapped: head office only', () => {
      app.step('110-a-country-admin-is-refused', list('unmapped'), {
        as: { scope: COUNTRY_SCOPE },
      });
      app.step('111-a-region-admin-is-refused', list('unmapped'), {
        as: { scope: { kind: 'region', regionIds: ['north'] } },
      });
      app.step(
        '112-an-unknown-scope-kind-reads-as-head-office',
        list('unmapped'),
        { as: { scope: { kind: 'planet' } } },
      );
      app.step(
        '113-claims-with-no-scope-read-the-stored-admin',
        list('unmapped'),
        { as: { scope: undefined } },
      );
      app.step('114-a-stored-country-admin-is-refused', list('unmapped'), {
        as: { scope: undefined, sub: hex(3) },
      });
      app.step(
        '115-an-unknown-stored-admin-below-every-id-reads-as-head-office',
        list('unmapped'),
        { as: { scope: undefined, sub: lowId(1).toHexString() } },
      );
      app.step(
        '116-claims-with-no-scope-and-no-subject-read-as-head-office',
        list('unmapped'),
        { as: { scope: undefined, sub: undefined } },
      );
      app.step(
        '117-a-custom-role-is-refused-on-a-viewer-route',
        list('unmapped'),
        { as: { role: 'ops_lead' } },
      );
      app.step('118-the-region-read-fails', list('unmapped'), {
        around: withInstalled(app.failOn(AdminRegion, 'find')),
      });
      app.step('119-the-stored-admin-read-fails', list('unmapped'), {
        as: { scope: undefined },
        around: withInstalled(app.failOn(UserAdmin, 'findById')),
      });
    });

    describe('GET mapped', () => {
      app.step(
        '200-head-office-lists-the-saved-types-with-each-saver-label',
        list('mapped'),
      );
      app.step(
        '201-a-limit-of-two-keeps-the-two-newest-saves',
        list('mapped', '?limit=2'),
      );
      app.step(
        '202-savers-with-no-id-are-read-by-email-and-username-only',
        list('mapped'),
        {
          world: (collectionOf) => ({
            [collectionOf(RejectionReasonNoteMap.name)]: SAVED.filter(
              (row) =>
                typeof row.mapped_by === 'string' &&
                !/^[0-9a-f]{24}$/.test(row.mapped_by.trim()),
            ),
          }),
        },
      );
      app.step('203-no-saved-types-skips-the-other-two-reads', list('mapped'), {
        world: (collectionOf) => ({
          [collectionOf(RejectionReasonNoteMap.name)]: [],
        }),
      });
      app.step('204-a-country-admin-is-refused', list('mapped'), {
        as: { scope: COUNTRY_SCOPE },
      });
      app.step('205-the-saved-type-read-fails', list('mapped'), {
        around: withInstalled(app.failOn(RejectionReasonNoteMap, 'find')),
      });
      app.step('206-the-list-row-read-fails', list('mapped'), {
        around: withInstalled(app.failOn(UnmappedRejectionNote, 'find')),
      });
      app.step('207-the-saver-label-read-fails', list('mapped'), {
        around: withInstalled(app.failOn(UserAdmin, 'find')),
      });
      app.step(
        '208-a-saver-with-an-email-and-no-username-is-labelled-by-email',
        list('mapped'),
        {
          world: (collectionOf) => ({
            [collectionOf(UserAdmin.name)]: [
              ...ADMINS,
              without(
                adminRow(16, {
                  email: 'label-without-username@example.invalid',
                }),
                'username',
              ),
            ],
            [collectionOf(RejectionReasonNoteMap.name)]: [
              savedRow(11, {
                note_key: 'saver with no username',
                type: 'repeat',
                mapped_by: 'label-without-username@example.invalid',
                mapped_at: hoursBefore(1),
              }),
            ],
          }),
        },
      );
      app.step(
        '209-a-list-row-with-no-sample-and-no-count-reads-as-null-and-zero',
        list('mapped'),
        {
          world: (collectionOf) => ({
            [collectionOf(UnmappedRejectionNote.name)]: [
              without(
                noteRow(9, {
                  note_key: 'bare list row',
                  open: false,
                  sightings: 'n/a',
                }),
                'sample_note',
              ),
            ],
            [collectionOf(RejectionReasonNoteMap.name)]: [
              savedRow(12, {
                note_key: 'bare list row',
                type: 'repeat',
                mapped_by: hex(2),
                mapped_at: hoursBefore(1),
              }),
            ],
          }),
        },
      );
    });

    describe('POST map: the save', () => {
      app.step(
        '300-an-approver-saves-a-type-for-a-new-note',
        map({ note: 'Order Was Returned.', type: 'cancelled_or_returned' }),
      );
      app.step(
        '301-changing-a-saved-type-answers-the-previous-type',
        map({ note: 'Item not eligible', type: 'shop_decided' }),
      );
      app.step(
        '302-a-previous-type-that-is-no-longer-valid-answers-null',
        map({ note: 'legacy type', type: 'repeat' }),
      );
      app.step(
        '303-a-multi-line-note-is-keyed-by-its-first-line',
        map({ note: 'Duplicate   ORDER...\nsecond line', type: 'repeat' }),
      );
      app.step(
        '304-a-note-of-only-spaces-is-refused',
        map({ note: '   ', type: 'repeat' }),
      );
      app.step(
        '305-a-note-of-only-dots-is-refused',
        map({ note: '...', type: 'repeat' }),
      );
      app.step(
        '306-an-empty-note-is-refused-by-the-pipe',
        map({ note: '', type: 'repeat' }),
      );
      app.step(
        '307-an-unknown-type-is-refused-by-the-pipe',
        map({ note: 'Partner says fraud', type: 'made_up_type' }),
      );
      app.step(
        '308-a-note-over-a-thousand-characters-is-refused-by-the-pipe',
        map({ note: 'n'.repeat(1001), type: 'repeat' }),
      );
      app.step(
        '309-a-body-with-an-unknown-field-is-refused-by-the-pipe',
        map({ note: 'Partner says fraud', type: 'repeat', open: true }),
      );
      app.step(
        '310-the-saved-type-write-fails',
        map({ note: 'Order Was Returned.', type: 'cancelled_or_returned' }),
        {
          around: withInstalled(
            app.failOn(RejectionReasonNoteMap, 'findOneAndUpdate'),
          ),
        },
      );
      app.step(
        '311-the-list-row-write-fails-after-the-save',
        map({ note: 'Order Was Returned.', type: 'cancelled_or_returned' }),
        {
          around: withInstalled(
            app.failOn(UnmappedRejectionNote, 'updateMany'),
          ),
        },
      );
      app.step(
        '312-the-audit-row-write-fails-after-both-writes',
        map({ note: 'Order Was Returned.', type: 'cancelled_or_returned' }),
        { around: withInstalled(auditWriteFails) },
      );
      app.step(
        '313-an-actor-with-no-username-is-labelled-by-email',
        map({ note: 'Order Was Returned.', type: 'cancelled_or_returned' }),
        { as: { username: undefined } },
      );
    });

    describe('POST map: who may save', () => {
      const save = map({ note: 'Partner says fraud', type: 'shop_decided' });
      app.step('320-a-viewer-is-refused', save, { as: { role: 'viewer' } });
      app.step('321-a-support-admin-is-refused', save, {
        as: { role: 'support' },
      });
      app.step('322-a-superadmin-may-save', save, {
        as: { role: 'superadmin' },
      });
      app.step('323-the-admin-page-admin-role-may-save', save, {
        as: { role: 'admin' },
      });
      app.step('324-the-accountant-is-refused', save, {
        as: { role: 'accountant' },
      });
      app.step(
        '325-a-custom-role-with-the-permission-in-its-claims-may-save',
        save,
        { as: { role: 'ops_unlisted', permissions: ['conversion:manage'] } },
      );
      app.step('326-claims-without-the-permission-narrow-a-custom-role', save, {
        as: { role: 'ops_lead', permissions: ['brands:manage'] },
      });
      app.step(
        '327-a-custom-role-with-the-permission-in-the-catalog-may-save',
        save,
        { as: { role: 'ops_lead' } },
      );
      app.step(
        '328-an-empty-claims-permission-list-falls-back-to-the-catalog',
        save,
        { as: { role: 'ops_lead', permissions: [] } },
      );
      app.step(
        '329-a-custom-role-whose-catalog-lacks-the-permission-is-refused',
        save,
        { as: { role: 'ops_viewer' } },
      );
      app.step('330-a-system-row-with-a-custom-id-grants-nothing', save, {
        as: { role: 'ops_shadow' },
      });
      app.step('331-a-custom-role-missing-from-the-catalog-is-refused', save, {
        as: { role: 'ops_unlisted' },
      });
      app.step('332-a-country-admin-is-refused', save, {
        as: { scope: COUNTRY_SCOPE },
      });
      app.step('333-claims-with-no-subject-are-refused', save, {
        as: { sub: undefined },
      });
      app.step(
        '334-a-claims-permission-list-with-no-text-falls-back-to-the-catalog',
        save,
        { as: { role: 'ops_lead', permissions: [7] } },
      );
    });
  },
);
