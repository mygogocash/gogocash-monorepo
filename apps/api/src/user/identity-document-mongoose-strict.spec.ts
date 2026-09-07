import mongoose from 'mongoose';

import { UserSchema } from './schemas/user.schema';

type CastableUpdate = {
  getUpdate: () => { $unset?: Record<string, unknown> };
  _castUpdate: (update: unknown) => { $unset?: Record<string, unknown> };
};

/**
 * `id_card` and `passport` were removed from `UserSchema`. Mongoose strict
 * (the default) then deletes those paths from `$unset` during `castUpdate`,
 * so `UserModel.updateOne({ $unset: { id_card: '' } })` is a no-op for the
 * withdrawn keys. Anonymize and the purge script must pass `{ strict: false }`.
 *
 * This spec pins the driver behaviour so a future mongoose bump cannot
 * silently restore the leak.
 */
describe('UserSchema withdrawn identity $unset under mongoose strict', () => {
  const modelName = 'UserIdentityStrictProbe';
  const Model =
    mongoose.models[modelName] ?? mongoose.model(modelName, UserSchema);

  it('strict cast drops $unset of id_card and passport', () => {
    const query = Model.updateOne(
      {},
      { $unset: { id_card: '', passport: '', id_google: '' } },
    ) as unknown as CastableUpdate;
    const casted = query._castUpdate(query.getUpdate());
    expect(casted.$unset).toEqual({ id_google: '' });
  });

  it('strict:false keeps $unset of withdrawn identity fields', () => {
    const query = Model.updateOne(
      {},
      { $unset: { id_card: '', passport: '', id_google: '' } },
      { strict: false },
    ) as unknown as CastableUpdate;
    const casted = query._castUpdate(query.getUpdate());
    expect(casted.$unset).toEqual({
      id_card: '',
      passport: '',
      id_google: '',
    });
  });
});
