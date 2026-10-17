import { PointSchema } from './point.schema';

describe('PointSchema indexes', () => {
  it('indexes per-member point reads by user_id and type', () => {
    // GET /point/get-my-point-sum-all-month runs one `{ user_id, type: 'add' }`
    // aggregate per published quest on every Quest screen open; points had no
    // user_id index, so each one scanned the whole collection.
    expect(PointSchema.indexes()).toContainEqual([
      { user_id: 1, type: 1 },
      expect.objectContaining({ name: 'point_user_type_v1' }),
    ]);
  });
});
