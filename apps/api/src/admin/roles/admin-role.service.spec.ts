import { ConflictException, NotFoundException } from '@nestjs/common';
import {
  ADMIN_V2_CUSTOM_ROLE_PERMISSIONS,
  ADMIN_V2_ROLE_BUILT_IN_MESSAGE,
  ADMIN_V2_ROLE_IN_USE_MESSAGE,
  ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE,
  ADMIN_V2_ROLE_NOT_FOUND_MESSAGE,
  ADMIN_V2_ROLE_PERMISSIONS_MESSAGE,
} from '@gogocash/contracts';

import { AdminRoleService } from './admin-role.service';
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

  const service = new AdminRoleService(
    roleModel as never,
    userAdminModel as never,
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
      service.create({
        label: 'Ops Lead',
        description: 'Country ops',
        permissions: [permission],
      }),
    ).resolves.toEqual({
      id: 'ops_lead',
      label: 'Ops Lead',
      description: 'Country ops',
      system: false,
      permissions: [permission],
      adminCount: 0,
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        roleId: 'ops_lead',
        system: false,
        permissions: [permission],
      }),
    );
  });

  it('create > refuses a reserved built-in id and a permission outside the D6 cap', async () => {
    find.mockReturnValue({
      select: () => ({
        lean: () => ({ exec: () => Promise.resolve([]) }),
      }),
    });

    await expect(
      service.create({
        label: 'Admin',
        permissions: [ADMIN_V2_CUSTOM_ROLE_PERMISSIONS[0]],
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.create({
        label: 'Admin',
        permissions: [ADMIN_V2_CUSTOM_ROLE_PERMISSIONS[0]],
      }),
    ).rejects.toMatchObject({ message: ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE });

    await expect(
      service.create({
        label: 'Ops Lead',
        permissions: ['fee:manage'],
      }),
    ).rejects.toMatchObject({ message: ADMIN_V2_ROLE_PERMISSIONS_MESSAGE });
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
      service.update('admin', { label: 'Nope' }),
    ).rejects.toMatchObject({ message: ADMIN_V2_ROLE_BUILT_IN_MESSAGE });

    findOne.mockReturnValue({
      lean: () => ({ exec: () => Promise.resolve(null) }),
    });
    await expect(
      service.update('missing', { label: 'Nope' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.update('missing', { label: 'Nope' }),
    ).rejects.toMatchObject({ message: ADMIN_V2_ROLE_NOT_FOUND_MESSAGE });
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

    await expect(service.remove('ops_lead')).rejects.toMatchObject({
      message: ADMIN_V2_ROLE_IN_USE_MESSAGE,
    });
    expect(deleteOne).not.toHaveBeenCalled();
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
