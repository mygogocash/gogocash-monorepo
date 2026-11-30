import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  catalogRoleId,
  email,
  ids,
  incorrectPassword,
  initialPassword,
  inviteInput,
  inviteRow,
  newPassword,
  resetInput,
  resetRow,
  thailand,
  useAdminIdentityRoutes,
} from './testing/admin-identity-routes-recording';

/**
 * #6402 Part 13b. The root admin controller, its guards and the identity
 * services run against MongoDB. Each request starts from its own world.
 * Parts 18 and 19 replay these answers and effects when their queries move.
 */
const mongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = mongoUri ? describe : describe.skip;

describeLocalMongo(
  'admin identity and roster HTTP recordings (#6402 Part 13b)',
  () => {
    const app = useAdminIdentityRoutes('admin-identity-routes', mongoUri!);
    const { route, tokenWorld, tomorrow } = app;

    const roleBody = {
      label: 'Support Reader',
      description: 'Read the support dashboard',
      permissions: ['dashboard:view'],
    };
    const invite = { email: email('invitee'), role: 'viewer', scope: thailand };
    const register = {
      email: email('register'),
      username: 'New Operator',
      password: newPassword,
    };
    const roleEdit = { description: 'Updated role description' };
    const adminEdit = { role: catalogRoleId };
    const catalogRolePath = `/roles/${catalogRoleId}`;
    const scopedEdit = { role: 'approver' };
    const passwordChange = {
      currentPassword: initialPassword,
      password: newPassword,
    };
    const accept = {
      token: inviteInput,
      email: email('invitee'),
      password: newPassword,
    };
    const reset = {
      token: resetInput,
      email: email('viewer'),
      password: newPassword,
    };

    route('101-login-mints-a-session-for-head-office', 'POST', '/login', {
      body: { email: email('root'), password: initialPassword },
    });
    route(
      '102-login-remembers-a-country-admin-and-persists-the-chain',
      'POST',
      '/login',
      {
        body: {
          email: email('country-root'),
          password: initialPassword,
          rememberMe: true,
        },
        env: { ADMIN_REFRESH_REUSE_DETECTION_ENABLED: 'true' },
      },
    );
    route('103-login-refuses-a-wrong-password', 'POST', '/login', {
      body: { email: email('root'), password: incorrectPassword },
    });
    route('104-login-refuses-an-unknown-admin', 'POST', '/login', {
      body: { email: email('missing'), password: initialPassword },
    });

    route('105-login-loads-the-custom-role-permissions', 'POST', '/login', {
      body: { email: email('other-market'), password: initialPassword },
    });

    route('201-profile-returns-head-office-scope', 'GET', '/profile', {
      actor: ids.root,
    });
    route('202-profile-returns-country-scope', 'GET', '/profile', {
      actor: ids.viewer,
    });
    route('203-profile-requires-authentication', 'GET', '/profile');
    route('204-profile-refuses-a-stale-generation', 'GET', '/profile', {
      actor: ids.viewer,
      generation: 1,
    });

    route('301-profile-edit-updates-only-the-caller', 'PATCH', '/profile', {
      actor: ids.viewer,
      body: { username: '  Updated Operator  ' },
    });
    route('302-profile-edit-refuses-an-extra-field', 'PATCH', '/profile', {
      actor: ids.viewer,
      body: { username: 'Updated Operator', role: 'viewer' },
    });

    route(
      '401-password-change-updates-the-caller-and-their-generation',
      'POST',
      '/change-password',
      {
        actor: ids.viewer,
        body: passwordChange,
      },
    );
    route(
      '402-password-change-refuses-an-incorrect-current-password',
      'POST',
      '/change-password',
      {
        actor: ids.viewer,
        body: { ...passwordChange, currentPassword: incorrectPassword },
      },
    );
    route(
      '403-password-change-rolls-back-after-audit-insert',
      'POST',
      '/change-password',
      {
        actor: ids.viewer,
        body: passwordChange,
        failAfterAudit: true,
      },
    );

    route(
      '501-head-office-invites-an-admin-into-a-country',
      'POST',
      '/invite',
      {
        actor: ids.root,
        body: invite,
      },
    );
    route(
      '502-country-admin-cannot-invite-within-their-scope',
      'POST',
      '/invite',
      {
        actor: ids.countryRoot,
        body: invite,
      },
    );
    route(
      '503-region-admin-cannot-invite-outside-their-region',
      'POST',
      '/invite',
      {
        actor: ids.regionRoot,
        body: { ...invite, scope: { kind: 'country', countryCodes: ['SG'] } },
      },
    );
    route('504-viewer-cannot-invite', 'POST', '/invite', {
      actor: ids.viewer,
      body: invite,
    });
    route('505-region-admin-invites-within-their-region', 'POST', '/invite', {
      actor: ids.regionRoot,
      body: invite,
    });

    const inviteStep = '601-accept-invite-creates-one-scoped-admin';
    route(inviteStep, 'POST', '/accept-invite', {
      body: accept,
      world: tokenWorld(inviteRow(tomorrow(inviteStep))),
    });
    const expiredInvite = '602-accept-invite-refuses-a-token-expiring-now';
    route(expiredInvite, 'POST', '/accept-invite', {
      body: accept,
      world: tokenWorld(
        inviteRow(new Date(tomorrow(expiredInvite).getTime() - 86_400_000)),
      ),
    });
    const usedInvite = '603-accept-invite-refuses-a-used-token';
    route(usedInvite, 'POST', '/accept-invite', {
      body: accept,
      world: tokenWorld({
        ...inviteRow(tomorrow(usedInvite)),
        usedAt: tomorrow(usedInvite),
      }),
    });

    route(
      '701-forgot-password-sends-a-link-for-a-known-admin',
      'POST',
      '/forgot-password',
      {
        body: { email: email('viewer') },
      },
    );
    route(
      '702-forgot-password-keeps-the-same-answer-for-an-unknown-admin',
      'POST',
      '/forgot-password',
      {
        body: { email: email('missing') },
      },
    );

    const resetStep =
      '801-reset-password-consumes-the-token-and-advances-the-generation';
    route(resetStep, 'POST', '/reset-password', {
      body: reset,
      world: tokenWorld(resetRow(tomorrow(resetStep))),
    });
    const staleReset = '802-reset-password-refuses-the-old-generation';
    route(staleReset, 'POST', '/reset-password', {
      body: reset,
      world: tokenWorld({
        ...resetRow(tomorrow(staleReset)),
        sessionVersion: 1,
      }),
    });
    const failedReset = '803-reset-password-rolls-back-after-audit-insert';
    route(failedReset, 'POST', '/reset-password', {
      body: reset,
      world: tokenWorld(resetRow(tomorrow(failedReset))),
      failAfterAudit: true,
    });

    route('901-regions-sort-by-slug-for-head-office', 'GET', '/regions', {
      actor: ids.root,
    });
    route('902-regions-are-visible-to-a-country-viewer', 'GET', '/regions', {
      actor: ids.viewer,
    });
    route('903-regions-fall-back-when-no-rows-exist', 'GET', '/regions', {
      actor: ids.viewer,
      world: (collectionOf) => ({ [collectionOf('AdminRegion')]: [] }),
    });

    route(
      '1001-roles-return-built-ins-and-sorted-custom-roles-with-holder-counts',
      'GET',
      '/roles',
      {
        actor: ids.root,
      },
    );
    route('1002-roles-are-visible-to-a-country-viewer', 'GET', '/roles', {
      actor: ids.viewer,
    });

    route('1101-role-create-commits-the-role-and-audit-row', 'POST', '/roles', {
      actor: ids.root,
      body: roleBody,
    });
    route('1102-role-create-refuses-a-country-superadmin', 'POST', '/roles', {
      actor: ids.countryRoot,
      body: roleBody,
    });
    route('1103-role-create-refuses-a-taken-label', 'POST', '/roles', {
      actor: ids.root,
      body: { ...roleBody, label: 'Catalog Reader' },
    });
    route('1104-role-create-rolls-back-after-audit-insert', 'POST', '/roles', {
      actor: ids.root,
      body: roleBody,
      failAfterAudit: true,
    });

    route(
      '1201-role-edit-commits-the-patch-and-audit-row',
      'PUT',
      catalogRolePath,
      {
        actor: ids.root,
        body: roleEdit,
      },
    );
    route(
      '1202-role-edit-refuses-a-country-superadmin',
      'PUT',
      catalogRolePath,
      {
        actor: ids.countryRoot,
        body: roleEdit,
      },
    );
    route('1203-role-edit-refuses-a-built-in-role', 'PUT', '/roles/viewer', {
      actor: ids.root,
      body: roleEdit,
    });
    route(
      '1204-role-edit-rolls-back-after-audit-insert',
      'PUT',
      catalogRolePath,
      {
        actor: ids.root,
        body: roleEdit,
        failAfterAudit: true,
      },
    );
    route('1205-role-edit-refuses-a-missing-id', 'PUT', '/roles/absent', {
      actor: ids.root,
      body: roleEdit,
    });

    route(
      '1301-role-delete-commits-the-delete-and-audit-row',
      'DELETE',
      '/roles/retired-editor',
      {
        actor: ids.root,
      },
    );
    route(
      '1302-role-delete-refuses-a-role-with-a-holder',
      'DELETE',
      catalogRolePath,
      {
        actor: ids.root,
      },
    );
    route(
      '1303-role-delete-refuses-a-country-superadmin',
      'DELETE',
      '/roles/retired-editor',
      {
        actor: ids.countryRoot,
      },
    );
    route(
      '1304-role-delete-rolls-back-after-audit-insert',
      'DELETE',
      '/roles/retired-editor',
      {
        actor: ids.root,
        failAfterAudit: true,
      },
    );

    route('1401-register-creates-a-head-office-admin', 'POST', '/register', {
      actor: ids.root,
      body: register,
    });
    route('1402-register-refuses-a-country-superadmin', 'POST', '/register', {
      actor: ids.countryRoot,
      body: register,
    });

    route('1501-root-post-returns-the-existing-stub-answer', 'POST', '', {
      actor: ids.root,
      body: {},
    });
    route('1502-root-post-requires-authentication', 'POST', '', {
      body: {},
    });

    route(
      '1601-roster-edit-assigns-an-existing-custom-role',
      'PATCH',
      `/${ids.viewer}`,
      {
        actor: ids.root,
        body: adminEdit,
      },
    );
    route(
      '1602-roster-edit-allows-a-country-admin-to-edit-in-scope',
      'PATCH',
      `/${ids.viewer}`,
      {
        actor: ids.countryRoot,
        body: scopedEdit,
      },
    );
    route(
      '1603-roster-edit-refuses-an-out-of-scope-target',
      'PATCH',
      `/${ids.otherMarket}`,
      {
        actor: ids.countryRoot,
        body: scopedEdit,
      },
    );
    route(
      '1604-roster-edit-refuses-a-missing-admin',
      'PATCH',
      `/${ids.absent}`,
      {
        actor: ids.root,
        body: adminEdit,
      },
    );
    route(
      '1605-roster-edit-rolls-back-the-lock-edit-and-audit-insert',
      'PATCH',
      `/${ids.viewer}`,
      {
        actor: ids.root,
        body: adminEdit,
        failAfterAudit: true,
      },
    );
    route(
      '1606-roster-edit-refuses-an-unknown-custom-role',
      'PATCH',
      `/${ids.viewer}`,
      {
        actor: ids.root,
        body: { role: 'absent_role' },
      },
    );
    route(
      '1607-roster-edit-reads-region-catalog-for-a-scope-change',
      'PATCH',
      `/${ids.viewer}`,
      {
        actor: ids.root,
        body: { ...adminEdit, scope: { kind: 'region', regionIds: ['SEA'] } },
      },
    );
    route(
      '1608-roster-edit-repeating-the-current-role-adds-no-edit-or-audit',
      'PATCH',
      `/${ids.viewer}`,
      {
        actor: ids.root,
        body: { role: 'viewer', scope: thailand },
      },
    );
    route(
      '1609-roster-edit-refuses-a-stale-expected-role',
      'PATCH',
      `/${ids.viewer}`,
      {
        actor: ids.root,
        body: { ...adminEdit, expectedRole: 'support' },
      },
    );
    route(
      '1610-roster-edit-refuses-a-stale-expected-scope',
      'PATCH',
      `/${ids.viewer}`,
      {
        actor: ids.root,
        body: {
          ...adminEdit,
          expectedScope: { kind: 'country', countryCodes: ['VN'] },
        },
      },
    );

    route(
      '1701-roster-delete-commits-the-lock-delete-and-audit-row',
      'DELETE',
      `/${ids.viewer}`,
      {
        actor: ids.root,
      },
    );
    route(
      '1702-roster-delete-refuses-an-out-of-scope-target',
      'DELETE',
      `/${ids.otherMarket}`,
      {
        actor: ids.countryRoot,
      },
    );
    route(
      '1703-roster-delete-rolls-back-the-lock-delete-and-audit-insert',
      'DELETE',
      `/${ids.viewer}`,
      {
        actor: ids.root,
        failAfterAudit: true,
      },
    );
    route(
      '1704-roster-delete-keeps-the-last-superadmin',
      'DELETE',
      `/${ids.root}`,
      {
        actor: ids.root,
        world: (collectionOf) => ({
          [collectionOf('UserAdmin')]: [
            {
              _id: ids.root,
              username: 'Only Root',
              role: 'superadmin',
              session_version: 0,
            },
          ],
        }),
      },
    );

    route(
      '1801-roster-list-returns-head-office-pagination',
      'GET',
      '?page=2&limit=2',
      {
        actor: ids.root,
      },
    );
    route(
      '1802-roster-list-combines-country-scope-and-search',
      'GET',
      '?search=Viewer',
      {
        actor: ids.countryRoot,
      },
    );
    route(
      '1803-roster-list-escapes-search-as-a-literal',
      'GET',
      '?search=%5B',
      {
        actor: ids.root,
      },
    );
  },
);
