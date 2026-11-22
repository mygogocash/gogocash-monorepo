/**
 * JwtModule.register reads the secret when the legal and activity modules
 * are first imported. Set the fixture before those imports. These are not
 * real secrets.
 */
if (!process.env.JWT_SECRET) {
  process.env.JWT_SECRET = 'recorded-legal-jwt';
}
if (!process.env.JWT_ADMIN_SECRET) {
  process.env.JWT_ADMIN_SECRET = 'recorded-admin-jwt';
}
