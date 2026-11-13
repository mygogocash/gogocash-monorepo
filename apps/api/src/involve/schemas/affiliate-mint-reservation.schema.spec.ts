import mongoose, { Types } from 'mongoose';

import {
  AFFILIATE_MINT_RESERVATION_COLLECTION,
  AFFILIATE_MINT_RESERVATION_LEGACY_TTL_INDEX,
  AFFILIATE_MINT_RESERVATION_PREVIOUS_TTL_INDEX,
  AFFILIATE_MINT_RESERVATION_TTL_INDEX,
  AffiliateMintReservationSchema,
} from './affiliate-mint-reservation.schema';

describe('AffiliateMintReservation schema retention contract', () => {
  it('uses the operational collection and disables automatic index mutation', () => {
    expect(AffiliateMintReservationSchema.get('collection')).toBe(
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    );
    expect(AffiliateMintReservationSchema.get('autoIndex')).toBe(false);
  });

  it('defines an absolute TTL index restricted to safe expiring states', () => {
    expect(AFFILIATE_MINT_RESERVATION_TTL_INDEX).toBe(
      'affiliate_mint_reservation_safe_expiry_v3',
    );
    expect(AFFILIATE_MINT_RESERVATION_PREVIOUS_TTL_INDEX).toBe(
      'affiliate_mint_reservation_safe_expiry_v2',
    );
    expect(AFFILIATE_MINT_RESERVATION_LEGACY_TTL_INDEX).toBe(
      'affiliate_mint_reservation_safe_expiry_v1',
    );
    expect(AffiliateMintReservationSchema.indexes()).toContainEqual([
      { expires_at: 1 },
      {
        name: AFFILIATE_MINT_RESERVATION_TTL_INDEX,
        expireAfterSeconds: 0,
        partialFilterExpression: {
          status: {
            $in: [
              'reserved',
              'committed',
              'pre_mint_failed',
              'provider_rejected',
            ],
          },
        },
      },
    ]);
  });
});

/**
 * #2867: `user_id` is an ObjectId path. Declared with the bson `Types.ObjectId`
 * class it was Mixed under @nestjs/mongoose 12, so Mongoose cast no string id:
 * a filter or a write kept it a string, and a string never matches a stored
 * ObjectId.
 */
type PathType = {
  instance?: string;
  options?: { ref?: unknown; required?: unknown };
};

function reservationModel(): mongoose.Model<Record<string, unknown>> {
  return (mongoose.models.AffiliateMintReservationSchemaSpec ??
    mongoose.model(
      'AffiliateMintReservationSchemaSpec',
      AffiliateMintReservationSchema,
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    )) as unknown as mongoose.Model<Record<string, unknown>>;
}

function validReservation(userId: unknown): Record<string, unknown> {
  const at = new Date('2026-11-01T00:00:00.000Z');
  return {
    _id: 'reservation-1',
    source: 'involve',
    user_id: userId,
    offer_id: 1,
    merchant_id: 2,
    destination_hash: 'destination-hash',
    destination_url: 'https://example.com/',
    status: 'reserved',
    owner_token: 'owner-token',
    attempt_token: 'attempt-token',
    lease_expires_at: at,
    created_at: at,
    updated_at: at,
  };
}

describe('#2867 AffiliateMintReservationSchema id paths', () => {
  describe('given the schema', () => {
    it('then user_id is an ObjectId path', () => {
      const type = AffiliateMintReservationSchema.path('user_id') as
        PathType | undefined;
      expect(type?.instance).toBe('ObjectId');
    });

    it('then user_id keeps its ref and stays required', () => {
      const type = AffiliateMintReservationSchema.path('user_id') as PathType;
      expect({
        ref: type.options?.ref,
        required: type.options?.required,
      }).toEqual({ ref: 'User', required: true });
    });
  });

  describe('given a hex string id in a filter', () => {
    it('then Mongoose casts it to an ObjectId', () => {
      const model = reservationModel();
      const hex = new Types.ObjectId().toHexString();

      const cast = model.find({ user_id: hex }).cast(model) as Record<
        string,
        unknown
      >;

      expect(cast.user_id).toBeInstanceOf(Types.ObjectId);
      expect(String(cast.user_id)).toBe(hex);
    });

    it('then it casts every arm of $in, including a hex string beside an ObjectId, as the retention read builds it', () => {
      const model = reservationModel();
      const first = new Types.ObjectId();
      const second = new Types.ObjectId();

      const cast = model
        .find({
          status: 'committed',
          user_id: { $in: [first, second.toHexString()] },
          offer_id: { $in: [1] },
        })
        .cast(model) as {
        status: string;
        user_id: { $in: unknown[] };
        offer_id: { $in: number[] };
      };

      expect(cast.user_id.$in).toHaveLength(2);
      for (const arm of cast.user_id.$in) {
        expect(arm).toBeInstanceOf(Types.ObjectId);
      }
      expect(cast.user_id.$in.map(String)).toEqual([
        first.toHexString(),
        second.toHexString(),
      ]);
      expect(cast.status).toBe('committed');
      expect(cast.offer_id).toEqual({ $in: [1] });
    });

    it('then a value that is not an id is a CastError, not a filter that matches nothing', () => {
      const model = reservationModel();

      for (const value of ['', 'not-an-id']) {
        expect(() => model.find({ user_id: value }).cast(model)).toThrow(
          mongoose.Error.CastError,
        );
      }
    });
  });

  describe('given a write', () => {
    it('then a hex string id is stored as an ObjectId, and the row validates', async () => {
      const model = reservationModel();
      const hex = new Types.ObjectId().toHexString();

      const row = new model(validReservation(hex));

      expect(row.get('user_id')).toBeInstanceOf(Types.ObjectId);
      expect(String(row.get('user_id'))).toBe(hex);
      await expect(row.validate()).resolves.toBeUndefined();
    });

    it('then a value that is not an id fails validation instead of being stored', async () => {
      const model = reservationModel();

      const row = new model(validReservation('not-an-id'));
      const failure = await row.validate().then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(mongoose.Error.ValidationError);
      expect(
        (failure as mongoose.Error.ValidationError).errors.user_id,
      ).toBeInstanceOf(mongoose.Error.CastError);
    });
  });
});
