import { AdminRoleService } from './admin-role.service';
import { permissionsForAdminRole } from './built-in-admin-roles';

describe('AdminRoleService', () => {
  const find = jest.fn();
  const findOne = jest.fn();
  const updateOne = jest.fn();
  const service = new AdminRoleService({
    find,
    findOne,
    updateOne,
  } as never);

  beforeEach(() => {
    find.mockReset();
    findOne.mockReset();
    updateOne.mockReset();
  });

  it('list > given only built-ins in Mongo > then it returns the in-code catalog', async () => {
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

    const roles = await service.list();
    const viewer = roles.find((role) => role.id === 'viewer');
    const superAdmin = roles.find((role) => role.id === 'super_admin');

    expect(viewer?.permissions).toEqual(
      expect.arrayContaining(['partner:view', 'catalog:view']),
    );
    expect(superAdmin?.permissions).toEqual(
      expect.arrayContaining(['legal:publish', 'partner:credentials']),
    );
  });

  it('list > given a custom role document > then it is included beside built-ins', async () => {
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

    const roles = await service.list();
    expect(roles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'ops_lead',
          system: false,
          permissions: ['users:view', 'conversion:view'],
        }),
        expect.objectContaining({ id: 'admin', system: true }),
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
});
