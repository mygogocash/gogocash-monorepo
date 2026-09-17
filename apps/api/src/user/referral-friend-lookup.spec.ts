import { referralFriendQuery } from './referral-friend-lookup';

describe('referralFriendQuery', () => {
  describe('email', () => {
    it('given a plain address > then it is the only candidate', () => {
      expect(referralFriendQuery('email', 'friend@example.com')).toEqual({
        by: 'email',
        candidates: ['friend@example.com'],
      });
    });

    /* The column holds mixed case, and a case-insensitive regex cannot use the
       index — so both exact values are compared instead. */
    it('given mixed case > then both the typed and lowered forms are compared', () => {
      expect(referralFriendQuery('email', '  Friend@Example.com ')).toEqual({
        by: 'email',
        candidates: ['Friend@Example.com', 'friend@example.com'],
      });
    });

    it.each(['friend', 'friend@', '@example.com', 'friend@example', 'a b@c.com'])(
      'given %p > then it is not a usable address',
      (typed) => {
        expect(referralFriendQuery('email', typed)).toBeNull();
      },
    );
  });

  describe('phone', () => {
    it('given a Thai national number > then it becomes E.164', () => {
      expect(referralFriendQuery('phone', '0812345678')).toEqual({
        by: 'phone',
        e164: '+66812345678',
      });
    });

    it('given spacing and dashes > then they are ignored', () => {
      expect(referralFriendQuery('phone', '081-234 5678')).toEqual({
        by: 'phone',
        e164: '+66812345678',
      });
    });

    it('given it is already E.164 > then it is kept', () => {
      expect(referralFriendQuery('phone', '+66812345678')).toEqual({
        by: 'phone',
        e164: '+66812345678',
      });
    });

    /* A dropped leading zero or a landline. Guessing a prefix would point the
       claim at somebody else's number. */
    it.each(['81234567', '+', '+66', 'not a number', ''])(
      'given the ambiguous or broken value %p > then nothing is looked up',
      (typed) => {
        expect(referralFriendQuery('phone', typed)).toBeNull();
      },
    );
  });

  describe('user id', () => {
    it('given the id shown on a profile page > then it is looked up directly', () => {
      expect(
        referralFriendQuery('user_id', ' 6a78a0fa0b79a708a0801115 '),
      ).toEqual({ by: 'user_id', userId: '6a78a0fa0b79a708a0801115' });
    });

    it.each(['not-an-id', '123', ''])(
      'given %p > then it cannot name a member',
      (typed) => {
        expect(referralFriendQuery('user_id', typed)).toBeNull();
      },
    );
  });

  it('given a non-string value > then nothing is looked up', () => {
    expect(referralFriendQuery('email', undefined)).toBeNull();
    expect(referralFriendQuery('phone', 812345678)).toBeNull();
    expect(referralFriendQuery('user_id', null)).toBeNull();
  });
});
