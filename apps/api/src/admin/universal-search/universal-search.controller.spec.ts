import { UniversalSearchController } from './universal-search.controller';

describe('UniversalSearchController (#3132)', () => {
  it('search > writes every read to the admin access log', async () => {
    const universalSearch = {
      search: jest.fn().mockResolvedValue({
        query: '763322654',
        chains: [],
        members: [{ _id: '652a3ed1d92d82000b8b5035' }],
        conversions: [],
        claims: [],
        taps: [],
        withdraws: [],
      }),
    };
    const activity = { appendRead: jest.fn().mockResolvedValue(undefined) };
    const adminScope = {
      resolveFromRequest: jest.fn().mockResolvedValue({
        scope: { kind: 'hq' },
        countrySet: 'all',
      }),
    };
    const controller = new UniversalSearchController(
      universalSearch as never,
      activity as never,
      adminScope as never,
    );
    const req = { user: { sub: 'admin-1', email: 'ops@gogocash.co' } };

    const result = await controller.search('763322654', '5', req as never);

    expect(universalSearch.search).toHaveBeenCalledWith(
      '763322654',
      { limit: 5 },
      expect.objectContaining({ countrySet: 'all' }),
    );
    expect(result.members).toHaveLength(1);
    expect(activity.appendRead).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'universal_search.viewed',
        entity_type: 'universal_search',
        metadata: expect.objectContaining({
          // Digits-only conversion ids classify as phone (≥8 digits).
          query_kind: 'phone',
          subject_ids: ['652a3ed1d92d82000b8b5035'],
        }),
      }),
    );
  });

  it('search > given the audit sink fails > then the GET fails', async () => {
    const universalSearch = {
      search: jest.fn().mockResolvedValue({
        query: 'x',
        chains: [],
        members: [],
        conversions: [],
        claims: [],
        taps: [],
        withdraws: [],
      }),
    };
    const activity = {
      appendRead: jest.fn().mockRejectedValue(new Error('audit down')),
    };
    const controller = new UniversalSearchController(
      universalSearch as never,
      activity as never,
    );

    await expect(
      controller.search('x', undefined, {
        user: { sub: 'a1', email: 'a@b.co' },
      } as never),
    ).rejects.toThrow('audit down');
  });
});
