import { LearnSessionSchema } from './schemas/learn-session.schema';
import { LearnLogoutGrantSchema } from './schemas/learn-logout-grant.schema';
import { LearnSsoCodeSchema } from './schemas/learn-sso-code.schema';

describe('Learn SSO storage contracts', () => {
  it.each([
    ['authorization code', LearnSsoCodeSchema, 'expires_at', 'code_hash'],
    ['session', LearnSessionSchema, 'expires_at', 'token_hash'],
    ['logout grant', LearnLogoutGrantSchema, 'expires_at', 'state_hash'],
  ])(
    '%s uses a deletion-point TTL index and a unique digest credential',
    (_label, schema, expiryField, digestField) => {
      const indexes = schema.indexes();
      expect(indexes).toContainEqual([
        { [expiryField]: 1 },
        expect.objectContaining({ expireAfterSeconds: 0 }),
      ]);
      expect(indexes).toContainEqual([
        { [digestField]: 1 },
        expect.objectContaining({ unique: true }),
      ]);
    },
  );
});
