import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  ADMIN_V2_CUSTOM_ROLE_PERMISSIONS,
  ADMIN_V2_ROLE_BUILT_IN_MESSAGE,
  ADMIN_V2_ROLE_IN_USE_MESSAGE,
  ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE,
  ADMIN_V2_ROLE_NOT_FOUND_MESSAGE,
  ADMIN_V2_ROLE_PERMISSIONS_MESSAGE,
} from '@gogocash/contracts';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';

import { AdminRoleService } from './admin-role.service';
import { MongoAdminRolesAdapter } from './admin-roles.mongo.adapter';
import { permissionsForAdminRole } from './built-in-admin-roles';

describe('AdminRoleService', () => {
  const find = jest.fn();
  const findOne = jest.fn();
  const updateOne = jest.fn();
  const create = jest.fn();
  const exists = jest.fn();
  const findOneAndUpdate = jest.fn();
  const deleteOne = jest.fn();
  const aggregate = jest.fn();
  const selectLean = jest.fn();

  const roleModel = {
    find,
    findOne,
    updateOne,
    create,
    exists,
    findOneAndUpdate,
    deleteOne,
  };

  const userAdminModel = { aggregate };

  // #5862 R-M2: every catalog change runs in one transaction with its
  // activity row; the work runs once here, as Mongo runs it without a retry.
  const session = {
    withTransaction: jest.fn(async (work: () => Promise<unknown>) => {
      await work();
    }),
    endSession: jest.fn(async () => undefined),
  };
  const connection = { startSession: jest.fn(async () => session) };
  const recordedSessions: unknown[] = [];
  const record = jest.fn(async (_role: unknown, tx: unknown) => {
    if (tx && typeof tx === 'object' && 'kind' in tx) {
      recordedSessions.push(mongoSessionOf(tx as never));
    }
  });

  const service = new AdminRoleService(
    new MongoAdminRolesAdapter(roleModel as never, userAdminModel as never),
    new MongoTransactionAdapter(connection as never),
  );

  beforeEach(() => {
    find.mockReset();
    findOne.mockReset();
    updateOne.mockReset();
    create.mockReset();
    exists.mockReset();
    findOneAndUpdate.mockReset();
    deleteOne.mockReset();
    aggregate.mockReset();
    selectLean.mockReset();
    record.mockReset();
    recordedSessions.length = 0;
    record.mockImplementation(async (_role: unknown, tx: unknown) => {
      if (tx && typeof tx === 'object' && 'kind' in tx) {
        recordedSessions.push(mongoSessionOf(tx as never));
      }
    });
    session.withTransaction.mockClear();
    session.endSession.mockClear();
    connection.startSession.mockClear();
    aggregate.mockResolvedValue([]);
    find.mockReturnValue({
      sort: () => ({
        lean: () => ({ exec: () => Promise.resolve([]) }),
      }),
    });
  });

  it('list > given only built-ins in Mongo > then it returns the in-code catalog with adminCount', async () => {
    find.mockReturnValue({
      sort: () => ({
        lean: () => ({
          exec: () =>
            Promise.resolve([
              {
                roleId: 'viewer',
                label: 'Viewer',
                description: '',
                system: true,
                permissions: ['dashboard:view'],
              },
            ]),
        }),
      }),
    });
    aggregate.mockResolvedValue([
      { _id: 'viewer', count: 2 },
      { _id: 'approver', count: 1 },
    ]);

    const roles = await service.list();
    const viewer = roles.find((role) => role.id === 'viewer');
    const admin = roles.find((role) => role.id === 'admin');
    const superAdmin = roles.find((role) => role.id === 'super_admin');

    expect(viewer?.permissions).toEqual(
      expect.arrayContaining(['partner:view', 'catalog:view']),
    );
    expect(viewer?.adminCount).toBe(2);
    // API `approver` maps to UI `admin`.
    expect(admin?.adminCount).toBe(1);
    expect(superAdmin?.permissions).toEqual(
      expect.arrayContaining(['legal:publish', 'partner:credentials']),
    );
    expect(superAdmin?.adminCount).toBe(0);
  });

  it('list > given a custom role document > then it is included beside built-ins with counts', async () => {
    find.mockReturnValue({
      sort: () => ({
        lean: () => ({
          exec: () =>
            Promise.resolve([
              {
                roleId: 'ops_lead',
                label: 'Ops Lead',
                description: 'Country ops',
                system: false,
                permissions: ['users:view', 'conversion:view'],
              },
            ]),
        }),
      }),
    });
    aggregate.mockResolvedValue([{ _id: 'ops_lead', count: 3 }]);

    const roles = await service.list();
    expect(roles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'ops_lead',
          system: false,
          permissions: ['users:view', 'conversion:view'],
          adminCount: 3,
        }),
        expect.objectContaining({ id: 'admin', system: true, adminCount: 0 }),
      ]),
    );
  });

  it('permissionsForRole > given a custom role id > then it returns that document', async () => {
    findOne.mockReturnValue({
      lean: () => ({
        exec: () =>
          Promise.resolve({
            roleId: 'ops_lead',
            system: false,
            permissions: ['users:view'],
          }),
      }),
    });

    await expect(service.permissionsForRole('ops_lead')).resolves.toEqual([
      'users:view',
    ]);
    expect(findOne).toHaveBeenCalledWith({
      roleId: 'ops_lead',
      system: false,
    });
  });

  it('permissionsForRole > given an API rank > then it uses the built-in matrix', async () => {
    findOne.mockReturnValue({
      lean: () => ({ exec: () => Promise.resolve(null) }),
    });

    await expect(service.permissionsForRole('approver')).resolves.toEqual(
      permissionsForAdminRole('approver'),
    );
  });

  it('create > writes a custom role capped to ADMIN_V2_CUSTOM_ROLE_PERMISSIONS', async () => {
    find.mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: () => Promise.resolve([]),
        }),
      }),
    });
    exists.mockResolvedValue(null);
    create.mockResolvedValue({});

    const permission = ADMIN_V2_CUSTOM_ROLE_PERMISSIONS[0];
    await expect(
      service.create(
        {
          label: 'Ops Lead',
          description: 'Country ops',
          permissions: [permission],
        },
        record,
      ),
    ).resolves.toEqual({
      id: 'ops_lead',
      label: 'Ops Lead',
      description: 'Country ops',
      system: false,
      permissions: [permission],
      adminCount: 0,
    });
    expect(create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          roleId: 'ops_lead',
          system: false,
          permissions: [permission],
        }),
      ],
      { session },
    );
    // #5862 R-M2: the activity row goes in the same transaction.
    expect(record).toHaveBeenCalledWith(
      { id: 'ops_lead', label: 'Ops Lead', permissions: [permission] },
      expect.objectContaining({ kind: 'transaction-token' }),
    );
    expect(recordedSessions).toEqual([session]);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('create > given an activity row that cannot be written > then the error reaches the caller from inside the transaction (#5862 R-M2)', async () => {
    find.mockReturnValue({
      select: () => ({
        lean: () => ({ exec: () => Promise.resolve([]) }),
      }),
    });
    exists.mockResolvedValue(null);
    create.mockResolvedValue([{}]);
    record.mockRejectedValue(new Error('activity write failed'));

    await expect(
      service.create(
        {
          label: 'Ops Lead',
          permissions: [ADMIN_V2_CUSTOM_ROLE_PERMISSIONS[0]],
        },
        record,
      ),
    ).rejects.toThrow('activity write failed');
    expect(session.withTransaction).toHaveBeenCalledTimes(1);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('create, update and remove > given no Mongo connection > then each refuses before it writes (#5862 R-M2)', async () => {
    const unwired = new AdminRoleService(
      new MongoAdminRolesAdapter(roleModel as never, userAdminModel as never),
    );
    find.mockReturnValue({
      select: () => ({
        lean: () => ({ exec: () => Promise.resolve([]) }),
      }),
    });
    exists.mockResolvedValue(null);
    findOne.mockReturnValue({
      lean: () => ({
        exec: () =>
          Promise.resolve({
            roleId: 'ops_lead',
            system: false,
            label: 'Ops Lead',
            permissions: [],
          }),
      }),
    });

    await expect(
      unwired.create(
        {
          label: 'QA Lead',
          permissions: [ADMIN_V2_CUSTOM_ROLE_PERMISSIONS[0]],
        },
        record,
      ),
    ).rejects.toThrow('Mongo connection is required');
    await expect(
      unwired.update('ops_lead', { label: 'Ops Head' }, record),
    ).rejects.toThrow('Mongo connection is required');
    await expect(unwired.remove('ops_lead', record)).rejects.toThrow(
      'Mongo connection is required',
    );
    expect(create).not.toHaveBeenCalled();
    expect(findOneAndUpdate).not.toHaveBeenCalled();
    expect(deleteOne).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('create > refuses a reserved built-in id and a permission outside the D6 cap', async () => {
    find.mockReturnValue({
      select: () => ({
        lean: () => ({ exec: () => Promise.resolve([]) }),
      }),
    });

    await expect(
      service.create(
        {
          label: 'Admin',
          permissions: [ADMIN_V2_CUSTOM_ROLE_PERMISSIONS[0]],
        },
        record,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.create(
        {
          label: 'Admin',
          permissions: [ADMIN_V2_CUSTOM_ROLE_PERMISSIONS[0]],
        },
        record,
      ),
    ).rejects.toMatchObject({ message: ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE });

    await expect(
      service.create(
        {
          label: 'Ops Lead',
          permissions: ['fee:manage'],
        },
        record,
      ),
    ).rejects.toMatchObject({ message: ADMIN_V2_ROLE_PERMISSIONS_MESSAGE });
    expect(record).not.toHaveBeenCalled();
  });

  it('update > refuses built-ins and missing ids', async () => {
    findOne.mockReturnValueOnce({
      lean: () => ({
        exec: () =>
          Promise.resolve({
            roleId: 'admin',
            system: true,
            label: 'Admin',
            permissions: [],
          }),
      }),
    });
    await expect(
      service.update('admin', { label: 'Nope' }, record),
    ).rejects.toMatchObject({ message: ADMIN_V2_ROLE_BUILT_IN_MESSAGE });

    findOne.mockReturnValue({
      lean: () => ({ exec: () => Promise.resolve(null) }),
    });
    await expect(
      service.update('missing', { label: 'Nope' }, record),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.update('missing', { label: 'Nope' }, record),
    ).rejects.toMatchObject({ message: ADMIN_V2_ROLE_NOT_FOUND_MESSAGE });
    expect(record).not.toHaveBeenCalled();
  });

  it('update > writes the change through the session and records it in the same transaction (#5862 R-M2)', async () => {
    findOne.mockReturnValue({
      lean: () => ({
        exec: () =>
          Promise.resolve({
            roleId: 'ops_lead',
            system: false,
            label: 'Ops Lead',
            permissions: [ADMIN_V2_CUSTOM_ROLE_PERMISSIONS[0]],
          }),
      }),
    });
    find.mockReturnValue({
      select: () => ({
        lean: () => ({ exec: () => Promise.resolve([]) }),
      }),
    });
    findOneAndUpdate.mockReturnValue({
      lean: () => ({
        exec: () =>
          Promise.resolve({
            roleId: 'ops_lead',
            system: false,
            label: 'Ops Head',
            description: '',
            permissions: [ADMIN_V2_CUSTOM_ROLE_PERMISSIONS[0]],
          }),
      }),
    });

    await expect(
      service.update('ops_lead', { label: 'Ops Head' }, record),
    ).resolves.toMatchObject({ id: 'ops_lead', label: 'Ops Head' });
    expect(findOneAndUpdate).toHaveBeenCalledWith(
      { roleId: 'ops_lead', system: false },
      { $set: { label: 'Ops Head' } },
      { returnDocument: 'after', session },
    );
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'ops_lead', label: 'Ops Head' }),
      expect.objectContaining({ kind: 'transaction-token' }),
    );
    expect(recordedSessions).toEqual([session]);
  });

  it('remove > refuses while holders remain', async () => {
    findOne.mockReturnValue({
      lean: () => ({
        exec: () =>
          Promise.resolve({
            roleId: 'ops_lead',
            system: false,
            label: 'Ops Lead',
          }),
      }),
    });
    aggregate.mockResolvedValue([{ _id: 'ops_lead', count: 2 }]);

    await expect(service.remove('ops_lead', record)).rejects.toMatchObject({
      message: ADMIN_V2_ROLE_IN_USE_MESSAGE,
    });
    expect(deleteOne).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('remove > deletes through the session and records it in the same transaction (#5862 R-M2)', async () => {
    findOne.mockReturnValue({
      lean: () => ({
        exec: () =>
          Promise.resolve({
            roleId: 'ops_lead',
            system: false,
            label: 'Ops Lead',
            permissions: [ADMIN_V2_CUSTOM_ROLE_PERMISSIONS[0]],
          }),
      }),
    });
    deleteOne.mockReturnValue({
      exec: () => Promise.resolve({ deletedCount: 1 }),
    });

    await expect(service.remove('ops_lead', record)).resolves.toEqual({
      ok: true,
      id: 'ops_lead',
    });
    expect(deleteOne).toHaveBeenCalledWith(
      { roleId: 'ops_lead', system: false },
      { session },
    );
    expect(record).toHaveBeenCalledWith(
      {
        id: 'ops_lead',
        label: 'Ops Lead',
        permissions: [ADMIN_V2_CUSTOM_ROLE_PERMISSIONS[0]],
      },
      expect.objectContaining({ kind: 'transaction-token' }),
    );
    expect(recordedSessions).toEqual([session]);
  });

  it('existsCustomRole > is true only for non-system catalog rows', async () => {
    findOne.mockReturnValue({
      select: () => ({
        lean: () => ({
          exec: () => Promise.resolve({ _id: 'x' }),
        }),
      }),
    });
    await expect(service.existsCustomRole('ops_lead')).resolves.toBe(true);

    findOne.mockReturnValue({
      select: () => ({
        lean: () => ({ exec: () => Promise.resolve(null) }),
      }),
    });
    await expect(service.existsCustomRole('ghost')).resolves.toBe(false);
    await expect(service.existsCustomRole('admin')).resolves.toBe(false);
  });
});
