import {
  MEMBER_SIGN_IN_RETENTION_DAYS,
  MemberSignInEventSchema,
} from './member-sign-in-event.schema';

type IndexDefinition = [Record<string, unknown>, Record<string, unknown>];

const indexes = () =>
  MemberSignInEventSchema.indexes() as unknown as IndexDefinition[];

/**
 * #3478: a sign-in row holds an IP and the time of a sign-in, so it expires.
 * Privacy Notice v3.0 row 9 keeps security logs for 90 days; a longer window
 * changes the notice too, so the value is pinned here.
 */
describe('MemberSignInEventSchema (#3478)', () => {
  it('given the schema > then one TTL index deletes a row once its expires_at has passed', () => {
    const ttl = indexes().filter(
      ([, options]) => options?.expireAfterSeconds !== undefined,
    );

    expect(ttl).toEqual([
      [
        { expires_at: 1 },
        expect.objectContaining({
          name: 'ttl_member_sign_in_event',
          expireAfterSeconds: 0,
        }),
      ],
    ]);
  });

  it('given the retention window > then it is the 90 days of Privacy Notice row 9', () => {
    expect(MEMBER_SIGN_IN_RETENTION_DAYS).toBe(90);
  });

  it('given the member reads > then one index serves a member by time, newest first', () => {
    expect(indexes()).toContainEqual([
      { user_id: 1, at: -1 },
      expect.objectContaining({ name: 'member_sign_in_user_at' }),
    ]);
  });

  it('given the collection > then it is member_sign_in_events with exactly these fields', () => {
    expect(MemberSignInEventSchema.get('collection')).toBe(
      'member_sign_in_events',
    );
    expect(Object.keys(MemberSignInEventSchema.paths).sort()).toEqual([
      '_id',
      'action',
      'app_version',
      'at',
      'auth_method',
      'expires_at',
      'ip',
      'ip_trusted',
      'platform',
      'user_agent',
      'user_id',
    ]);
  });
});
