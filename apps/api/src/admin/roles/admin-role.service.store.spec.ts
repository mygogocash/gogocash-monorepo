import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  ADMIN_V2_CUSTOM_ROLE_PERMISSIONS,
  ADMIN_V2_ROLE_BUILT_IN_MESSAGE,
  ADMIN_V2_ROLE_NOT_FOUND_MESSAGE,
} from '@gogocash/contracts';
import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { AdminRoleService } from './admin-role.service';
import { MongoAdminRolesAdapter } from './admin-roles.mongo.adapter';
import { fakeAdminRolesStore } from './testing/fake-admin-roles-store';

/**
 * #6402 Part 18: the role service's edit and delete, run in CI over the
 * in-memory roles store through the real MongoDB adapter. The store reads
 * each filter, so the service's reads of the role by its id are checked
 * here, not only the writes that follow them.
 */
const PERMISSION = ADMIN_V2_CUSTOM_ROLE_PERMISSIONS[0];

describe('AdminRoleService over the in-memory roles store (#6402 Part 18)', () => {
  const store = fakeAdminRolesStore();
  const service = new AdminRoleService(
    new MongoAdminRolesAdapter(
      store.roleModel as never,
      store.userAdminModel as never,
    ),
    new MongoTransactionAdapter(store.connection as never),
  );
  const record = jest.fn(async (_role: unknown, _session: unknown) => {});

  const catalog = () =>
    store
      .storedRoles()
      .map((row) => ({ roleId: row.roleId, label: row.label }))
      .sort((a, b) => String(a.roleId).localeCompare(String(b.roleId)));

  beforeEach(() => {
    store.clear();
    record.mockClear();
    store.insertRoles([
      {
        _id: new Types.ObjectId('18ac00000000000000000011'),
        roleId: 'admin',
        label: 'Admin',
        description: '',
        system: true,
        permissions: [],
      },
      {
        _id: new Types.ObjectId('18ac00000000000000000012'),
        roleId: 'ops_lead',
        label: 'Ops Lead',
        description: 'Country ops',
        system: false,
        permissions: [PERMISSION],
      },
    ]);
  });

  it('update > given a custom role > then it reads that role, writes the change and records it once', async () => {
    const role = await service.update(
      ' ops_lead ',
      { label: 'Ops Head' },
      record,
    );

    expect(role).toMatchObject({ id: 'ops_lead', label: 'Ops Head' });
    expect(catalog()).toEqual([
      { roleId: 'admin', label: 'Admin' },
      { roleId: 'ops_lead', label: 'Ops Head' },
    ]);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('update > given a built-in or an id no row holds > then it refuses and writes nothing', async () => {
    await expect(
      service.update('admin', { label: 'Nope' }, record),
    ).rejects.toThrow(new BadRequestException(ADMIN_V2_ROLE_BUILT_IN_MESSAGE));
    await expect(
      service.update('missing', { label: 'Nope' }, record),
    ).rejects.toThrow(new NotFoundException(ADMIN_V2_ROLE_NOT_FOUND_MESSAGE));

    expect(catalog()).toEqual([
      { roleId: 'admin', label: 'Admin' },
      { roleId: 'ops_lead', label: 'Ops Lead' },
    ]);
    expect(record).not.toHaveBeenCalled();
  });

  it('remove > given a custom role no admin holds > then it reads that role, deletes it and records it once', async () => {
    await expect(service.remove(' ops_lead ', record)).resolves.toBeDefined();

    expect(catalog()).toEqual([{ roleId: 'admin', label: 'Admin' }]);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('remove > given a built-in or an id no row holds > then it refuses and deletes nothing', async () => {
    await expect(service.remove('admin', record)).rejects.toThrow(
      new BadRequestException(ADMIN_V2_ROLE_BUILT_IN_MESSAGE),
    );
    await expect(service.remove('missing', record)).rejects.toThrow(
      new NotFoundException(ADMIN_V2_ROLE_NOT_FOUND_MESSAGE),
    );

    expect(catalog()).toEqual([
      { roleId: 'admin', label: 'Admin' },
      { roleId: 'ops_lead', label: 'Ops Lead' },
    ]);
    expect(record).not.toHaveBeenCalled();
  });
});
