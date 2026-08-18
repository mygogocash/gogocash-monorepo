import { Types } from 'mongoose';

import { buildWithdrawUserSummary } from './admin-user-summary';

describe('buildWithdrawUserSummary', () => {
  const baseUser = {
    _id: new Types.ObjectId('69520564e1e210338c1d2b87'),
    email: 'member@example.com',
    email_mcb: 'legacy-mcb@example.com',
    mobile: '+66800000000',
    username: 'chan thana',
    address: '0xWALLET',
    legal_address: '1 Sukhumvit Rd',
    city: 'Bangkok',
    country: 'TH',
    zip: '10110',
    birthdate: '1990-01-01',
    gender: 'female',
    credit_score: 640,
    email_verified: true,
    verified_phone_e164: '+66800000000',
    createdAt: new Date('2025-12-29T04:36:52.000Z'),
    updatedAt: new Date('2026-01-02T00:00:00.000Z'),
  };

  it('given a user document > then the profile fields the admin page renders are present', () => {
    const summary = buildWithdrawUserSummary(baseUser);

    expect(summary).toMatchObject({
      _id: '69520564e1e210338c1d2b87',
      email: 'member@example.com',
      emailMcb: 'legacy-mcb@example.com',
      mobile: '+66800000000',
      username: 'chan thana',
      wallet: '0xWALLET',
      streetAddress: '1 Sukhumvit Rd',
      city: 'Bangkok',
      country: 'TH',
      zipCode: '10110',
      birthdate: '1990-01-01',
      gender: 'female',
      creditScore: 640,
      emailVerified: true,
      phoneVerified: true,
    });
  });

  /**
   * The bug this module exists for: the payload used to carry only
   * `{ email, mobile }`, so `Account created` fell through to the LINKED
   * MyCashback document's date and rendered a MyCashback birthday under a
   * GoGoCash label. Timestamps must come from the GoGoCash row itself.
   */
  it('given account timestamps > then they are returned as ISO strings', () => {
    const summary = buildWithdrawUserSummary(baseUser);

    expect(summary.createdAt).toBe('2025-12-29T04:36:52.000Z');
    expect(summary.updatedAt).toBe('2026-01-02T00:00:00.000Z');
  });

  it('given a bare account with only an email > then absent fields stay undefined', () => {
    const summary = buildWithdrawUserSummary({
      _id: new Types.ObjectId('695d0e0ce1e210338c1d2d27'),
      email: 'bare@example.com',
    });

    expect(summary.email).toBe('bare@example.com');
    expect(summary.emailMcb).toBeUndefined();
    expect(summary.mobile).toBeUndefined();
    expect(summary.createdAt).toBeUndefined();
    expect(summary.username).toBeUndefined();
    expect(summary.phoneVerified).toBe(false);
  });

  /**
   * `listCheckWithdrawNew` also serves the CUSTOMER route (`POST
   * /withdraw/list-check`), so the projection is an allowlist rather than a
   * spread: credentials and government identifiers must never ride along.
   */
  it('given sensitive fields on the document > then none of them are projected', () => {
    const summary = buildWithdrawUserSummary({
      ...baseUser,
      password: 'hashed-secret',
      id_firebase: 'firebase-uid',
      session_version: 7,
      id_card: '1234567890123',
      passport: 'AA1234567',
      mycashback_linked_ids: [new Types.ObjectId()],
    } as Parameters<typeof buildWithdrawUserSummary>[0]);

    for (const forbidden of [
      'password',
      'id_firebase',
      'session_version',
      'id_card',
      'passport',
      'mycashback_linked_ids',
    ]) {
      expect(summary).not.toHaveProperty(forbidden);
    }
  });

  /**
   * `email_mcb` is legacy migration data shown to support so they can see what
   * the record holds. It is NOT an ownership signal: account linking is
   * product-disabled and no code path may match on this value to infer or
   * create a link. Projecting it must therefore never imply a link, so the
   * summary carries no linked-account fields alongside it.
   */
  it('given a legacy MyCashback email > then it is projected as plain text and implies no link', () => {
    const summary = buildWithdrawUserSummary(baseUser);

    expect(summary.emailMcb).toBe('legacy-mcb@example.com');
    for (const linkField of [
      'mycashback_linked_ids',
      'mycashbackLinkedIds',
      'linkedMyCashbackIds',
      'buyerId',
      'publisherId',
    ]) {
      expect(summary).not.toHaveProperty(linkField);
    }
  });

  it('given an empty legacy MyCashback email > then it collapses to undefined rather than an empty string', () => {
    const summary = buildWithdrawUserSummary({ ...baseUser, email_mcb: '   ' });

    expect(summary.emailMcb).toBeUndefined();
  });
});
