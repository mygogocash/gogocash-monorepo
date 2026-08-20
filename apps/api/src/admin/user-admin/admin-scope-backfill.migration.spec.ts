import { migrateAdminScopes } from './admin-scope-backfill.migration';

describe('migrateAdminScopes', () => {
  it('counts missing scopes without writing when apply is false', async () => {
    const updateOne = jest.fn();
    const report = await migrateAdminScopes(
      {
        find: () => ({
          toArray: async () => [
            { _id: '1' },
            { _id: '2', scope: { kind: 'country', countryCodes: ['TH'] } },
          ],
        }),
        updateOne,
      },
      { apply: false },
    );
    expect(report).toEqual({
      scanned: 2,
      missing_scope: 1,
      already_set: 1,
      modified: 0,
      applied: false,
    });
    expect(updateOne).not.toHaveBeenCalled();
  });

  it('writes HQ only onto rows that still lack a scope', async () => {
    const updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
    const report = await migrateAdminScopes(
      {
        find: () => ({
          toArray: async () => [
            { _id: '1' },
            { _id: '2', scope: { kind: 'hq' } },
          ],
        }),
        updateOne,
      },
      { apply: true },
    );
    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(updateOne).toHaveBeenCalledWith(
      { _id: '1' },
      { $set: { scope: { kind: 'hq' } } },
    );
    expect(report.modified).toBe(1);
    expect(report.applied).toBe(true);
  });
});
