import { ReferralClaimSchema } from './referral-claim.schema';

describe('ReferralClaimSchema', () => {
  const indexes = () =>
    ReferralClaimSchema.indexes().map(([fields, options]) => ({
      fields,
      options: options as Record<string, unknown>,
    }));

  /*
   * The phone-sign-in rescue (#2819) reads a friend's approved claims:
   * `{ claimant_id, status: 'approved' }`. The `{ claimant_id }` index is
   * partial over pending rows, so it cannot serve that read, and without an
   * index of its own the query falls back to `{ status, createdAt }` and walks
   * every approved claim on each phone sign-in.
   */
  it('indexes a friend’s claims by status for the phone-sign-in rescue', () => {
    const match = indexes().find(
      ({ fields, options }) =>
        JSON.stringify(fields) ===
          JSON.stringify({ claimant_id: 1, status: 1 }) &&
        options.partialFilterExpression === undefined,
    );

    expect(match).toBeDefined();
    expect(match?.options.unique).not.toBe(true);
  });

  it('keeps the one-open-claim-per-friend fence and the queue index', () => {
    expect(indexes()).toEqual(
      expect.arrayContaining([
        {
          fields: { claimant_id: 1 },
          options: expect.objectContaining({
            partialFilterExpression: { status: 'pending' },
            unique: true,
          }),
        },
        {
          fields: { status: 1, createdAt: 1 },
          options: expect.anything(),
        },
      ]),
    );
  });

  /*
   * These indexes reach production through Mongoose autoIndex on connect: the
   * schema does not opt out and the app-level MongooseModule.forRoot leaves
   * autoIndex at its default. Turning it off would need a migration script
   * like scripts/migrate-referred-by-index.ts instead.
   */
  it('builds its indexes on connect (autoIndex is not switched off)', () => {
    expect(ReferralClaimSchema.get('autoIndex')).not.toBe(false);
  });
});
