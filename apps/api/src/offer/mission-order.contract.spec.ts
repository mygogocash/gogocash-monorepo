import { toMissingOrderClaim } from '../admin/missing-orders/dto/missing-order.response.dto';
import {
  buildMissionOrderCustomerSnapshot,
  missionOrderCustomerDisplayName,
  toCustomerMissionOrderClaim,
} from './mission-order.contract';

/**
 * D3 (#3667): a member is named by their username, trimmed. The admin's
 * Missing conversions page (page 5) draws `userName` in the kit MemberCell,
 * which shows the user ID alone when the name is empty. So the claim never
 * carries a placeholder such as "Customer" (it drew in bold, as if it were
 * the member's username), and never the email.
 */
describe('missionOrderCustomerDisplayName (D3, #3667)', () => {
  it('gives the stored username, trimmed', () => {
    expect(missionOrderCustomerDisplayName('  ploy.s  ')).toBe('ploy.s');
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty string', ''],
    ['only spaces', '   '],
    ['a number', 42],
    ['an object', { name: 'ploy.s' }],
  ])('given %s > then an empty name, never a placeholder', (_label, value) => {
    expect(missionOrderCustomerDisplayName(value)).toBe('');
  });
});

describe('toMissingOrderClaim userName (D3, #3667)', () => {
  const claimRow = (customer_snapshot?: Record<string, unknown>) => ({
    _id: '66f1c2a9e4b07d3a1c5e8f01',
    user_id: '66f1c2a9e4b07d3a1c5e8f20',
    customer_snapshot,
  });

  it('given a snapshot with a username > then that username, trimmed', () => {
    const claim = toMissingOrderClaim(
      claimRow({
        name: ' somchai.k ',
        email: 'somchai@example.com',
        phone: null,
      }),
    );
    expect(claim.userName).toBe('somchai.k');
  });

  it('given a snapshot with no name > then an empty userName; the email stays in its own field', () => {
    const claim = toMissingOrderClaim(
      claimRow({ name: null, email: 'nok@example.com', phone: '+66812345678' }),
    );
    expect(claim.userName).toBe('');
    expect(claim.email).toBe('nok@example.com');
    expect(claim.phone).toBe('+66812345678');
    expect(claim.userId).toBe('66f1c2a9e4b07d3a1c5e8f20');
  });

  it('given a claim with no snapshot at all > then an empty userName', () => {
    expect(toMissingOrderClaim(claimRow()).userName).toBe('');
  });
});

describe('buildMissionOrderCustomerSnapshot name (D3, #3667)', () => {
  it('stores the username as the name, and never the email', () => {
    expect(
      buildMissionOrderCustomerSnapshot({
        username: '  mali.t ',
        email: 'mali@example.com',
      }).name,
    ).toBe('mali.t');
    expect(
      buildMissionOrderCustomerSnapshot({
        username: '',
        email: 'mali@example.com',
      }).name,
    ).toBeNull();
    expect(
      buildMissionOrderCustomerSnapshot({ email: 'mali@example.com' }).name,
    ).toBeNull();
  });
});

describe('toCustomerMissionOrderClaim > rejection reason (owner wording, 13 Nov 2026)', () => {
  const base = {
    _id: '6a78a0fa0b79a708a0801115',
    offer_snapshot: { name: 'Shopee' },
    order_id: 'ORDER-9',
  };

  it('given a rejected claim with a reason > then the member gets that reason', () => {
    expect(
      toCustomerMissionOrderClaim({
        ...base,
        status: 'rejected',
        rejection_reason_type: 'wrong_details',
      }).rejectionReasonType,
    ).toBe('wrong_details');
  });

  it('given a rejected claim with no or an unknown reason > then null (the general line shows)', () => {
    expect(
      toCustomerMissionOrderClaim({ ...base, status: 'rejected' })
        .rejectionReasonType,
    ).toBeNull();
    expect(
      toCustomerMissionOrderClaim({
        ...base,
        status: 'rejected',
        rejection_reason_type: 'fraud',
      }).rejectionReasonType,
    ).toBeNull();
  });

  it('given a claim that is not rejected > then never a reason', () => {
    expect(
      toCustomerMissionOrderClaim({
        ...base,
        status: 'approved',
        rejection_reason_type: 'wrong_details',
      }).rejectionReasonType,
    ).toBeNull();
  });
});
