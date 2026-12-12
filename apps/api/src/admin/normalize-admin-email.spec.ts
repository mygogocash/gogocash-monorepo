import { adminEmailEquals, normalizeAdminEmail } from './normalize-admin-email';

describe('normalizeAdminEmail', () => {
  it('trims and lowercases admin emails', () => {
    expect(normalizeAdminEmail('  Admin.Editor@example.com ')).toBe(
      'admin.editor@example.com',
    );
  });

  it('compares mailbox addresses case-insensitively', () => {
    expect(
      adminEmailEquals('Admin.Editor@example.com', 'admin.editor@example.com'),
    ).toBe(true);
  });
});
