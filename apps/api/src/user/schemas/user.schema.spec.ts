import { Mongoose } from 'mongoose';

import { UserSchema } from './user.schema';

describe('UserSchema', () => {
  it.each(['email', 'mobile'])(
    'gives %s no default, so an omitted value stays out of the unique sparse prod index',
    (field) => {
      // #2801: production carries UNIQUE sparse `email_1` and `mobile_1`, and
      // registration omits blank values so the field stays MISSING. A schema
      // default of '' would silently put the value back on every new account
      // and bring the E11000 back for every signup after the first.
      const Model = new Mongoose().model('User', UserSchema);
      const doc = new Model({ id_firebase: 'schema-default-probe' });

      expect(doc.toObject()).not.toHaveProperty(field);
    },
  );

  it('defines a sparse unique index for canonical verified phone ownership', () => {
    const canonicalPhoneIndex = UserSchema.indexes().find(
      ([fields]) => fields.verified_phone_e164 === 1,
    );

    expect(canonicalPhoneIndex).toEqual([
      { verified_phone_e164: 1 },
      {
        name: 'uniq_user_verified_phone_e164',
        sparse: true,
        unique: true,
      },
    ]);
  });
});
